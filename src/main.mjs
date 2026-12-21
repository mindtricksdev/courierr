// Courierr's entry point: the settings from the environment (config.mjs), the MQTT client (its last will says it's
// gone, so the sensors show unavailable instead of old numbers), and a clean stop (what's in hand is finished first; a
// deletion being checked is kept in /config and resumed at the next start, so a stop never waits 30 s for it).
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

let connected = () => {};
// MQTT is optional: without MQTT_URL, no sensors and no arr/notify (the page and the other connections still work)
const mqtt = cfg.mqtt ? mqttClient({ ...cfg.mqtt, clientId: 'courierr', will: { topic: AVAILABILITY, payload: 'offline', qos: 1, retain: true }, onConnect: () => connected(), log }) : null;
const app = courierr(cfg, { mqtt, log });
// Every (re)connection: the sensors' configs and values again (a broker that restarted may have lost them)
connected = () => app.sensors.announce();
await app.start();

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    log(`courierr: ${signal}, finishing what's in hand`);
    await app.stop().catch(() => {});
    await app.idle();
    // Said before going (a clean disconnect doesn't send the last will)
    if (mqtt) {
      mqtt.publish(AVAILABILITY, 'offline', { qos: 1, retain: true });
      await mqtt.close();
    }
    process.exit(0);
  });
}
