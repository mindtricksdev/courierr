// Who may use Courierr's page and API: a Jellyfin administrator. No account or secret of Courierr's own.
//   The page: sign in with a Jellyfin user's name and password; Jellyfin checks them (/Users/AuthenticateByName) and
//     says whether that user is an administrator (Policy.IsAdministrator). Jellyfin's own session for it is closed at
//     once; Courierr keeps its own (a random token in an HttpOnly, SameSite=Strict cookie, 30 days, in memory: a
//     restart asks again). Five wrong passwords from one address in 15 minutes: that address waits.
//   A script: X-Api-Key with Courierr's own API key (Settings → General, like the *arr apps), or a Jellyfin API key
//     (Jellyfin is asked whether it opens its user list, administrators only; the answer is kept 5 minutes).
//   Settings → General → Authentication Required "Disabled for Local Addresses": a request from a private address
//     (10/8, 172.16/12, 192.168/16, loopback, fc00::/7, fe80::/10) needs no sign-in, like the *arr apps.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'courierr_session';
const SESSION_MS = 30 * 86400000;
const FAIL_WINDOW = 15 * 60000;
const FAIL_MAX = 5;
const KEY_MS = 5 * 60000;

export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const header = (token) => `MediaBrowser Client="Courierr", Device="Courierr page", DeviceId="courierr-page", Version="1"${token ? `, Token="${token}"` : ''}`;

/** Whether an address is on the local network (or this machine). */
export function isLocal(address = '') {
  const a = String(address).replace(/^::ffff:/i, '');
  if (/^(127\.|10\.|192\.168\.)/.test(a)) return true;
  const m = /^172\.(\d+)\./.exec(a);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return a === '::1' || /^f[cd][0-9a-f]{2}:/i.test(a) || /^fe[89ab][0-9a-f]:/i.test(a);
}

const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * `jellyfin()` → { base } (where Jellyfin is, from Seerr's settings); `apiKey()`: Courierr's own key; `localOk()`:
 * whether local addresses may skip the sign-in.
 */
export function authGate({ jellyfin, apiKey = () => null, localOk = () => false, log = () => {}, now = () => Date.now(), fetchImpl = fetch }) {
  const sessions = new Map();
  const failures = new Map();
  const keys = new Map();

  const base = () => {
    const b = jellyfin()?.base;
    if (!b) throw new AuthError(503, "Jellyfin isn't known yet (Seerr's settings): try again in a moment");
    return b;
  };

  function limited(ip) {
    const t = now();
    const list = (failures.get(ip) ?? []).filter((x) => t - x < FAIL_WINDOW);
    failures.set(ip, list);
    return list.length >= FAIL_MAX;
  }

  async function signIn(username, password, ip = '') {
    if (limited(ip)) throw new AuthError(429, 'Too many failed sign-ins: try again in 15 minutes');
    if (!username || typeof username !== 'string' || typeof (password ?? '') !== 'string') throw new AuthError(400, 'Username and password, please');
    let r;
    try {
      r = await fetchImpl(`${base()}/Users/AuthenticateByName`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: header() }, body: JSON.stringify({ Username: username, Pw: password ?? '' }), signal: AbortSignal.timeout(15000) });
    } catch {
      throw new AuthError(503, "Jellyfin doesn't answer");
    }
    if (r.status === 401 || r.status === 403 || r.status === 400) {
      failures.get(ip).push(now());
      log(`page: a failed sign-in as ${username} from ${ip || 'somewhere'}`);
      throw new AuthError(401, 'Wrong username or password');
    }
    if (!r.ok) throw new AuthError(503, `Jellyfin answered ${r.status}`);
    const body = await r.json();
    // Jellyfin's session for it isn't needed: closed now
    if (body.AccessToken) await fetchImpl(`${base()}/Sessions/Logout`, { method: 'POST', headers: { Authorization: header(body.AccessToken) }, signal: AbortSignal.timeout(10000) }).catch(() => {});
    if (!body.User?.Policy?.IsAdministrator) {
      failures.get(ip).push(now());
      log(`page: ${username} signed in, but isn't a Jellyfin administrator: refused`);
      throw new AuthError(403, 'Only a Jellyfin administrator can use Courierr');
    }
    const token = randomBytes(32).toString('base64url');
    const user = body.User.Name;
    sessions.set(token, { user, expires: now() + SESSION_MS });
    failures.delete(ip);
    log(`page: ${user} signed in`);
    return { token, user };
  }

  /** The user behind a request (its cookie, or its X-Api-Key), or null. */
  async function who(req) {
    const cookie = Object.fromEntries((req.headers.cookie ?? '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length === 2));
    const s = cookie[COOKIE] && sessions.get(cookie[COOKIE]);
    if (s) {
      if (s.expires > now()) return s.user;
      sessions.delete(cookie[COOKIE]);
    }
    const key = req.headers['x-api-key'] ?? new URL(req.url ?? '/', 'http://x').searchParams.get('apikey');
    if (typeof key === 'string' && apiKey() && same(key, apiKey())) return 'API key';
    if (typeof key === 'string' && key.length >= 8 && key.length <= 256) {
      const id = createHash('sha256').update(key).digest('hex');
      const known = keys.get(id);
      if (known && known > now()) return 'API key';
      const ip = req.socket?.remoteAddress ?? '';
      if (limited(ip)) return null;
      const ok = await fetchImpl(`${base()}/Users`, { headers: { Authorization: header(key) }, signal: AbortSignal.timeout(10000) }).then((r) => r.ok, () => false);
      if (ok) {
        keys.set(id, now() + KEY_MS);
        return 'API key';
      }
      failures.get(ip)?.push(now());
    }
    if (localOk() && isLocal(req.socket?.remoteAddress)) return 'local network';
    return null;
  }

  return {
    signIn,
    who,
    signOut(req) {
      const m = (req.headers.cookie ?? '').match(new RegExp(`${COOKIE}=([^;]+)`));
      if (m) sessions.delete(m[1]);
    },
    cookie: (token) => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`,
    clearCookie: () => `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
  };
}
