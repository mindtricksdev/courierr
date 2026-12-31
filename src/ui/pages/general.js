// Settings → General: who has to sign in, the API key, updates, the theme, where things are, the messages' links.
import { api, attempt, post, saveSettings, toast } from '../lib/api.js';
import { redraw, saveBar } from '../lib/frame.js';
import { esc, field, input, section, select } from '../lib/html.js';
import { icon } from '../lib/icons.js';
import { linkField, LINKS, readLinks } from './connection-forms.js';

const AUTHENTICATION = { enabled: 'Enabled', disabledForLocalAddresses: 'Disabled for Local Addresses' };
const THEMES = { dark: 'Dark', light: 'Light', auto: 'Same as the system' };
const HELP = {
  authentication:
    'Change which requests authentication is required for. Behind Docker’s port mapping every visitor may look local: ' +
    'do not change unless you understand the risks.',
  frames:
    'Dashboards on another host that may show this page in a frame (Organizr, Homarr), comma separated. One on this ' +
    'same host always may. Signing in inside the frame needs the same host or domain: otherwise use its own tab.',
};

export async function generalPage(el) {
  const settings = await api('/settings');
  saveBar(el, false);
  const { general } = settings;
  const frames = (general.frameFrom ?? []).join(', ');
  el.innerHTML = `
    ${section('Security', securityFields(general, frames))}
    ${section('Updates', updatesField(general.checkUpdates))}
    ${section('UI', field('Theme', select('theme', THEMES, { value: theme() }), { id: 'theme', help: 'Kept in this browser.' }))}
    ${section(
      'Host',
      fact('Port Number', general.port, 'Courierr’s page and its API (/api/v1).') +
        fact('Time zone', general.timeZone, 'TZ in the environment: times in messages and logs.') +
        fact('State folder', general.dataDir, 'Settings, the activity list, what each job remembers.') +
        fact('Log files', general.logs, 'courierr.txt, rotated at 1 MB (five kept).'),
    )}
    ${section(
      'Links in messages',
      linkField(settings, 'seerrPublicUrl', { value: general.seerrPublicUrl, found: general.seerrFoundUrl }) +
        linkField(settings, 'jellyfinPublicUrl', { value: general.jellyfinPublicUrl, found: general.jellyfinFoundUrl }),
    )}`;
  const control = (id) => el.querySelector(`#${id}`);

  /** What the form says now, as it's saved. */
  const typed = () => ({
    authRequired: control('auth').value,
    checkUpdates: control('updates').checked,
    frameFrom: control('frames').value,
    ...readLinks(settings),
  });
  const before = typed();
  // Only what's changed here: the rest may have been changed in another tab, or on another device
  const changes = () => Object.fromEntries(Object.entries(typed()).filter(([key, value]) => value !== before[key]));
  const save = () =>
    attempt(async () => {
      await saveSettings({ general: changes() });
      toast('Settings saved');
      await redraw(el);
    });
  const changed = () => saveBar(el, Object.keys(changes()).length > 0, save);
  for (const id of ['auth', 'updates']) control(id).onchange = changed;
  for (const id of ['frames', ...Object.keys(LINKS).map((key) => `link-${key}`)]) control(id).oninput = changed;

  control('theme').onchange = (e) => setTheme(e.target.value);
  const key = control('apikey');
  control('show-key').onclick = () => {
    key.type = key.type === 'password' ? 'text' : 'password';
  };
  control('new-key').onclick = () => {
    if (!confirm('Make a new API key? Scripts using the old one stop working.')) return;
    attempt(async () => {
      key.value = (await post('/settings/apikey')).general.apiKey;
      key.type = 'text';
      toast('New API key made');
    });
  };
}

const securityFields = ({ authRequired, apiKey }, frames) =>
  fact(
    'Authentication',
    'Jellyfin administrator (login page)',
    'Only a Jellyfin administrator can sign in; Jellyfin checks the password.',
  ) +
  field('Authentication Required', select('auth', AUTHENTICATION, { value: authRequired }), {
    id: 'auth',
    help: HELP.authentication,
  }) +
  field('Allowed to embed', input('frames', { value: frames, placeholder: 'http://192.168.1.5:8095' }), {
    id: 'frames',
    help: HELP.frames,
  }) +
  field(
    'API Key',
    `<div style="display:flex;gap:8px;max-width:520px">
      <input type="password" id="apikey" value="${esc(apiKey)}" placeholder="${apiKey ? '' : 'Sign in to see it'}"
        readonly aria-label="API key">
      <button class="btn icon-only" id="show-key" title="Show">${icon('info')}</button>
      <button class="btn icon-only danger" id="new-key" title="Regenerate">${icon('refresh')}</button>
    </div>`,
    { id: 'apikey', help: 'For scripts: send it as the X-Api-Key header to /api/v1.' },
  );

const updatesField = (isOn) =>
  field(
    'Check for updates',
    `<label class="check">
      <input type="checkbox" id="updates" ${isOn ? 'checked' : ''}> Ask GitHub for a newer Courierr every 6 hours
    </label>`,
    { id: 'updates', help: 'Only shows “update available” on System → Status; nothing is installed.' },
  );

/** Something the page only tells. */
const fact = (title, value, help) =>
  field(
    title,
    `<div style="padding-top:6px;color:var(--text-strong)">${esc(value) || '<span class="muted">none</span>'}</div>`,
    { help },
  );

// ---- the theme: kept in this browser (index.html sets it before anything paints)

function theme() {
  try {
    return localStorage.getItem('courierr-theme') || 'dark';
  } catch {
    return 'dark';
  }
}

function setTheme(name) {
  try {
    localStorage.setItem('courierr-theme', name);
  } catch {
    // This browser keeps nothing
  }
  const system = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = name === 'auto' ? system : name;
}
