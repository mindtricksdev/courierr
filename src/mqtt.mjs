// A small MQTT 3.1.1 client, no packages (Courierr depends on nothing but Node). CONNECT with a username and password
// (and a last will), PUBLISH at QoS 0 or 1 with retain, SUBSCRIBE (for scripts and tests), PINGREQ every keepalive, and
// a reconnect with backoff. While the broker can't be reached, what's published waits in a queue (a retained topic
// keeps only its newest value) and goes out, in order, once it's back, unless it's too old by then; a QoS 1 message
// stays until the broker acknowledges it.
import { connect as tcp } from 'node:net';

// The packets it sends or reads (SUBACK and PINGRESP only say that the broker is alive, as any packet does)
const CONNECT = 1;
const CONNACK = 2;
const PUBLISH = 3;
const PUBACK = 4;
const SUBSCRIBE = 8;
const PINGREQ = 12;
const DISCONNECT = 14;

/** What a CONNACK's return code means (MQTT 3.1.1, 3.2.2.3). */
export const REFUSED = {
  1: 'protocol version refused',
  2: 'client id refused',
  3: 'broker unavailable',
  4: 'bad username or password',
  5: 'not authorized',
};

// ---- packets

const str = (s) => {
  const b = Buffer.from(String(s), 'utf8');
  return Buffer.concat([u16(b.length), b]);
};
const u16 = (n) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);

/** A whole packet: its first byte, then the remaining length (1 to 4 bytes), then the rest. */
export function packet(first, ...parts) {
  const body = Buffer.concat(parts);
  const len = [];
  let n = body.length;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    len.push(byte);
  } while (n > 0);
  return Buffer.concat([Buffer.from([first, ...len]), body]);
}

/** The login: a CONNECT with the last will, when there's one. */
export function connectPacket({ clientId, username, password, keepalive, will, clean = true }) {
  let flags = clean ? 0x02 : 0;
  const payload = [str(clientId)];
  if (will) {
    flags |= 0x04 | ((will.qos ?? 0) << 3) | (will.retain ? 0x20 : 0);
    payload.push(str(will.topic), str(will.payload));
  }
  if (username !== undefined && username !== '') {
    flags |= 0x80;
    payload.push(str(username));
  }
  if (password !== undefined && password !== '') {
    flags |= 0x40;
    payload.push(str(password));
  }
  return packet(CONNECT << 4, str('MQTT'), Buffer.from([4, flags]), u16(keepalive), ...payload);
}

/** A PUBLISH; `id` only counts at QoS 1, `dup`: sent before. */
export function publishPacket({ topic, payload, qos = 0, retain = false, id = 0, dup = false }) {
  const first = (PUBLISH << 4) | (dup ? 0x08 : 0) | (qos << 1) | (retain ? 1 : 0);
  return packet(first, str(topic), qos > 0 ? u16(id) : Buffer.alloc(0), Buffer.from(payload));
}

/**
 * Reads whole packets off a stream's chunks: feed(chunk) returns the packets now complete, each
 * { type, flags, body } (body: what follows the remaining length).
 */
export function packetReader() {
  let buf = Buffer.alloc(0);
  return function feed(chunk) {
    buf = Buffer.concat([buf, chunk]);
    const out = [];
    for (;;) {
      if (buf.length < 2) break;
      let len = 0;
      let mult = 1;
      let i = 1;
      let complete = false;
      for (; i < 5 && i < buf.length; i++) {
        len += (buf[i] & 0x7f) * mult;
        mult *= 128;
        if (!(buf[i] & 0x80)) {
          complete = true;
          break;
        }
      }
      if (!complete) {
        if (i >= 5) throw new Error('malformed packet length');
        break;
      }
      const start = i + 1;
      if (buf.length < start + len) break;
      out.push({ type: buf[0] >> 4, flags: buf[0] & 0x0f, body: buf.subarray(start, start + len) });
      buf = buf.subarray(start + len);
    }
    return out;
  };
}

/** A PUBLISH packet's parts: { topic, payload (Buffer), qos, retain, id }. */
export function readPublish({ flags, body }) {
  const end = 2 + body.readUInt16BE(0);
  const topic = body.subarray(2, end).toString('utf8');
  const qos = (flags >> 1) & 3;
  const id = qos > 0 ? body.readUInt16BE(end) : 0;
  return { topic, payload: body.subarray(qos > 0 ? end + 2 : end), qos, retain: !!(flags & 1), id };
}

/** Whether `topic` matches a subscription `filter` (+ one level, # the rest). */
export function matches(filter, topic) {
  const f = filter.split('/');
  const t = topic.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length || (f[i] !== '+' && f[i] !== t[i])) return false;
  }
  return f.length === t.length;
}

// ---- the client

/**
 * Connects and stays connected: { host, port = 1883, username, password, clientId, keepalive = 30 (seconds),
 * will: { topic, payload, qos, retain }, onConnect() (after every CONNACK 0: publish what a fresh broker needs),
 * log(line), maxQueue = 1000, answerIn = 15000 (ms, the most a login takes: then it's tried again) }.
 * Returns { publish(topic, payload, { qos, retain, keepFor }), subscribe(filter, (topic, payload, { retain }) => …), close(),
 * connected(), lastError(), downSince() }.
 */
