// The notification connections: in order, sent again later when it makes sense, and what each service is given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { delivery } from '../src/delivery.mjs';
import { sendTo } from '../src/notifiers.mjs';
import { notifyCall, outbox } from '../src/outbox.mjs';
import { setup, until } from './fakes.mjs';

/** A delivery to one connection; answers: what each send gets, in order (null: it works). */
function world(answers) {
  const w = { at: 0, sent: [], logs: [], slept: [], list: [{ id: 'a', name: 'Chat', enabled: true }] };
  w.box = delivery({
    connections: () => w.list,
    send: async (_, call) => {
      const answer = answers.shift();
      if (answer) throw answer;
      w.sent.push(call.title);
    },
    log: (l) => w.logs.push(l),
    now: () => w.at,
    sleep: async (ms) => {
      w.slept.push(ms / 1000);
      w.at += ms;
      w.onSleep?.();
    },
  });
  w.pass = (title, options) => w.box.pass({ id: 'a' }, { title }, options);
  w.idle = () => new Promise((done) => setTimeout(done, 5));
  return w;
}
const down = () => Object.assign(new Error('Chat: no answer'), { isTemporary: true });

test('too many at once, or not reachable: later, in order, said once', async () => {
  const wait = Object.assign(new Error('Chat: answered 429'), { isTemporary: true, retryIn: 7000 });
  const w = world([null, wait, down(), down(), null, null, null]);
  for (const title of ['one', 'two', 'three']) w.pass(title);
  await w.idle();
  assert.deepEqual(w.sent, ['one', 'two', 'three']);
  assert.deepEqual(w.slept, [7, 5, 30], 'as long as it asked, then longer and longer');
  assert.deepEqual(w.logs, ['notify: Chat: answered 429', 'notify: Chat: no answer']);
  assert.equal(w.box.failing().size, 0);
  w.pass('four');
  await w.idle();
  assert.equal(w.sent.at(-1), 'four', 'its turn is free again');
});

test('one that comes just as the last one went is sent too', async () => {
  // At every moment around the end of the one before
  for (let moments = 0; moments < 20; moments++) {
    const w = world([]);
    w.pass('one');
    for (let n = 0; n < moments; n++) await null;
    w.pass('two');
    await w.idle();
    assert.deepEqual(w.sent, ['one', 'two'], `${moments} moments later`);
  }
});

test("a stop waits for what's being sent, not for what's put off", async () => {
  const w = world([]);
  let answer;
  const slow = delivery({
    connections: () => w.list,
    send: () => new Promise((done) => (answer = done)),
    log: (l) => w.logs.push(l),
  });
  slow.pass({ id: 'a' }, { title: 'one' });
  setTimeout(() => answer(), 60);
  await slow.idle(2000);
  assert.deepEqual(w.logs, []);
  slow.pass({ id: 'a' }, { title: 'two' });
  slow.pass({ id: 'a' }, { title: 'three' });
  await slow.idle(60);
  assert.deepEqual(w.logs, ['notify: Chat: 2 not sent, stopped before']);

  const logs = [];
  const off = delivery({ connections: () => w.list, send: () => Promise.reject(down()), log: (l) => logs.push(l) });
  off.pass({ id: 'a' }, { title: 'one' });
  await w.idle();
  const start = Date.now();
  await off.idle(5000);
  assert.ok(Date.now() - start < 1000, "it wouldn't go before its next try");
  assert.equal(logs.at(-1), 'notify: Chat: 1 not sent, stopped before');
});

test("Courierr's own stop waits for the message being sent", async () => {
  const fields = { server: 'http://127.0.0.1:9', topic: 'x' };
  const connection = { id: 'a', type: 'ntfy', name: 'Chat', enabled: true, fields };
  const sent = [];
  const t = await setup({
    notifications: [connection],
    notifySend: async (_, call) => {
      await new Promise((done) => setTimeout(done, 80));
      sent.push(call.title);
    },
  });
  try {
    await t.app.seerr.handle({ notification_type: 'MEDIA_FAILED', subject: 'Glass Comet (2024)' });
    await t.app.finish(5000);
    assert.equal(sent.length, 1);
  } finally {
    await t.stop();
  }
});

