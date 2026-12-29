// Jellyfin's socket (/socket), with the API key: one outgoing connection, nothing listens here. It subscribes to the
// activity log (ActivityLogEntryStart), which Jellyfin allows an API key: each new entry (playback started and stopped,
// failed logins, subtitles that failed to download) sends ActivityLogEntry, a signal without the entry itself
// (activity.mjs reads it over REST). Library changes aren't sent to an API key (library.mjs polls). Jellyfin asks for a
// keep-alive (ForceKeepAlive: every half of its timeout, KeepAlive is sent). Lost: reconnected with backoff (1 s …
// 60 s), and `onOpen` runs after each connection (app.mjs reads what was missed meanwhile from the REST activity log,
// and the library again).
// Node's own WebSocket (Node 22+): no packages.
import { jellyfinAuth } from './api.mjs';

/** A connection that lasted this long starts the backoff over. */
const LASTED = 60000;

/**
 * { target() → { base, key }, log, onOpen(), onActivity() (a new entry: read it), onRefused() (the handshake failed:
 * maybe a new key), backoff, WebSocketImpl }. Returns { start(), close(), connected(), status() }.
 */
export function jellyfinSocket({
  target,
  log,
  onOpen = () => {},
  onActivity = () => {},
  onRefused = () => {},
  backoff = [1, 2, 5, 10, 30, 60],
  WebSocketImpl = globalThis.WebSocket,
  now = () => Date.now(),
  keepAliveFloor = 5,
}) {
  let ws = null;
  let up = false;
  let closed = false;
  let attempt = 0;
  let retry = null;
  let keepAlive = null;
  let openedAt = 0;
  let downSince = now();
  let lastError = '';
  // When the socket last heard anything: nothing for twice Jellyfin's keepalive timeout, and it's dead (a half-open
  // TCP connection never closes by itself), so it's dropped and made again
  let lastHeard = 0;

  function connect() {
    if (closed) return;
    const t = target();
    if (!t?.base) {
      lastError = "Jellyfin isn't known yet (Seerr's settings)";
      return later();
    }
    const url = `${t.base.replace(/^http/, 'ws')}/socket?deviceId=courierr`;
    let s;
    try {
      s = new WebSocketImpl(url, { headers: { Authorization: jellyfinAuth(t.key) } });
    } catch (error) {
      lastError = error.message;
      return later();
    }
    ws = s;
    s.onopen = () => {
      lastHeard = now();
      up = true;
      openedAt = now();
      lastError = '';
      log(`jellyfin: socket connected (${t.base})`);
      s.send(JSON.stringify({ MessageType: 'ActivityLogEntryStart', Data: '0,1000' }));
      Promise.resolve()
        .then(onOpen)
        .catch((error) => log(`jellyfin: after connecting: ${error.message}`));
    };
    s.onmessage = (m) => {
      lastHeard = now();
      let msg;
      try {
        msg = JSON.parse(typeof m.data === 'string' ? m.data : Buffer.from(m.data).toString());
      } catch {
        return;
      }
      if (msg.MessageType === 'ForceKeepAlive') {
        clearInterval(keepAlive);
        const timeout = Math.max(keepAliveFloor, Number(msg.Data) || 60) * 1000;
        keepAlive = setInterval(() => {
          if (now() - lastHeard > 2 * timeout) return dead(s, timeout);
          if (s.readyState === 1) s.send(JSON.stringify({ MessageType: 'KeepAlive' }));
        }, timeout / 2);
        keepAlive.unref?.();
        s.send(JSON.stringify({ MessageType: 'KeepAlive' }));
      } else if (msg.MessageType === 'ActivityLogEntry') {
        Promise.resolve()
          .then(() => onActivity())
          .catch((error) => log(`jellyfin: activity: ${error.message}`));
      }
    };
    s.onerror = (e) => {
      lastError = e?.message || e?.error?.message || 'error';
    };
    s.onclose = (e) => {
      if (ws !== s) return;
      ws = null;
      clearInterval(keepAlive);
      const wasUp = up;
      up = false;
      if (wasUp) {
        downSince = now();
        log(`jellyfin: socket closed (${e?.code ?? ''}${e?.reason ? ` ${e.reason}` : ''}), reconnecting`);
        if (now() - openedAt > LASTED) attempt = 0;
      } else {
        // Never opened: refused (a new key in Seerr?) or unreachable
        Promise.resolve()
          .then(onRefused)
          .catch(() => {});
      }
      later();
    };
  }

  /** A socket that went quiet: dropped as if it had closed, and made again. */
  function dead(s, timeout) {
    if (ws !== s) return;
    log(`jellyfin: socket silent for ${Math.round((2 * timeout) / 1000)} s: reconnecting`);
    ws = null;
    clearInterval(keepAlive);
    up = false;
    downSince = now();
    try {
      s.close();
    } catch {
      // Already gone
    }
    later();
  }

  function later() {
    if (closed) return;
    const wait = backoff[Math.min(attempt, backoff.length - 1)] * 1000;
    attempt++;
    clearTimeout(retry);
    retry = setTimeout(connect, wait);
    retry.unref?.();
  }

  return {
    start: connect,
    connected: () => up,
    status() {
      if (up) return 'connected';
      const why = lastError ? ` (${lastError})` : '';
      return `not connected since ${new Date(downSince).toISOString()}${why}`;
    },
    close() {
      closed = true;
      clearTimeout(retry);
      clearInterval(keepAlive);
      try {
        ws?.close();
      } catch {
        // Already gone
      }
    },
  };
}
