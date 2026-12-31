// Settings → Connections: whether each app answers, and where Seerr, Bazarr, the download client and the broker are.
import { api, attempt, saveSettings, toast } from '../lib/api.js';
import { keepStatus, keepUnsaved, lastStatus, REFRESH, toolbar, updateHtml } from '../lib/frame.js';
import { cell, esc, iconCell, label, note, onClick, row, section, statusIcon, table, typedIn } from '../lib/html.js';
import { CONNECTIONS, connectionForm, readConnection, sayLostSecret, testOnClick } from './connection-forms.js';

const FROM_SEERR = ['Jellyfin', 'Sonarr', 'Radarr'];
const COLUMNS = '<th></th><th>App</th><th class="hide-phone">Set in</th><th>State</th>';
const INTRO =
  'Where Courierr finds each app. Radarr, Sonarr and Jellyfin are read from Seerr’s own settings; the others are set ' +
  'below, or in Courierr’s environment (README, “Settings”), which then locks them here. No key is ever shown.';

export async function connectionsPage(el) {
  toolbar(el, REFRESH);
  const known = lastStatus();
  const [settings, status] = await Promise.all([api('/settings'), known ?? api('/status')]);
  el.innerHTML = `
    ${section('Apps', `${note(INTRO)}<div id="apps">${appsTable(status)}</div>`)}
    ${Object.keys(CONNECTIONS)
      .map((name) => formOf(settings, name))
      .join('')}`;
  // What each form said when it was drawn: what differs isn't saved
  const drawn = new Map();
  const formNamed = (name) => el.querySelector(`[data-connection="${name}"]`);
  const drawnNow = (name) => drawn.set(name, typedIn(formNamed(name)));
  const changed = () =>
    keepUnsaved(
      el,
      Object.keys(CONNECTIONS).some((name) => typedIn(formNamed(name)) !== drawn.get(name)),
    );

  /** One form's buttons, and what it says now; `settings`: those it was drawn with. */
  function setUp(name, settings) {
    const form = formNamed(name);
    const { title, fields } = CONNECTIONS[name];
    testOnClick(form, settings, '/connections/test');
    onClick(form, '[data-save]', () =>
      attempt(async () => {
        const now = await api('/settings');
        if (JSON.stringify(now[name]) !== JSON.stringify(settings[name])) {
          drawAgain(name, now);
          throw new Error(`${title} was changed somewhere else meanwhile. Nothing is saved: this is how it is now.`);
        }
        const given = readConnection(settings, name);
        const saved = await saveSettings({ [name]: given });
        toast(`${title} saved: applied now`);
        if (!saved.keyFiles[name])
          sayLostSecret(title, secretsOf(fields), { before: settings[name], given, after: saved[name] });
        drawAgain(name, saved);
        await refreshApps(el);
      }),
    );
    drawnNow(name);
  }

  /** One form as `settings` say it, that one alone: something may be typed in the others. */
  function drawAgain(name, settings) {
    if (!el.isConnected) return;
    formNamed(name).outerHTML = formOf(settings, name);
    setUp(name, settings);
    changed();
  }
  for (const name of Object.keys(CONNECTIONS)) setUp(name, settings);
  el.oninput = changed;
  refreshApps(el).catch(() => {});
  await fillFound(el, settings, drawnNow);
}

const secretsOf = (fields) => fields.filter((f) => f.isSecret);
const formOf = (settings, name) => connectionForm(settings, name, { isOptional: name !== 'seerr' });
const appsTable = (status) => table(status.connections.map(appRow), COLUMNS);

async function refreshApps(el) {
  const status = await api('/status?fresh');
  keepStatus(status);
  if (el.isConnected) updateHtml(el.querySelector('#apps'), appsTable(status));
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

/**
 * What Courierr found for the apps not set yet, filled into their forms: only a password is left to type. filled(name):
 * called for each.
 */
async function fillFound(el, settings, filled) {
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
    filled(name);
  }
}

function whatIsLeft(name, found) {
  if (name === 'bazarr' && !found.keyFromFile) return 'Type its API key and press Save.';
  if (name !== 'bazarr' && found.needsLogin) return 'Type its login and press Save.';
  return 'Press Save to use it.';
}
