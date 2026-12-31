// Who may use Courierr's page and API: a Jellyfin administrator. No account or secret of Courierr's own.
//   The page: sign in with a Jellyfin user's name and password; Jellyfin checks them (/Users/AuthenticateByName) and
//     says whether that user is an administrator (Policy.IsAdministrator). Jellyfin's own session for it is closed at
//     once; Courierr keeps its own (a random token in an HttpOnly, SameSite=Strict cookie, 30 days, in memory: a
//     restart asks again). Five wrong passwords from one address in 15 minutes: that address waits. Only what Jellyfin
//     refused counts, not a Jellyfin that didn't answer.
//   A script: X-Api-Key with Courierr's own API key (Settings → General, like the *arr apps), or a Jellyfin API key
//     (Jellyfin is asked whether it opens its activity log, which only an administrator may read: a plain user's own
//     token is refused; the answer is kept 5 minutes). Refused keys are counted like wrong passwords, but apart, and
//     the same one once: a widget with an old key must not keep a person with the right password out, nor another
//     widget with a good key. A request with one is let in as if it had none.
//   Settings → General → Authentication Required "Disabled for Local Addresses": a request from a private address
//     (10/8, 172.16/12, 192.168/16, loopback, fc00::/7, fe80::/10) needs no sign-in, like the *arr apps, when the page
//     was opened by its address or a local name (hostIsLocal).
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'courierr_session';
const SESSION_MS = 30 * 86400000;
const FAIL_WINDOW = 15 * 60000;
const FAIL_MAX = 5;
/** How long a key Jellyfin took isn't asked about again (one it refused: as long as it counts as a failure). */
const KEY_MS = 5 * 60000;
/** What only an administrator may ask of Jellyfin, and little to read. */
const ADMIN_ONLY = '/System/ActivityLog/Entries?startIndex=0&limit=1';
// Sign-ins waiting on Jellyfin at once: per address, and in all
const INFLIGHT_PER_IP = 2;
const INFLIGHT_ALL = 10;
// How often what's old is dropped
const PRUNE_EVERY = 60000;

/** A request that came through a proxy says so in one of these: never "local" then. */
const PROXIED = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'x-forwarded-host', 'cf-connecting-ip'];

const HOST_ADDRESS = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])(:\d+)?$/i;
const HOST_LOCAL_NAME = /^([a-z0-9_-]+|[a-z0-9_.-]+\.(local|lan|home|home\.arpa|internal|localdomain))(:\d+)?$/i;
/**
 * A Host no outside site can own: an address (192.168.1.5:8484, [::1]:8484), a bare name (courierr, nas) or one under a
 * local-only ending (nas.local). A DNS-rebinding page sends its own name, so there's no list of allowed hosts to fill
 * in.
 */
export const hostIsLocal = (host = '') => HOST_ADDRESS.test(host) || HOST_LOCAL_NAME.test(host);

/** A user name as a log line can hold it. */
const plain = (s) =>
  String(s)
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 100);

/** Who a visitor let in for being on the local network is. */
export const LOCAL = 'local network';

export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const CLIENT = 'MediaBrowser Client="Courierr", Device="Courierr page", DeviceId="courierr-page", Version="1"';
const header = (token) => (token ? `${CLIENT}, Token="${token}"` : CLIENT);

/** Whether an address is on the local network (or this machine). */
export function isLocal(address = '') {
  const a = String(address).replace(/^::ffff:/i, '');
  if (/^(127\.|10\.|192\.168\.)/.test(a)) return true;
  const m = /^172\.(\d+)\./.exec(a);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return a === '::1' || /^f[cd][0-9a-f]{2}:/i.test(a) || /^fe[89ab][0-9a-f]:/i.test(a);
}

/** Compared in a time that says nothing about where they differ. */
function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** A request's cookies, by name. */
const cookiesOf = (req) =>
  Object.fromEntries(
    (req.headers.cookie ?? '')
      .split(';')
      .map((c) => c.trim().split('='))
      .filter((pair) => pair.length === 2),
  );

const keyId = (key) => createHash('sha256').update(key).digest('hex');

