// Downloads: every torrent in the download client, and what Courierr decided about it.
import { api } from '../lib/api.js';
import { ago, size } from '../lib/format.js';
import { REFRESH, SEPARATOR, toolbar } from '../lib/frame.js';
import { cell, empty, esc, iconCell, label, note, row, section, stat, statusIcon, table } from '../lib/html.js';
import { kindIcon, runTask } from './shared.js';

const CHECK = {
  id: 'check',
  icon: 'play',
  label: 'Check now',
  title: 'Check the downloads now',
  run: () => runTask('downloads'),
};
const STATES = {
  downloading: 'Downloading',
  seeding: 'Seeding',
  stopped: 'Stopped',
  finished: 'Finished',
  queued: 'Queued',
  checking: 'Checking',
  error: 'Error',
};
const DECISIONS = {
  removed: ['success', 'Removed'],
  remove: ['success', 'Removing'],
  report: ['warning', 'Never imported'],
  keep: ['ghost', 'Left alone'],
};
const COLUMNS = '<th>Name</th><th class="num hide-phone">Size</th><th class="hide-phone">State</th><th>Courierr</th>';
const RULE =
  'A stopped or finished torrent in Radarr’s or Sonarr’s folder whose every video is in the library is removed with ' +
  'its data. One never imported after 2 days is removed too when the library has it in the same or better quality, ' +
  'else reported with the reason.';

export async function downloadsPage(el) {
  toolbar(el, REFRESH, SEPARATOR, CHECK);
  const { on: isOn, at, client, torrents, status, history } = await api('/downloads');
  const notImported = status?.notImported ?? 0;
  const off = `<div class="section">
    ${statusIcon('warning', 'warning')} Clean up finished downloads is off (Settings → Features).
  </div>`;
  el.innerHTML = `
    ${isOn ? '' : off}
    <div class="stats">
      ${stat(torrents.length, `Torrents in ${esc(client ?? 'the client')}`)}
      ${stat(status?.removed ?? 0, 'Removed')}
      ${stat(notImported, 'Never imported', { isWarning: notImported > 0 })}
    </div>
    ${section(
      'Torrents',
      note(at ? `${RULE} Checked ${ago(at)}.` : RULE) +
        (torrents.length ? table(torrents.map(torrentRow), COLUMNS) : empty('The download client has no torrents.')),
    )}
    ${section('History', history.length ? table(history.map(historyRow)) : empty('Nothing yet.'))}`;
}

function torrentRow(t) {
  const [kind, decision] = DECISIONS[t.action] ?? ['ghost', t.action];
  const where = [esc(t.folder), t.instance && esc(t.instance), t.outside && 'added by hand'];
  const isReasonNew = t.why && t.why.toLowerCase() !== decision.toLowerCase();
  return row(
    cell(`<b>${esc(t.name)}</b><div class="small muted">${where.filter(Boolean).join(' · ')}</div>`),
    cell(size(t.size), 'num hide-phone'),
    cell(esc(STATES[t.state] ?? t.state), 'hide-phone'),
    cell(label(decision, kind) + (isReasonNew ? `<div class="small muted">${esc(t.why)}</div>` : '')),
  );
}

const historyRow = (e) => row(iconCell(kindIcon(e)), cell(esc(e.text)), cell(esc(ago(e.at)), 'nowrap small muted'));
