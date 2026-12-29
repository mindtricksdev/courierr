// Courierr's entry point: the environment's overrides (config.mjs), the MQTT client for the broker set up (its last
// will says it's gone, so the sensors show unavailable instead of old numbers), and a clean stop (what's in hand is
// finished first; a deletion being checked is kept in /config and resumed at the next start, so a stop never waits 30 s
// for it).
import { readConfig, ConfigError } from './config.mjs';
import { mqttClient } from './mqtt.mjs';
import { courierr } from './app.mjs';
import { AVAILABILITY } from './sensors.mjs';

const log = (line) => console.log(line);
let cfg;
try {
  cfg = readConfig();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`courierr: ${error.message} (README.md, "Settings")`);
  process.exit(1);
}

// MQTT is optional: without a broker, no sensors and no arr/notify (the page and the other connections still work)
const mqttConnect = (opts) =>
  mqttClient({
    clientId: 'courierr',
    will: { topic: AVAILABILITY, payload: 'offline', qos: 1, retain: true },
    log,
    ...opts,
  });
const app = courierr(cfg, { mqttConnect, log });
await app.start();

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    log(`courierr: ${signal}, finishing what's in hand`);
    await app.stop().catch(() => {});
    await app.idle();
    // Said before going (a clean disconnect doesn't send the last will)
    if (app.mqtt.configured()) {
      app.mqtt.publish(AVAILABILITY, 'offline', { qos: 1, retain: true });
      await app.mqtt.close();
    }
    process.exit(0);
  });
}
