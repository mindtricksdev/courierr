// The "arr" device in Home Assistant: a few numbers about the media apps and the last thing that happened, as MQTT
// sensors (discovery: homeassistant/sensor/arr/<name>/config; values: arr/state/<name>; all retained, so Home Assistant
// has them after its restarts). Read every 5 minutes, and soon after an event that changes them.
//   shows, movies          what Sonarr and Radarr have
//   sonarr_queue, radarr_queue   what they're downloading (or waiting to import), whatever the download client
//   requests, requests_processing   Seerr's requests: all, and approved but not available yet
//   status                 the last thing that happened with a request (Seerr's events): "Ember Tide (2021) Requested"
import { readFileSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { VERSION } from './config.mjs';
import { together, trouble } from './trouble.mjs';

export const AVAILABILITY = 'arr/status';

const RETAINED = { qos: 1, retain: true };

/** name → its sensor (Home Assistant's name is "arr <name>": the entity is sensor.arr_<name>). */
export const SENSORS = {
  shows: { name: 'Shows', icon: 'mdi:television-classic', unit: 'series' },
  movies: { name: 'Movies', icon: 'mdi:movie', unit: 'movies' },
  sonarr_queue: { name: 'Sonarr queue', icon: 'mdi:download', unit: 'episodes' },
  radarr_queue: { name: 'Radarr queue', icon: 'mdi:download', unit: 'movies' },
  requests: { name: 'Requests', icon: 'mdi:movie-search', unit: 'requests' },
  requests_processing: { name: 'Requests processing', icon: 'mdi:calendar-clock', unit: 'requests' },
  status: { name: 'Status', icon: 'mdi:movie-open' },
};

/** Home Assistant's discovery config for one sensor. */
export function discovery(key) {
  const s = SENSORS[key];
  return {
    name: s.name,
    unique_id: `arr_${key}`,
    default_entity_id: `sensor.arr_${key}`,
    state_topic: `arr/state/${key}`,
    availability_topic: AVAILABILITY,
    icon: s.icon,
    ...(s.unit ? { unit_of_measurement: s.unit, state_class: 'measurement' } : {}),
    device: { identifiers: ['arr'], name: 'arr', manufacturer: 'Courierr', model: 'Courierr', sw_version: VERSION },
    origin: { name: 'Courierr', sw_version: VERSION, support_url: 'https://github.com/mindtricksdev/courierr' },
  };
}

/**
 * { radarr, sonarr, seerr (api.mjs), publish, log, everyMs, stateFile, now,
 *   discoveryPrefix, isDiscovered() (whether Home Assistant gets the sensors: read at each announce) }
 * Returns { start(), stop(), refresh(), soon(), setStatus(text), announce(), values }.
 */
export function arrSensors({
  radarr,
  sonarr,
  seerr,
  publish,
  log,
  everyMs = 300000,
  soonMs = 15000,
  stateFile = null,
  discoveryPrefix = 'homeassistant',
  isDiscovered = () => true,
  now = () => Date.now(),
}) {
  const values = {};
  let saved = {};
  try {
    if (stateFile) saved = JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    // Nothing remembered yet: the broker keeps the last status (retained) meanwhile
  }
  if (saved.status) values.status = saved.status;
  let timer = null;
  let soonTimer = null;
  let running = null;
  const wrong = trouble({ name: 'sensors', log, now });

  const say = (key, value) => publish(`arr/state/${key}`, String(value), RETAINED);

  function put(key, value) {
    values[key] = value;
    say(key, value);
  }

  /** What a fresh broker (or Home Assistant) needs: every sensor's config, and every value known. */
  function announce() {
    // Turned off: the configs are cleared (an empty config removes the entity from Home Assistant)
    const isOn = isDiscovered();
    for (const key of Object.keys(SENSORS))
      publish(`${discoveryPrefix}/sensor/arr/${key}/config`, isOn ? discovery(key) : '', RETAINED);
    publish(AVAILABILITY, 'online', RETAINED);
    for (const [key, value] of Object.entries(values)) say(key, value);
  }

  async function readAll() {
    const failed = [];
    const ask = async (label, app, path) => {
      try {
        return await app.get(path);
      } catch (error) {
        failed.push({ error: `${label} (${error.message})`, status: error.status });
        return undefined;
      }
    };
    const [series, movies, sonarrQueue, radarrQueue, counts] = await Promise.all([
      ask('Sonarr', sonarr, '/api/v3/series'),
      ask('Radarr', radarr, '/api/v3/movie'),
      ask('Sonarr queue', sonarr, '/api/v3/queue?pageSize=1'),
      ask('Radarr queue', radarr, '/api/v3/queue?pageSize=1'),
      ask('Seerr', seerr, '/api/v1/request/count'),
    ]);
    if (Array.isArray(series)) put('shows', series.length);
    if (Array.isArray(movies)) put('movies', movies.length);
    if (sonarrQueue) put('sonarr_queue', sonarrQueue.totalRecords ?? 0);
    if (radarrQueue) put('radarr_queue', radarrQueue.totalRecords ?? 0);
    if (counts) {
      put('requests', counts.total ?? 0);
      put('requests_processing', counts.processing ?? 0);
    }
    if (failed.length) wrong.failed(together(failed, `couldn't read ${failed.map((x) => x.error).join(', ')}`));
    else wrong.ok();
  }

  /**
   * Reads them all again; one app not answering leaves its numbers as they were (said in the log, once per failure).
   */
  function refresh() {
    running ??= readAll().finally(() => {
      running = null;
    });
    return running;
  }

  const refreshQuietly = () => refresh().catch((error) => log(`sensors: ${error.message}`));

  function saveStatus(text) {
    if (!stateFile) return;
    // What else the file holds stays (read again: something else may have written it since)
    try {
      saved = JSON.parse(readFileSync(stateFile, 'utf8'));
    } catch {
      // None yet
    }
    saved = { ...saved, status: text };
    try {
      saveJson(stateFile, saved, { pretty: true, mode: 0o600 });
    } catch (error) {
      log(`sensors: couldn't keep the status (${error.message})`);
    }
  }

  return {
    values,
    announce,
    refresh,
    /** A refresh shortly (events come in bursts: one refresh for them all). */
    soon() {
      clearTimeout(soonTimer);
      soonTimer = setTimeout(refreshQuietly, soonMs);
      soonTimer.unref?.();
    },
    /** The status sensor's new text (kept in the state file, so a restart publishes it again). */
    setStatus(text) {
      put('status', text);
      saveStatus(text);
    },
    start() {
      refreshQuietly();
      timer = setInterval(refreshQuietly, everyMs);
      timer.unref?.();
    },
    stop() {
      clearInterval(timer);
      clearTimeout(soonTimer);
    },
  };
}
