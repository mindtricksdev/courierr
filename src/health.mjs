// The container's healthcheck (Dockerfile HEALTHCHECK): healthy when Courierr itself works: it wrote its status file
// in the last 2 minutes (its timers run, /config is writable). Another app being down (Seerr, Jellyfin, the broker,
// Bazarr, the download client) isn't Courierr being sick: it's said (docker inspect shows it) and on the page and in
// the status file's problems, but the container stays healthy, so nothing restarts it for someone else's trouble. The
// state directory is /config (an argument names another, for the tests).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FRESH = 2 * 60000;

const file = join(process.argv[2] || '/config', 'status.json');
try {
  const s = JSON.parse(readFileSync(file, 'utf8'));
  const age = Date.now() - Date.parse(s.at);
  if (!(age < FRESH)) {
    console.log(`status written ${Math.round(age / 1000)} s ago: Courierr is stuck or stopped`);
    process.exit(1);
  }
  console.log(s.ok ? 'ok' : `ok, but: ${s.problems.join('; ')}`);
} catch (error) {
  console.log(`no status yet (${error.code ?? error.message})`);
  process.exit(1);
}
