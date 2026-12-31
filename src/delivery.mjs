// Messages on their way to the notification connections (notifiers.mjs): to each one at a time, in order. One that
// can't be reached, or asks to wait (429), gets its messages later, for up to an hour; a message it refused, or may
// have taken without answering, isn't sent again.
import { sendTo } from './notifiers.mjs';

const KEPT = 3600000;
const WAITS = [5000, 30000, 120000, 600000];
/** With more than this waiting, the oldest go. */
const MOST = 100;

const nap = (ms) =>
  new Promise((done) => {
    setTimeout(done, ms).unref();
  });

/**
 * { connections() (as they're set now), send, log, now, sleep } → { pass(connection, call, { keepFor }) (ms: not sent
 * later than this), failing() (id → why its last message didn't go, until one does), idle(ms) (once nothing
 * is being sent, or that long after: what still waits then is only said) }.
 */
export function delivery({ connections, send = sendTo, log, now = () => Date.now(), sleep = nap }) {
  const failing = new Map();
  /** id → what waits for it, the one being sent first. */
  const waiting = new Map();
  /** The ids whose first one is put off, not being sent. */
  const resting = new Set();

  function pass({ id }, call, { keepFor = KEPT } = {}) {
    const message = { call, until: now() + keepFor };
    const queue = waiting.get(id);
    if (!queue) {
      waiting.set(id, [message]);
      sendAll(id);
      return;
    }
    queue.push(message);
    if (queue.length > MOST) queue.splice(1, 1);
  }

  async function sendAll(id) {
    const queue = waiting.get(id);
    let failures = 0;
    while (queue.length) {
      const connection = connections().find((c) => c.id === id && c.enabled);
      if (!connection) break;
      const [message] = queue;
      const error = await send(connection, message.call).then(
        () => null,
        (e) => e,
      );
      if (!error) {
        failing.delete(id);
        failures = 0;
        queue.shift();
        continue;
      }
      if (failing.get(id) !== error.message) log(`notify: ${error.message}`);
      failing.set(id, error.message);
      if (!error.isTemporary) {
        queue.shift();
        continue;
      }
      resting.add(id);
      await sleep(error.retryIn ?? WAITS[Math.min(failures++, WAITS.length - 1)]);
      resting.delete(id);
      const late = queue.filter((m) => m.until < now());
      if (late.length) log(`notify: ${connection.name}: ${late.length} not sent, too late now`);
      queue.splice(0, queue.length, ...queue.filter((m) => m.until >= now()));
    }
    // (at once: one that comes from now on starts again)
    waiting.delete(id);
  }

  async function idle(ms) {
    const until = Date.now() + ms;
    const isSending = () => [...waiting.keys()].some((id) => !resting.has(id));
    while (isSending() && Date.now() < until) await new Promise((done) => setTimeout(done, 50));
    for (const [id, queue] of waiting) {
      const { name } = connections().find((c) => c.id === id) ?? {};
      log(`notify: ${name ?? id}: ${queue.length} not sent, stopped before`);
    }
  }

  return { pass, failing: () => failing, idle };
}
