// Courierr's page and its JSON API (/api/v1/...), on port 8484. The page (src/ui: plain HTML, CSS and JavaScript)
// uses only the API, so a script can do whatever the page does.
//   Open:        GET /ping ("OK", for health checks), GET /api/v1/auth, POST /api/v1/login, the page's files, and
//                the first start's setup (page.mjs: only while Seerr isn't set up, and only with the token from the
//                log)
//   Signed in:   everything else (auth.mjs: a Jellyfin administrator, or a Jellyfin API key in X-Api-Key)
// A request that changes something must be JSON (a form on another site can't send that) and, when the browser says
// where it comes from (Origin), come from this very page; the session cookie is SameSite=Strict besides.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { AuthError } from './auth.mjs';

const UI = new URL('./ui/', import.meta.url).pathname;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
const MAX_BODY = 256 * 1024;

/**
 * { port, gate (auth.mjs), api: { [`${method} ${path}`]: ({ user, body, query, … }) → json } (the routes behind
 * sign-in), open: the same for routes without sign-in (they check for themselves), authInfo() (more for GET
 * /api/v1/auth), log }. Returns { listen() → port, close() }.
 */
export function webServer({ port, gate, api, open = {}, authInfo = () => ({}), frameFrom = () => [], log = () => {} }) {
  // Never inside another site's frame (clickjacking), except a dashboard on this same host (any port: Organizr, Homarr)
  // or one that Settings → General names
  const security = (host = '') => {
    const name = /^([a-z0-9_.-]+)(:\d+)?$/i.exec(host)?.[1];
    return {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': [
        "frame-ancestors 'self'",
        ...(name ? [`http://${name}:*`, `https://${name}:*`] : []),
        ...frameFrom(),
      ].join(' '),
    };
  };
  const send = (res, status, body, headers = {}) => {
    const json = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json',
      'Cache-Control': 'no-store',
      ...security(res.req.headers.host),
      ...headers,
    });
    res.end(json);
  };

  function file(res, name) {
    const path = join(UI, name);
    if (!path.startsWith(UI)) return send(res, 404, { error: 'not found' });
    try {
      const data = readFileSync(path);
      res.writeHead(200, {
        'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
        ...security(res.req.headers.host),
      });
      res.end(data);
    } catch {
      send(res, 404, { error: 'not found' });
    }
  }

  /** The JSON a request brings ({} without any). */
  const body = (req) =>
    new Promise((done, fail) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          fail(new AuthError(413, 'too big'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        try {
          const given = text ? JSON.parse(text) : {};
          if (given && typeof given === 'object') done(given);
          else fail(new AuthError(400, 'not a JSON object'));
        } catch {
          fail(new AuthError(400, 'not JSON'));
        }
      });
      req.on('error', fail);
    });

  /** A change must be JSON, and from this page when the browser says where it comes from. */
  function sameOrigin(req) {
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return false;
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }

  async function handle(req, res) {
    const url = URL.parse(req.url, 'http://courierr');
    if (!url) return send(res, 400, { error: 'not an address' });
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path === '/ping') return send(res, 200, 'OK');
    if (path.startsWith('/api/')) return handleApi(req, res, { path, query: url.searchParams });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
    return file(res, path === '/' || !extname(path) ? 'index.html' : path.slice(1));
  }

  async function handleApi(req, res, { path, query }) {
    const call = `${req.method} ${path}`;
    const isChange = req.method !== 'GET';
    if (isChange && !sameOrigin(req))
      return send(res, 403, { error: 'A change must come from Courierr’s own page, as JSON' });
    const sent = () => (isChange ? body(req) : {});
    const ip = req.socket.remoteAddress ?? '';
    if (call === 'POST /api/v1/login') {
      const { username, password } = await sent();
      const { token, user } = await gate.signIn(username, password, ip);
      return send(res, 200, { user }, { 'Set-Cookie': gate.cookie(token) });
    }
    if (open[call]) {
      const out = await open[call]({ body: await sent(), ip, query, req });
      return send(res, 200, out ?? { ok: true });
    }
    const user = await gate.who(req);
    if (call === 'GET /api/v1/auth') return send(res, 200, { signedIn: !!user, user, ...authInfo() });
    if (call === 'POST /api/v1/logout') {
      gate.signOut(req);
      return send(res, 200, { signedIn: false }, { 'Set-Cookie': gate.clearCookie() });
    }
    if (!user) return send(res, 401, { error: 'Authentication required' });
    // /api/v1/tasks/<name>, /api/v1/notifications/test: a name after a known route
    const route = api[call] ?? api[call.replace(/\/[^/]+$/, '/:name')];
    if (!route) return send(res, 404, { error: 'not found' });
    const given = await sent();
    // (every name there is is a plain one)
    const name = path.split('/').pop();
    const out = await route({ user, name, query, body: given, req });
    return send(res, 200, out ?? { ok: true });
  }

  const server = createServer((req, res) =>
    handle(req, res).catch((error) => {
      if (!(error instanceof AuthError)) log(`page: ${req.method} ${req.url.split('?')[0]}: ${error.message}`);
      if (!res.headersSent)
        send(res, error.status ?? 500, {
          error: error.status ? error.message : 'Something went wrong (System → Logs)',
        });
    }),
  );
  return {
    listen: () =>
      new Promise((done, fail) => {
        server.once('error', fail);
        server.listen(port, () => done(server.address().port));
      }),
    close: () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      }),
  };
}