test('refused: not sent again, the next one is; shown until one goes', async () => {
  const w = world([new Error('Chat: answered 401')]);
  w.pass('one');
  await w.idle();
  assert.equal(w.box.failing().get('a'), 'Chat: answered 401');
  w.pass('two');
  await w.idle();
  assert.deepEqual([w.sent, w.slept, w.box.failing().size], [['two'], [], 0]);
});

test('too late, or its connection turned off meanwhile: not sent', async () => {
  const w = world(Array.from({ length: 12 }, down));
  w.pass('sam is watching', { keepFor: 60000 });
  w.pass('available');
  await w.idle();
  assert.deepEqual(w.sent, []);
  assert.deepEqual(w.logs.slice(1), [
    'notify: Chat: 1 not sent, too late now',
    'notify: Chat: 1 not sent, too late now',
  ]);
  assert.ok(w.at > 3600000 && w.at < 3 * 3600000, 'an hour, then no more');

  const off = world([down()]);
  off.onSleep = () => (off.list = [{ ...off.list[0], enabled: false }]);
  off.pass('one');
  await off.idle();
  assert.deepEqual([off.sent, off.slept.length], [[], 1]);
});

test('a hundred wait at most: the oldest go', async () => {
  const w = world([down()]);
  for (let n = 0; n < 150; n++) w.pass(n);
  await w.idle();
  assert.equal(w.sent.length, 100);
  assert.deepEqual([w.sent[0], w.sent[1], w.sent.at(-1)], [0, 51, 149]);
});

