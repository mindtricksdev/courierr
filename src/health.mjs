// The container's healthcheck (Dockerfile HEALTHCHECK): healthy when Courierr wrote its status file in the last
// 2 minutes and says it's ok. Prints the problems otherwise (docker inspect shows them). The state directory is /config
// (an argument names another, for the tests).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const file = join(process.argv[2] || '/config', 'status.json');
try {
  const s = JSON.parse(readFileSync(file, 'utf8'));
  const age = Date.now() - Date.parse(s.at);
  if (!(age < 120000)) {
    console.log(`status written ${Math.round(age / 1000)} s ago: Courierr is stuck or stopped`);
    process.exit(1);
  }
  if (!s.ok) {
    console.log(s.problems.join('; '));
    process.exit(1);
  }
  console.log('ok');
} catch (error) {
  console.log(`no status yet (${error.code ?? error.message})`);
  process.exit(1);
}