/**
 * Whether a request comes from the local network: its address is private, nothing says it came through a proxy, and the
 * Host is a local one (a page on some other site, rebinding its name to this address, sends its own name as Host).
 */
const cameFromHere = (req) =>
  isLocal(req.socket?.remoteAddress) && !PROXIED.some((h) => req.headers[h]) && hostIsLocal(req.headers.host);

/** The failures of each address in the last 15 minutes: five, and it has to wait. */
function failureCount(now) {
  const byAddress = new Map();
  const lately = (ip) => (byAddress.get(ip) ?? []).filter((at) => now() - at < FAIL_WINDOW);
  return {
    isOver: (ip) => lately(ip).length >= FAIL_MAX,
    add(ip, at = now()) {
      byAddress.set(ip, [...lately(ip), at]);
    },
    /** Takes back one counted at `at`. */
    forgive(ip, at) {
      const list = lately(ip);
      const i = list.indexOf(at);
      if (i >= 0) byAddress.set(ip, list.toSpliced(i, 1));
    },
    clear: (ip) => byAddress.delete(ip),
    prune() {
      for (const ip of byAddress.keys()) if (!lately(ip).length) byAddress.delete(ip);
    },
  };
}

/**
 * `jellyfin()` → { base } (where Jellyfin is, from Seerr's settings); `apiKey()`: Courierr's own key; `localOk()`:
 * whether local addresses may skip the sign-in.
 */
