// The MQTT client (src/mqtt.mjs) against a small fake broker: the login (and a refused one), QoS 1 retained messages,
// what's published while the broker is down going out once it's back (a retained topic only its newest value), a
// subscription.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mqttClient, mqttProbe, matches } from '../src/mqtt.mjs';
import { fakeBroker } from './fakes.mjs';

const until = async (what, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!what()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

test('logs in, publishes QoS 1 retained, and its last will is set', async () => {
  const broker = await fakeBroker();
  const c = mqttClient({
    host: '127.0.0.1',
    port: broker.port,
    username: 'courierr',
    password: 'secret',
    clientId: 'courierr',
    will: { topic: 'arr/status', payload: 'offline', qos: 1, retain: true },
  });
  try {
    c.publish('arr/state/shows', '57', { qos: 1, retain: true });
    await until(() => broker.published.length === 1 && c.pending() === 0);
    assert.deepEqual(broker.published[0], { topic: 'arr/state/shows', payload: '57', qos: 1, retain: true });
    assert.deepEqual(broker.logins[0], {
      clientId: 'courierr',
      will: { topic: 'arr/status', payload: 'offline' },
      username: 'courierr',
      password: 'secret',
    });
    assert.equal(c.connected(), true);
    assert.equal(c.downSince(), null);
  } finally {
    await c.close();
    await broker.close();
  }
});

test("a wrong password: refused, said once, nothing sent; mqttProbe says the broker's code", async () => {
  const broker = await fakeBroker();
  const logs = [];
  const c = mqttClient({
    host: '127.0.0.1',
    port: broker.port,
    username: 'courierr',
    password: 'wrong',
    log: (l) => logs.push(l),
    backoff: [0.01],
  });
  try {
    c.publish('arr/notify', { title: 'x' }, { qos: 1 });
    await until(() => broker.logins.length >= 3);
    assert.equal(broker.published.length, 0);
    assert.equal(logs.filter((l) => l.includes('refused the login: not authorized')).length, 1);
    assert.equal(c.lastError(), 'not authorized');
    assert.equal(await mqttProbe({ host: '127.0.0.1', port: broker.port, username: 'courierr', password: 'wrong' }), 5);
    assert.equal(
      await mqttProbe({ host: '127.0.0.1', port: broker.port, username: 'courierr', password: 'secret' }),
      0,
    );
  } finally {
    await c.close();
    await broker.close();
  }
});

test("published while the broker is down: sent once it's back, in order, a retained topic only its newest value", async () => {
  const first = await fakeBroker();
  const port = first.port;
  await first.close();
  const c = mqttClient({ host: '127.0.0.1', port, username: 'courierr', password: 'secret', backoff: [0.05] });
  try {
    c.publish('arr/state/queue', '1', { qos: 1, retain: true });
    c.publish('arr/notify', '{"title":"a"}', { qos: 1 });
    c.publish('arr/state/queue', '2', { qos: 1, retain: true });
    assert.equal(c.connected(), false);
    assert.equal(c.pending(), 2);
    const broker = await fakeBroker({ port });
    try {
      await until(() => broker.published.length === 2 && c.pending() === 0);
      assert.deepEqual(
        broker.published.map((m) => `${m.topic}=${m.payload}`),
        ['arr/notify={"title":"a"}', 'arr/state/queue=2'],
      );
      // A broker restart: reconnects by itself
      broker.kick();
      await until(() => !c.connected());
      await until(() => c.connected());
      c.publish('arr/event/x/y', '{}');
      await until(() => broker.published.length === 3);
    } finally {
      await broker.close();
    }
  } finally {
    await c.close();
  }
});

test('subscribe: retained messages arrive, + and # match', async () => {
  const broker = await fakeBroker();
  const pub = mqttClient({ host: '127.0.0.1', port: broker.port, username: 'courierr', password: 'secret' });
  const sub = mqttClient({ host: '127.0.0.1', port: broker.port, username: 'courierr', password: 'secret' });
  try {
    pub.publish('arr/state/shows', '57', { qos: 1, retain: true });
    await until(() => broker.retained.size === 1);
    const got = [];
    sub.subscribe('arr/state/+', (topic, payload, { retain }) => got.push([topic, payload.toString(), retain]));
    await until(() => got.length === 1);
    assert.deepEqual(got, [['arr/state/shows', '57', true]]);
    assert.ok(matches('arr/#', 'arr/event/jellyfin/playback_started'));
    assert.ok(!matches('arr/state/+', 'arr/state/a/b'));
  } finally {
    await pub.close();
    await sub.close();
    await broker.close();
  }
});