export function mqttClient({
  host,
  port = 1883,
  username,
  password,
  clientId = `mqtt-${process.pid}`,
  keepalive = 30,
  will,
  onConnect,
  log = () => {},
  maxQueue = 1000,
  backoff = [1, 2, 5, 10, 30, 60],
  answerIn = 15000,
  now = () => Date.now(),
}) {
  let socket = null;
  let up = false;
  let closed = false;
  let attempt = 0;
  let retryTimer = null;
  let pingTimer = null;
  let lastIn = 0;
  let lastError = null;
  let downSince = Date.now();
  let nextId = 1;
  let refusedLogged = null;
  // What waits to be sent (in order), and the QoS 1 messages sent but not acknowledged yet (sent again on reconnect)
  let queue = [];
  const unacked = new Map();
  const subs = [];

  /** A packet id no unacknowledged message has. */
  function newId() {
    do nextId = (nextId % 65535) + 1;
    while (unacked.has(nextId));
    return nextId;
  }

  function enqueue(msg) {
    // A retained topic only needs its newest value: an older one still waiting is dropped
    if (msg.retain) queue = queue.filter((m) => !(m.retain && m.topic === msg.topic));
    queue.push(msg);
    if (queue.length > maxQueue) {
      const dropped = queue.shift();
      log(`mqtt: queue full, dropped a message to ${dropped.topic}`);
    }
  }

  function flush() {
    if (!up) return;
    const isLate = (msg) => msg.until < now();
    for (const [pid, msg] of unacked) if (isLate(msg)) unacked.delete(pid);
    for (const [pid, msg] of unacked) socket.write(publishPacket({ ...msg, id: pid, dup: true }));
    const waiting = queue.filter((msg) => !isLate(msg));
    queue = [];
    for (const msg of waiting) send(msg);
  }

  function send(msg) {
    if (msg.qos > 0) {
      const pid = newId();
      unacked.set(pid, msg);
      socket.write(publishPacket({ ...msg, id: pid }));
    } else socket.write(publishPacket(msg));
  }

  function open() {
    if (closed) return;
    const s = tcp({ host, port });
    socket = s;
    const feed = packetReader();
    s.setNoDelay(true);
    // A port that's open with nobody behind it (a broker starting): no error comes by itself
    const login = setTimeout(() => s.destroy(new Error('no answer to the login')), answerIn);
    login.unref();
    s.on('connect', () => s.write(connectPacket({ clientId, username, password, keepalive, will })));
    s.on('data', (chunk) => {
      lastIn = Date.now();
      let packets;
      try {
        packets = feed(chunk);
      } catch (error) {
        lastError = error.message;
        return s.destroy();
      }
      for (const p of packets) {
        if (p.type === CONNACK) clearTimeout(login);
        onPacket(p, s);
      }
    });
    s.on('error', (error) => {
      lastError = error.code ?? error.message;
    });
    s.on('close', () => {
      clearTimeout(login);
      if (socket !== s) return;
      const was = up;
      up = false;
      socket = null;
      clearInterval(pingTimer);
      if (was) {
        downSince = Date.now();
        log(`mqtt: disconnected from ${host}:${port}${lastError ? ` (${lastError})` : ''}, reconnecting`);
      }
      if (closed) return;
      const wait = backoff[Math.min(attempt, backoff.length - 1)] * 1000;
      attempt++;
      retryTimer = setTimeout(open, wait);
      retryTimer.unref?.();
    });
  }

  function onPacket(p, s) {
    if (p.type === CONNACK) {
      const code = p.body[1];
      if (code !== 0) {
        lastError = REFUSED[code] ?? `refused (${code})`;
        // Said once per reason, not at every retry
        if (refusedLogged !== lastError) log(`mqtt: ${host}:${port} refused the login: ${lastError}`);
        refusedLogged = lastError;
        // Wrong credentials don't fix themselves quickly: wait the longest
        attempt = backoff.length;
        return s.destroy();
      }
      up = true;
      attempt = 0;
      lastError = null;
      refusedLogged = null;
      log(`mqtt: connected to ${host}:${port}`);
      pingTimer = setInterval(() => {
        // Nothing heard for 1.5 keepalives: the connection is dead even if the socket doesn't know yet
        if (Date.now() - lastIn > keepalive * 1500) return s.destroy(new Error('no answer to ping'));
        s.write(packet(PINGREQ << 4));
      }, keepalive * 1000);
      pingTimer.unref?.();
      if (subs.length) s.write(subscribePacket(subs.map((x) => x.filter)));
      try {
        onConnect?.();
      } catch (error) {
        log(`mqtt: after connecting: ${error.message}`);
      }
      flush();
    } else if (p.type === PUBACK) unacked.delete(p.body.readUInt16BE(0));
    else if (p.type === PUBLISH) {
      const m = readPublish(p);
      if (m.qos === 1) s.write(packet(PUBACK << 4, u16(m.id)));
      for (const sub of subs) if (matches(sub.filter, m.topic)) sub.handler(m.topic, m.payload, { retain: m.retain });
    }
  }

  function subscribePacket(filters) {
    return packet((SUBSCRIBE << 4) | 0x02, u16(newId()), ...filters.flatMap((f) => [str(f), Buffer.from([1])]));
  }

  open();

  return {
    /**
     * Sends now when connected, else queues it (keepFor: how long it's worth sending, ms; else always). A payload that
     * isn't a string or Buffer is sent as JSON.
     */
    publish(topic, payload, { qos = 0, retain = false, keepFor = Infinity } = {}) {
      const isText = Buffer.isBuffer(payload) || typeof payload === 'string';
      const msg = { topic, payload: isText ? payload : JSON.stringify(payload), qos, retain };
      msg.until = now() + keepFor;
      if (up) send(msg);
      else enqueue(msg);
    },
    subscribe(filter, handler) {
      subs.push({ filter, handler });
      if (up) socket.write(subscribePacket([filter]));
    },
    connected: () => up,
    lastError: () => lastError,
    /** When it was last connected (or started), while it isn't; null while connected. */
    downSince: () => (up ? null : downSince),
    /** What waits to be sent (not what's kept on the broker: that's told anew), given to the client that follows. */
    handOver: () => queue.splice(0).filter((msg) => !msg.retain),
    /** How many messages wait to be sent or acknowledged. */
    pending: () => queue.length + unacked.size,
    /** Disconnects cleanly (sent what's queued first, when connected); the last will isn't sent. */
    async close() {
      closed = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      if (!socket) return;
      const s = socket;
      if (up) {
        // Give QoS 1 messages a moment to be acknowledged
        const deadline = Date.now() + 2000;
        while (unacked.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
        s.end(packet(DISCONNECT << 4));
      } else s.destroy();
      await new Promise((done) => (s.closed ? done() : s.once('close', done)));
    },
  };
}

/**
 * One login, then gone: the broker's CONNACK code (0 = accepted; REFUSED says the rest). Throws when the broker can't
 * be reached or doesn't answer within `timeout` ms. For checks (does this password work?).
 */
export function mqttProbe({
  host,
  port = 1883,
  username,
  password,
  clientId = `probe-${process.pid}`,
  timeout = 10000,
}) {
  return new Promise((done, fail) => {
    const s = tcp({ host, port });
    const feed = packetReader();
    const timer = setTimeout(() => {
      s.destroy();
      fail(new Error(`no answer from ${host}:${port} in ${timeout / 1000}s`));
    }, timeout);
    s.on('connect', () => s.write(connectPacket({ clientId, username, password, keepalive: 10 })));
    s.on('data', (chunk) => {
      for (const p of feed(chunk)) {
        if (p.type !== CONNACK) continue;
        clearTimeout(timer);
        const code = p.body[1];
        if (code === 0) s.end(packet(DISCONNECT << 4));
        else s.destroy();
        done(code);
      }
    });
    s.on('error', (error) => {
      clearTimeout(timer);
      fail(new Error(`can't reach ${host}:${port} (${error.code ?? error.message})`));
    });
  });
}

/**
 * The broker as set on the page (or the environment), followed live: `set(conn)` with { host, port, username,
 * password } (null: none) makes a new client with `make(conn)` when it changed, and lets the old one go
 * (`farewell(old)` first, so the old broker doesn't keep saying Courierr is online). What still waited for the old one
 * goes to the new. Returns { set, publish, connected, downSince, configured, close }: publish() while there's no broker
 * goes nowhere.
 */
export function mqttLink({ make, farewell = () => {} }) {
  let client = null;
  let key = 'null';
  return {
    set(conn) {
      const k = JSON.stringify(conn ?? null);
      if (k === key) return false;
      key = k;
      const old = client;
      client = conn ? make(conn) : null;
      if (old) {
        for (const { topic, payload, qos, until } of old.handOver?.() ?? [])
          client?.publish(topic, payload, { qos, keepFor: until - Date.now() });
        farewell(old);
        old.close().catch(() => {});
      }
      return true;
    },
    publish: (topic, payload, opts) => client?.publish(topic, payload, opts),
    connected: () => !!client?.connected?.(),
    /** null while connected (or with no broker set up). */
    downSince: () => (client ? (client.downSince?.() ?? null) : null),
    configured: () => !!client,
    async close() {
      const c = client;
      client = null;
      key = 'null';
      await c?.close();
    },
  };
}

/** A link to one client that never changes (the tests' fake broker). */
export const fixedLink = (client) => ({
  set: () => false,
  publish: (t, p, o) => client.publish(t, p, o),
  connected: () => !!client.connected?.(),
  downSince: () => client.downSince?.() ?? null,
  configured: () => true,
  close: async () => client.close?.(),
});
