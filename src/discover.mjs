// The first start's discovery: on the same Docker network the apps answer by their usual container names, so Courierr
// tries those (and the usual ports) and offers what answers, already filled in. Kept simple and safe:
//   - only names that resolve to a private address (a Docker network, the LAN), never the internet;
//   - a short timeout, every try at once, and nothing but unauthenticated "are you there" requests: no key, no
//     password is ever sent to a host found this way (a person confirms it first, then the setup saves and tests it);
//   - keys only from files mounted read-only: Seerr's settings.json (/seerr/settings.json) and Bazarr's config.yaml
//     (/bazarr/config.yaml). Their presence is said, the keys themselves never leave Courierr.
import { lookup } from 'node:dns/promises';
import { readFileSync, statSync } from 'node:fs';
import { isIP } from 'node:net';
import { keyFromConfig } from './bazarr.mjs';
import { mqttProbe } from './mqtt.mjs';

/** Where the apps usually are, in the order they're preferred. */
export const CANDIDATES = {
  seerr: [['seerr', 5055], ['jellyseerr', 5055], ['overseerr', 5055]],
  bazarr: [['bazarr', 6767]],
  transmission: [['transmission', 9091]],
  qbittorrent: [['qbittorrent', 8080]],
  mqtt: [['mosquitto', 1883], ['mqtt', 1883], ['emqx', 1883]],
};

/** A private, loopback or link-local address (IPv4, IPv6, IPv4-mapped IPv6). */
export function isPrivate(ip) {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(ip) === 6) {
    const l = ip.toLowerCase();
    return l === '::1' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80');
  }
  return false;
}

/**
 * Seerr's own API key from its settings.json (main.apiKey), or null. Read again only when the file changed (it's asked
 * for at every use of the connection).
 */
const read = new Map();
export function seerrKeyFrom(file) {
  try {
    const st = statSync(file);
    const stamp = `${st.size}:${st.mtimeMs}`;
    const hit = read.get(file);
    if (hit?.stamp === stamp) return hit.key;
    const key = JSON.parse(readFileSync(file, 'utf8'))?.main?.apiKey;
    const value = typeof key === 'string' && key ? key : null;
    read.set(file, { stamp, key: value });
    return value;
  } catch {
    return null;
  }
}

/**
 * Tries every usual place at once. Returns { seerr, bazarr, downloadClient, mqtt }, each null (nothing answered) or
 * { url, ... }: seerr { url, version, keyFromFile }, bazarr { url, keyFromFile }, downloadClient { type, url,
 * needsLogin }, mqtt { url, needsLogin }. Never throws.
 */
export async function discover({ seerrSettings = '/seerr/settings.json', bazarrConfig = '/bazarr/config.yaml', timeout = 1500, resolve = (h) => lookup(h, { all: true }), fetchImpl = fetch, probe = mqttProbe, candidates = CANDIDATES } = {}) {
  /** The name resolves, and only to private addresses. */
  const near = async (host) => {
    try {
      const all = await resolve(host);
      return all.length > 0 && all.every((a) => isPrivate(a.address));
    } catch {
      return false;
    }
  };
  const get = async (url) => {
    try {
      const r = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeout) });
      return { status: r.status, headers: r.headers, text: (await r.text()).slice(0, 4000) };
    } catch {
      return null;
    }
  };
  /** The first candidate (in order) for which `check(base, host, port)` gives something. */
  const first = async (list, check) => {
    const found = await Promise.all(
      list.map(async ([host, port]) => {
        try {
          return (await near(host)) ? await check(host, port) : null;
        } catch {
          return null;
        }
      }),
    );
    return found.find(Boolean) ?? null;
  };

  const seerr = first(candidates.seerr, async (host, port) => {
    const url = `http://${host}:${port}`;
    const r = await get(`${url}/api/v1/status`);
    if (r?.status !== 200) return null;
    let version = null;
    try {
      version = JSON.parse(r.text).version ?? null;
    } catch {
      return null;
    }
    return { url, version, keyFromFile: !!seerrKeyFrom(seerrSettings) };
  });
  const bazarr = first(candidates.bazarr, async (host, port) => {
    const url = `http://${host}:${port}`;
    const r = await get(`${url}/api/system/ping`);
    if (r?.status !== 200 || !/"status"\s*:\s*"OK"/.test(r.text)) return null;
    let keyFromFile = false;
    try {
      keyFromFile = !!keyFromConfig(readFileSync(bazarrConfig, 'utf8'));
    } catch {
      // Not mounted: its key is asked for
    }
    return { url, keyFromFile };
  });
  const transmission = first(candidates.transmission, async (host, port) => {
    const url = `http://${host}:${port}`;
    const r = await get(`${url}/transmission/rpc`);
    if (!r) return null;
    if (r.status === 409 && r.headers.get('x-transmission-session-id')) return { type: 'transmission', url, needsLogin: false };
    if (r.status === 401 && /transmission/i.test(r.headers.get('www-authenticate') ?? '')) return { type: 'transmission', url, needsLogin: true };
    return null;
  });
  const qbittorrent = first(candidates.qbittorrent, async (host, port) => {
    const url = `http://${host}:${port}`;
    const v = await get(`${url}/api/v2/app/version`);
    if (v?.status === 200 && /^v?\d+\.\d+/.test(v.text.trim())) return { type: 'qbittorrent', url, needsLogin: false };
    if (v?.status !== 403) return null;
    const home = await get(`${url}/`);
    return home && /qBittorrent/.test(home.text) ? { type: 'qbittorrent', url, needsLogin: true } : null;
  });
  const mqtt = first(candidates.mqtt, async (host, port) => {
    try {
      const code = await probe({ host, port, timeout, clientId: 'courierr-discovery' });
      if (code === 0) return { url: `mqtt://${host}:${port}`, needsLogin: false };
      if (code === 4 || code === 5) return { url: `mqtt://${host}:${port}`, needsLogin: true };
    } catch {
      // Nothing there
    }
    return null;
  });
  const [s, b, t, q, m] = await Promise.all([seerr, bazarr, transmission, qbittorrent, mqtt]);
  return { seerr: s, bazarr: b, downloadClient: t ?? q, mqtt: m };
}