/** Runs fn(url, got) with a server that answers each POST as `answer(res)` says. */
async function served(answer, fn) {
  const got = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    got.push({ method: req.method, url: req.url, body: body && JSON.parse(body) });
    answer(res);
    res.end(res.body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`, got);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
const hook = (url) => ({ type: 'webhook', name: 'Hook', fields: { url } });
const why = (url) =>
  sendTo(hook(url), { title: 'x' }).then(
    () => null,
    ({ message, isTemporary = false, retryIn }) => ({ message, isTemporary, retryIn }),
  );

test('what an answer means: moved, refused, not now', async () => {
  let answer;
  await served(
    (res) => answer(res),
    async (url, got) => {
      answer = (res) => res.writeHead(301, { Location: 'https://new.example/hook/SECRET' });
      const moved = "Hook: answered 301: it's at https://new.example now, set that address";
      assert.deepEqual(await why(`${url}/hook/SECRET`), { message: moved, isTemporary: false, retryIn: undefined });
      answer = (res) => res.writeHead(302, { Location: '/login' });
      assert.match((await why(url)).message, /^Hook: answered 302: it's at http:\/\/127\.0\.0\.1:\d+ now/);
      assert.deepEqual([got.length, got[1].method], [2, 'POST'], 'never followed');
      answer = (res) => res.writeHead(401);
      assert.deepEqual(await why(url), { message: 'Hook: answered 401', isTemporary: false, retryIn: undefined });
      answer = (res) => res.writeHead(500);
      assert.equal((await why(url)).isTemporary, false, 'it may have sent it on already');
      answer = (res) => res.writeHead(503);
      assert.deepEqual(await why(url), { message: 'Hook: answered 503', isTemporary: true, retryIn: undefined });
      answer = (res) => res.writeHead(429, { 'Retry-After': '2' });
      assert.equal((await why(url)).retryIn, 2000);
      answer = (res) => res.writeHead(503, { 'Retry-After': new Date(Date.now() + 60000).toUTCString() });
      const { retryIn } = await why(url);
      assert.ok(retryIn > 55000 && retryIn <= 60000, 'a date');
      answer = (res) => {
        res.writeHead(429);
        res.body = JSON.stringify({ ok: false, parameters: { retry_after: 35 } });
      };
      assert.equal((await why(url)).retryIn, 35000, "Telegram's own way");
      answer = (res) => res.writeHead(204);
      assert.equal(await why(url), null);
    },
  );
  let gone = '';
  await served(null, async (url) => (gone = url));
  assert.deepEqual(await why(gone), {
    message: 'Hook: no answer (ECONNREFUSED)',
    isTemporary: true,
    retryIn: undefined,
  });
});

test('a long message fits: Telegram, Discord', async (t) => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => (sent.push(JSON.parse(body)), new Response()));
  const call = { title: 'Title', message: '🎬'.repeat(3000) };
  await sendTo({ type: 'telegram', name: 'T', fields: { token: 't', chat: '1' } }, call);
  await sendTo({ type: 'discord', name: 'D', fields: { url: 'http://discord.example' } }, call);
  const [{ text }, { embeds }] = sent;
  assert.ok(text.length <= 4096 && text.endsWith('🎬…') && text.isWellFormed(), String(text.length));
  assert.ok(embeds[0].description.length <= 4000 && embeds[0].description.isWellFormed());
});

test("a tag an iPhone takes (64 bytes): the same for the same text; playback isn't sent later", async () => {
  const tag = (text) => notifyCall({ title: 'x', tag: text }).data.tag;
  assert.equal(tag('jellyfin_leaving movie:700101'), 'jellyfin_leaving movie:700101');
  const long = `jellyfin_leaving ${[1, 2, 3, 4, 5, 6].map((n) => `movie:70010${n}`).join(' ')}`;
  assert.match(tag(long), /^jellyfin_leaving [0-9a-f]{16}$/);
  assert.equal(tag(long), tag(long));
  assert.notEqual(tag(long), tag(`${long} movie:1`));
  assert.ok(Buffer.byteLength(tag(`jellyfin_deleted#${'ș'.repeat(40)}`)) <= 64);

  const published = [];
  const passed = [];
  const box = outbox({
    publish: (topic, _, { keepFor }) => published.push([topic, keepFor]),
    log: () => {},
    connections: () => [{ id: 'a', name: 'Chat', enabled: true }],
    send: async (_, call) => passed.push(call.title),
  });
  await box.notify({ title: 'sam is watching', group: 'jellyfin_playback' });
  box.event('jellyfin', 'playback_started', {});
  await box.notify({ title: 'available', group: 'jellyseerr' });
  await until(() => passed.length === 2);
  assert.deepEqual(published, [
    ['arr/notify', 600000],
    ['arr/event/jellyfin/playback_started', 600000],
    ['arr/notify', undefined],
  ]);
});

test('no answer: sent again only when it never got there', async (t) => {
  const { timeout } = AbortSignal;
  t.mock.method(AbortSignal, 'timeout', () => timeout.call(AbortSignal, 50));
  const silent = createServer(() => {});
  await new Promise((done) => silent.listen(0, '127.0.0.1', done));
  assert.deepEqual(await why(`http://127.0.0.1:${silent.address().port}`), {
    message: 'Hook: no answer (TimeoutError)',
    isTemporary: false,
    retryIn: undefined,
  });
  silent.closeAllConnections();
  await new Promise((done) => silent.close(done));
  // A server with two addresses, neither reached
  const at = (code) => Object.assign(new Error(code), { code, syscall: 'connect' });
  const cause = Object.assign(new AggregateError([at('ETIMEDOUT'), at('ENETUNREACH')]), { code: 'ETIMEDOUT' });
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed', { cause });
  });
  assert.equal((await why('http://chat.example')).isTemporary, true);
  cause.errors[1] = Object.assign(new Error('read'), { code: 'ECONNRESET', syscall: 'read' });
  assert.equal((await why('http://chat.example')).isTemporary, false);
});
