// The first start: Seerr isn't set up, so nobody can sign in yet. The token from Courierr's log opens the setup: what
// was found on the usual names is confirmed in one step (only what's missing is asked), or typed by hand in two.
import { attempt, post, toast } from '../lib/api.js';
import { showAlone } from '../lib/frame.js';
import { esc, field, input, label, note, section } from '../lib/html.js';
import {
  connectionForm,
  isAllLocked,
  linkField,
  LINKS,
  readConnection,
  readLinks,
  testOnClick,
} from './connection-forms.js';
import { renderSignIn } from './sign-in.js';

const NAMES = { seerr: 'Seerr', bazarr: 'Bazarr', downloadClient: 'Download client', mqtt: 'MQTT' };
const OPTIONAL = ['bazarr', 'downloadClient', 'mqtt'];

export function renderSetup() {
  const screen = showAlone(
    'Set up',
    `<div class="login">
      <div class="panel">
        <div class="top"><img src="/logo.svg" alt="Courierr logo"><span>Courierr</span></div>
        <form id="token">
          <div class="why" style="text-align:left">
            Welcome. Courierr isn’t set up yet. To show it’s you, enter the setup token from Courierr’s log:
            <code>docker logs courierr</code>. (With Seerr’s config folder mounted at <code>/seerr</code>, it sets
            itself up.)
          </div>
          <input type="text" name="token" placeholder="Setup token" autocomplete="off" required autofocus
            aria-label="Setup token">
          <button class="btn primary" type="submit">Continue</button>
          <div class="err" id="err"></div>
        </form>
      </div>
    </div>`,
  );
  screen.querySelector('#token').onsubmit = async (e) => {
    e.preventDefault();
    const token = new FormData(e.target).get('token').trim();
    try {
      const settings = await post('/setup/check', { token });
      if (Object.values(settings.found ?? {}).some(Boolean)) confirmFound(token, settings);
      else askSeerr(token, settings);
    } catch (error) {
      screen.querySelector('#err').textContent = error.message;
    }
  };
}

/** A wide panel with its steps' HTML and its buttons; returns it. */
const wide = (title, html, buttons) =>
  showAlone(
    'Set up',
    `<div class="login">
      <div class="panel wide">
        <div class="top"><img src="/logo.svg" alt="Courierr logo"><span>${title}</span></div>
        <div class="steps">${html}<div class="actions">${buttons}</div></div>
      </div>
    </div>`,
  );

/** Saves everything; then a Jellyfin administrator can sign in. */
const finish = (body) =>
  attempt(async () => {
    await post('/setup', body);
    renderSignIn({ note: 'Courierr is set up. Sign in with a Jellyfin administrator account.' });
  });

// ---- what was found, to confirm

function confirmFound(token, settings) {
  const found = settings.found ?? {};
  // Seerr with only its address set still needs its key
  const seerr = settings.seerr?.url ? { url: settings.seerr.url } : found.seerr;
  const hasSeerrKey = settings.keyFiles?.seerr || !!settings.seerr?.apiKey;
  const isSet = (name) =>
    isAllLocked(settings, name) || !!(name === 'seerr' ? settings.seerr?.url && hasSeerrKey : settings[name]);
  const missing = OPTIONAL.filter((name) => !found[name] && !isSet(name)).map((name) => NAMES[name]);
  const them = missing.length > 1 ? 'them' : 'it';
  const screen = wide(
    'Found on your network',
    `${isSet('seerr') ? foundBox('seerr', 'Already set (the environment or a saved value).') : seerrBox(settings, seerr)}
    ${found.bazarr ? bazarrBox(found.bazarr) : ''}
    ${found.downloadClient ? clientBox(found.downloadClient, settings.clientTypes) : ''}
    ${found.mqtt ? brokerBox(found.mqtt) : ''}
    ${
      missing.length
        ? note(`Not found: ${missing.join(', ')}. Add ${them} later in Settings → Connections if you use ${them}.`)
        : ''
    }`,
    `<button class="btn" id="manual">Set up by hand</button>
    <button class="btn primary" id="good">Looks good</button>`,
  );
  const typed = (id) => document.getElementById(id)?.value ?? '';
  const isUsed = (name) => document.getElementById(`use-${name}`).checked;

  /** What was found, with what's typed next to it: { seerr, bazarr, downloadClient, mqtt }, those there are. */
  function given() {
    const all = {};
    if (!isSet('seerr')) all.seerr = { url: seerr?.url ?? typed('found-seerr-url'), apiKey: typed('found-seerr-key') };
    if (found.bazarr) all.bazarr = { url: found.bazarr.url, apiKey: typed('found-bazarr-key') };
    if (found.downloadClient) {
      const { type, url } = found.downloadClient;
      const login = { username: typed('found-client-user'), password: typed('found-client-password') };
      all.downloadClient = { type, url, ...login };
    }
    if (found.mqtt) {
      const login = { username: typed('found-mqtt-user'), password: typed('found-mqtt-password') };
      all.mqtt = { url: found.mqtt.url, ...login };
    }
    return all;
  }

  // The forms, filled with it
  screen.querySelector('#manual').onclick = () => {
    for (const [name, value] of Object.entries(given())) settings[name] = { ...settings[name], ...value };
    askSeerr(token, settings);
  };
  screen.querySelector('#good').onclick = () => {
    const used = Object.entries(given()).filter(([name]) => name === 'seerr' || isUsed(name));
    finish({ token, ...Object.fromEntries(used) });
  };
}

