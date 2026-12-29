// What Courierr says about itself, in /config/status.json (written every 30 s): the container's healthcheck
// (health.mjs) reads it, so Courierr needs no port. Healthy: written in the last 2 minutes, and ok.
//   ok   the last Seerr poll and library read succeeded within 5 minutes, and the broker is connected (or was, in the
//        last 10 minutes: Home Assistant restarting takes a minute or two), and no job (tracks, subtitles, downloads)
//        is stuck on a problem (trouble.mjs: Bazarr or the download client not answering for 5 minutes)
//   tracks, subtitles, downloads   each job's results (files trimmed and space freed, the pass's progress; the
//        subtitle language set; torrents removed and never imported)
import { saveJson } from './files.mjs';

const FRESH = 5 * 60000;
const MQTT_GRACE = 10 * 60000;

/** { file, parts: () => ({ seerrOk, libraryOk, mqttDownSince, socket, ... }), now }. */
export function statusFile({ file, parts, log = () => {}, now = () => Date.now(), everyMs = 30000 }) {
  let timer = null;
  // The apps have as long to answer after a start
  const started = now();
  let said = '';
  function body() {
    const p = parts();
    const t = now();
    const problems = [];
    if (p.seerrSetUp === false) problems.push("Seerr isn't set up (Settings → Connections)");
    else {
      if (p.seerrPolling && t - (p.seerrOk || started) > FRESH) problems.push('Seerr not polled lately');
      if (t - (p.libraryOk || started) > FRESH) problems.push("Jellyfin's library not read lately");
    }
    if (p.mqttDownSince !== null && t - p.mqttDownSince > MQTT_GRACE) problems.push('not connected to the MQTT broker');
    // The jobs (tracks, subtitles, downloads): what stops one, said until it works again
    for (const job of [p.tracks, p.subtitles, p.downloads]) if (job?.problem) problems.push(job.problem);
    return { at: new Date(t).toISOString(), ok: problems.length === 0, problems, ...p };
  }
  function write() {
    const b = body();
    const problems = b.problems.join('; ');
    if (problems !== said) log(`status: ${problems || 'ok'}`);
    said = problems;
    try {
      saveJson(file, b, { pretty: true });
    } catch (error) {
      log(`status: couldn't write ${file} (${error.message})`);
    }
    return b;
  }
  return {
    body,
    write,
    start() {
      timer = setInterval(write, everyMs);
      timer.unref?.();
    },
    stop: () => clearInterval(timer),
  };
}
