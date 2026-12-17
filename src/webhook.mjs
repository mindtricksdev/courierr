// Seerr's webhook, for when you'd rather give Courierr Seerr's (single) webhook slot than have it poll: off unless
// cfg.seerrWebhookPort is set (internal, not a setting: config.mjs), and then the poller is off. POST /seerr with Seerr's default JSON payload; with
// a token set, Seerr must send it as its "Authorization header" (Bearer <token>, or the token alone).
// Answered at once (202), handled after, by the same handler the poller feeds.
import { createServer } from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';

const sha = (s) => createHash('sha256').update(s ?? '').digest();

export function seerrWebhook({ port, token = '', handle, log }) {
  const server = createServer((req, res) => {
    const reply = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (req.method !== 'POST' || new URL(req.url, 'http://x').pathname !== '/seerr') return reply(404, { error: 'POST /seerr' });
    const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    if (token && !timingSafeEqual(sha(given), sha(token))) {
      req.resume();
      log(`webhook: refused a POST without the token (from ${req.socket.remoteAddress})`);
      return reply(401, { error: 'the token is missing or wrong' });
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => ((size += c.length) > 1048576 ? req.destroy() : chunks.push(c)));
    req.on('end', () => {
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        return reply(400, { error: 'not JSON' });
      }
      reply(202, { accepted: true });
      Promise.resolve(handle(payload)).catch((error) => log(`webhook: failed: ${error.message}`));
    });
  });
  return {
    listen: () => new Promise((done) => server.listen(port, () => done(server.address().port))),
    close: () => new Promise((done) => (server.close(done), server.closeAllConnections())),
  };
}
