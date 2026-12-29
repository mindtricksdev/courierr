// Settings → Connections: whether each app answers, and where Seerr, Bazarr, the download client and the broker are.
import { api, attempt, saveSettings, toast } from '../lib/api.js';
import { REFRESH, show, toolbar } from '../lib/frame.js';
import { cell, esc, iconCell, label, note, onClick, row, section, statusIcon, table } from '../lib/html.js';
import { CONNECTIONS, connectionForm, readConnection, testOnClick } from './connection-forms.js';

const FROM_SEERR = ['Jellyfin', 'Sonarr', 'Radarr'];
const COLUMNS = '<th></th><th>App</th><th class="hide-phone">Set in</th><th>State</th>';
const INTRO =
  'Where Courierr finds each app. Radarr, Sonarr and Jellyfin are read from Seerr’s own settings; the others are set ' +
  'below, or in Courierr’s environment (README, “Settings”), which then locks them here. No key is ever shown.';

export async function connectionsPage(el) {
  toolbar(REFRESH);
  const [status, settings] = await Promise.all([api('/status'), api('/settings')]);
  el.innerHTML = `
    ${section('Apps', note(INTRO) + table(status.connections.map(appRow), COLUMNS))}
    ${connectionForm(settings, 'seerr')}
    ${connectionForm(settings, 'bazarr', { isOptional: true })}
    ${connectionForm(settings, 'downloadClient', { isOptional: true })}
    ${connectionForm(settings, 'mqtt', { isOptional: true })}`;
  testOnClick(el, settings, '/connections/test');
  onClick(el, '[data-save]', ({ dataset: { save: name } }) =>
    attempt(async () => {
      await saveSettings({ [name]: readConnection(settings, name) });
      toast(`${CONNECTIONS[name].title} saved: applied now`);
      show();
    }),
  );
  fillFound(el, settings);
}

function appRow({ name, version, where, configured: isSetUp, ok: isOk, detail, fromSeerr }) {
  let icon = statusIcon('info');
  let state = label('Not set up');
  if (isSetUp) {
    icon = isOk ? statusIcon('ok', 'ok') : statusIcon('error', 'error');
    state = isOk ? label('Connected', 'success') : `${label('Failing', 'danger')} ${esc(detail)}`;
  }
  return row(
    iconCell(icon, 30),
    cell(`<b>${esc(name)}</b>${version ? ` <span class="muted small">${esc(version)}</span>` : ''}
      <div class="small muted">${isSetUp ? esc(where) : 'not set up'}</div>`),
    cell(fromSeerr || FROM_SEERR.includes(name) ? 'Seerr’s settings' : 'Below', 'hide-phone small'),
    cell(state, 'small'),
  );
}

/** What Courierr found for the apps not set yet, filled into their forms: only a password is left to type. */
async function fillFound(el, settings) {
  const all = await api('/connections/found').catch(() => ({}));
  for (const [name, found] of Object.entries(all)) {
    const form = el.querySelector(`[data-connection="${name}"]`);
    // Another page by now, or already being typed in
    const isTouched = [...(form?.querySelectorAll('input, select') ?? [])].some((i) => i.value);
    if (!found || !form?.isConnected || isTouched) continue;
    for (const key of ['type', 'url', 'username'])
      if (found[key]) form.querySelector(`#${name}-${key}`).value = found[key];
    const what = name === 'downloadClient' ? settings.clientTypes[found.type] : CONNECTIONS[name].title;
    const where = found.from ? `in ${esc(found.from)}’s settings` : 'on your network';
    form
      .querySelector('p')
      .insertAdjacentHTML(
        'afterend',
        `<p class="small">${label('Found', 'success')} ${esc(what)} ${where}. ${whatIsLeft(name, found)}</p>`,
      );
  }
}

function whatIsLeft(name, found) {
  if (name === 'bazarr' && !found.keyFromFile) return 'Type its API key and press Save.';
  if (name !== 'bazarr' && found.needsLogin) return 'Type its login and press Save.';
  return 'Press Save to use it.';
}