/** One app found: what's known of it, and what's left to ask. An optional one can be left out. */
function foundBox(name, html, asks = '') {
  const title = OPTIONAL.includes(name)
    ? `<label style="display:inline-flex;gap:8px;align-items:center">
        <input type="checkbox" id="use-${name}" checked> ${NAMES[name]}
      </label>`
    : NAMES[name];
  return section(title, note(html) + asks);
}

const ask = (id, title, { isSecret = false, placeholder } = {}) =>
  field(title, input(id, { placeholder, isSecret, autocomplete: isSecret ? 'new-password' : 'off' }), { id });
const askLogin = (id) => ask(`${id}-user`, 'Username') + ask(`${id}-password`, 'Password', { isSecret: true });
const askKey = (id, app) => ask(id, 'API Key', { isSecret: true, placeholder: `${app} → Settings → General` });

function seerrBox({ keyFiles, seerr }, found) {
  const isKnown = !!seerr?.url;
  const key = keyFiles?.seerr ? '' : askKey('found-seerr-key', 'Seerr');
  if (!found) {
    const url = ask('found-seerr-url', 'URL', { placeholder: 'http://seerr:5055' });
    return foundBox('seerr', 'Not found on the usual names.', url + key);
  }
  const version = found.version ? ` (version ${esc(found.version)})` : '';
  const itsKey = keyFiles?.seerr ? ' Its API key is read from its settings.json.' : '';
  return foundBox('seerr', `${isKnown ? 'It’s' : 'Found'} at <b>${esc(found.url)}</b>${version}.${itsKey}`, key);
}

const bazarrBox = ({ url, keyFromFile }) =>
  foundBox(
    'bazarr',
    `Found at <b>${esc(url)}</b>.${keyFromFile ? ' Its API key is read from its config.yaml.' : ''}`,
    keyFromFile ? '' : askKey('found-bazarr-key', 'Bazarr'),
  );

const clientBox = ({ type, url, from, needsLogin }, clientTypes) =>
  foundBox(
    'downloadClient',
    `${esc(clientTypes[type] ?? type)} found at <b>${esc(url)}</b>.${
      from ? ` Its login is read from ${esc(from)}’s settings.` : ''
    }`,
    needsLogin ? askLogin('found-client') : '',
  );

const brokerBox = ({ url, needsLogin }) =>
  foundBox(
    'mqtt',
    `A broker found at <b>${esc(url.replace(/^mqtt:\/\//, ''))}</b>.`,
    needsLogin ? askLogin('found-mqtt') : '',
  );

// ---- by hand, in two steps. `settings` keeps what's typed, so Back shows it again; everything is saved at the end

function step(token, settings, title, html, buttons) {
  const screen = wide(title, html, buttons);
  testOnClick(screen, settings, '/setup/test', { token });
  for (const button of screen.querySelectorAll('[data-save]')) button.remove();
  return screen;
}

function askSeerr(token, settings, typed = {}) {
  const screen = step(
    token,
    settings,
    '1 of 2: Seerr',
    connectionForm(settings, 'seerr'),
    '<button class="btn primary" id="next">Next</button>',
  );
  screen.querySelector('#next').onclick = () =>
    attempt(async () => {
      const value = readConnection(settings, 'seerr');
      const { message } = await post('/setup/test', { token, kind: 'seerr', value });
      toast(message);
      keepTyped(settings, typed, ['seerr']);
      askTheRest(token, settings, typed);
    });
}

function askTheRest(token, settings, typed) {
  const links = Object.keys(LINKS).map((key) => linkField(settings, key, { value: settings.general[key] }));
  const screen = step(
    token,
    settings,
    '2 of 2: The rest, if you use them',
    OPTIONAL.map((name) => connectionForm(settings, name, { isOptional: true })).join('') +
      section(`Links in messages ${label('optional')}`, links.join('')),
    '<button class="btn" id="back">Back</button><button class="btn primary" id="finish">Finish</button>',
  );
  screen.querySelector('#back').onclick = () => {
    keepTyped(settings, typed, OPTIONAL);
    Object.assign(settings.general, readLinks(settings));
    askSeerr(token, settings, typed);
  };
  screen.querySelector('#finish').onclick = () => {
    keepTyped(settings, typed, OPTIONAL);
    const body = { token, general: readLinks(settings) };
    for (const name of Object.keys(NAMES)) if (!isAllLocked(settings, name)) body[name] = typed[name];
    finish(body);
  };
}

function keepTyped(settings, typed, names) {
  for (const name of names) {
    typed[name] = readConnection(settings, name);
    if (typed[name]) settings[name] = { ...settings[name], ...typed[name] };
  }
}
