// Settings → Features: what Courierr does, each part on or off.
import { api, attempt, saveSettings, toast } from '../lib/api.js';
import { redraw, saveBar } from '../lib/frame.js';
import { esc, field, label, section } from '../lib/html.js';

const GROUPS = [
  ['Notifications', ['notifications', 'haSensors']],
  ['Keep the apps in step', ['cleanupOnDelete', 'cleanupDryRun', 'trimTracks', 'setSubtitles', 'cleanupDownloads']],
];
const NEEDS = { bazarr: 'Bazarr', downloadClient: 'a download client' };

export async function featuresPage(el) {
  const { features, featureInfo } = await api('/settings');
  saveBar(el, false);
  // Only what's changed here: the rest may have been changed in another tab, or on another device
  const changed = {};
  const save = () =>
    attempt(async () => {
      await saveSettings({ features: changed });
      toast('Settings saved: applied now');
      await redraw(el);
    });
  el.innerHTML = GROUPS.map(([title, names]) =>
    section(title, names.map((name) => featureField(name, featureInfo[name], features[name])).join('')),
  ).join('');
  for (const box of el.querySelectorAll('input[data-feature]')) {
    box.onchange = () => {
      const name = box.dataset.feature;
      if (box.checked === features[name]) delete changed[name];
      else changed[name] = box.checked;
      box.parentElement.lastChild.textContent = box.checked ? ' On' : ' Off';
      saveBar(el, Object.keys(changed).length > 0, save);
    };
  }
}

function featureField(name, { label: title, help, available: isAvailable, needs, destructive: isDestructive }, isOn) {
  const id = `feature-${name}`;
  return field(
    esc(title),
    `<label class="check ${isAvailable ? '' : 'disabled'}"><input type="checkbox" id="${id}" data-feature="${name}"
      ${isOn ? 'checked' : ''} ${isAvailable ? '' : 'disabled'}> ${isOn ? 'On' : 'Off'}</label>
    ${isDestructive ? label('changes files', 'warning') : ''}
    <div class="help">${esc(help)}</div>
    ${isAvailable ? '' : `<div class="help warn">Needs ${NEEDS[needs]} (Settings → Connections).</div>`}`,
    { id },
  );
}