export function authGate({
  jellyfin,
  apiKey = () => null,
  localOk = () => false,
  log = () => {},
  now = () => Date.now(),
  fetchImpl = fetch,
}) {
  const sessions = new Map();
  const failures = failureCount(now);
  const refusedKeys = failureCount(now);
  /** What Jellyfin said of a key, by its keyId(): { isGood, until (when it's asked again) }. */
  const keys = new Map();
  const asking = new Map();
  const inflight = new Map();
  let inflightAll = 0;
  let pruned = 0;

  /** Old sessions, failures and keys go (called on each request: the maps never grow without bound). */
  function prune() {
    const t = now();
    if (t - pruned < PRUNE_EVERY) return;
    pruned = t;
    for (const [k, s] of sessions) if (s.expires <= t) sessions.delete(k);
    failures.prune();
    refusedKeys.prune();
    for (const [k, { until }] of keys) if (until <= t) keys.delete(k);
  }

  const base = () => {
    const b = jellyfin()?.base;
    if (!b) throw new AuthError(503, "Jellyfin isn't known yet (Seerr's settings): try again in a moment");
    return b;
  };

  async function signIn(username, password, ip = '') {
    prune();
    if (failures.isOver(ip)) throw new AuthError(429, 'Too many failed sign-ins: try again in 15 minutes');
    if (!username || typeof username !== 'string' || typeof (password ?? '') !== 'string')
      throw new AuthError(400, 'Username and password, please');
    if ((inflight.get(ip) ?? 0) >= INFLIGHT_PER_IP || inflightAll >= INFLIGHT_ALL)
      throw new AuthError(429, 'Too many sign-ins at once: try again in a moment');
    // Counted before Jellyfin is asked, so a burst of guesses all count; taken back when it didn't refuse this one
    const at = now();
    failures.add(ip, at);
    inflight.set(ip, (inflight.get(ip) ?? 0) + 1);
    inflightAll++;
    try {
      return await ask(username, password, ip);
    } catch (error) {
      // Jellyfin never said the password was wrong
      if (![401, 403].includes(error.status)) failures.forgive(ip, at);
      throw error;
    } finally {
      inflightAll--;
      inflight.set(ip, inflight.get(ip) - 1);
      if (!inflight.get(ip)) inflight.delete(ip);
    }
  }

  async function ask(username, password, ip) {
    let r;
    try {
      r = await fetchImpl(`${base()}/Users/AuthenticateByName`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: header() },
        body: JSON.stringify({ Username: username, Pw: password ?? '' }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new AuthError(503, "Jellyfin doesn't answer");
    }
    if (r.status === 401 || r.status === 403 || r.status === 400) {
      log(`page: a failed sign-in as ${plain(username)} from ${ip || 'somewhere'}`);
      throw new AuthError(401, 'Wrong username or password');
    }
    if (!r.ok) throw new AuthError(503, `Jellyfin answered ${r.status}`);
    const body = await r.json();
    // Jellyfin's session for it isn't needed: closed now
    if (body.AccessToken)
      await fetchImpl(`${base()}/Sessions/Logout`, {
        method: 'POST',
        headers: { Authorization: header(body.AccessToken) },
        signal: AbortSignal.timeout(10000),
      }).catch(() => {});
    if (!body.User?.Policy?.IsAdministrator) {
      log(`page: ${plain(username)} signed in, but isn't a Jellyfin administrator: refused`);
      throw new AuthError(403, 'Only a Jellyfin administrator can use Courierr');
    }
    const token = randomBytes(32).toString('base64url');
    const user = plain(body.User.Name);
    sessions.set(token, { user, expires: now() + SESSION_MS });
    failures.clear(ip);
    log(`page: ${user} signed in`);
    return { token, user };
  }

  /**
   * The user behind a request (its cookie, or its X-Api-Key, or the `apikey` query like the *arr apps), or null. A
   * visitor let in for being local is 'local network': never shown the API key.
   */
  async function who(req) {
    prune();
    const user = signedIn(req);
    if (user) return user;
    const key = req.headers['x-api-key'] ?? new URL(req.url ?? '/', 'http://x').searchParams.get('apikey');
    if (typeof key === 'string') {
      if (apiKey() && same(key, apiKey())) return 'API key';
      if (key.length >= 8 && key.length <= 256 && (await opens(key, req.socket?.remoteAddress ?? ''))) return 'API key';
    }
    return localOk() && cameFromHere(req) ? LOCAL : null;
  }

  /** The user of the request's session, or null; one that's over is dropped. */
  function signedIn(req) {
    const token = cookiesOf(req)[COOKIE];
    const session = token && sessions.get(token);
    if (!session) return null;
    if (session.expires > now()) return session.user;
    sessions.delete(token);
    return null;
  }

  /** Whether a key opens Jellyfin: as last said, else asked, once for several requests at the same time. */
  function opens(key, ip) {
    const id = keyId(key);
    const known = keys.get(id);
    if (known?.until > now()) return known.isGood;
    if (refusedKeys.isOver(ip)) return false;
    if (!asking.has(id))
      asking.set(
        id,
        opensJellyfin(key, ip).finally(() => asking.delete(id)),
      );
    return asking.get(id);
  }

  /**
   * Whether it's a Jellyfin API key (or an administrator's token), asked of Jellyfin: its answer is remembered, a
   * refusal counts as a failure. Jellyfin not answering: not let in, and neither.
   */
  async function opensJellyfin(key, ip) {
    const where = `${base()}${ADMIN_ONLY}`;
    // Counted before Jellyfin is asked, as a password is (signIn)
    const at = now();
    refusedKeys.add(ip, at);
    let status = 0;
    try {
      const r = await fetchImpl(where, {
        headers: { Authorization: header(key) },
        signal: AbortSignal.timeout(10000),
      });
      status = r.status;
      await r.body?.cancel();
    } catch {
      // It doesn't answer
    }
    const isGood = status === 200;
    const isRefused = [401, 403].includes(status);
    if (!isRefused) refusedKeys.forgive(ip, at);
    if (isGood || isRefused) keys.set(keyId(key), { isGood, until: now() + (isGood ? KEY_MS : FAIL_WINDOW) });
    return isGood;
  }

  return {
    signIn,
    who,
    /** For other secrets typed by hand (the setup token): throws while `ip` waits; `failed(ip)` counts a wrong one. */
    guard(ip = '') {
      prune();
      if (failures.isOver(ip)) throw new AuthError(429, 'Too many failed attempts: try again in 15 minutes');
    },
    failed: (ip = '') => failures.add(ip),
    signOut(req) {
      const m = (req.headers.cookie ?? '').match(new RegExp(`${COOKIE}=([^;]+)`));
      if (m) sessions.delete(m[1]);
    },
    cookie: (token) => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`,
    clearCookie: () => `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
  };
}
