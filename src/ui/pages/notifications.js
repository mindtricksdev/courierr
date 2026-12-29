// Settings → Notifications: where the readable messages go besides MQTT, one tile per connection.
import { api, attempt, post, saveSettings, toast } from '../lib/api.js';
import { show, toolbar } from '../lib/frame.js';
import { esc, field, input, label, note, onClick, section } from '../lib/html.js';
import { icon } from '../lib/icons.js';

export async function notificationsPage(el) {
  toolbar();
  const settings = await api('/settings');
  const { notifications, notifierTypes, features } = settings;
  const hasMqtt = !!settings.general.mqtt;
  const about = [
    `Every readable message goes to each enabled connection${hasMqtt ? ' and to MQTT' : ''}`,
    features.notifications ? '' : ' <b>once Readable notifications is on (Settings → Features)</b>',
    '. Everything also shows in Activity, with or without notifications.',
  ];
  el.innerHTML = section(
    'Connections',
    `${note(about.join(''))}
    <div class="tiles">
      ${hasMqtt ? mqttTile(features) : ''}
      ${notifications.map((c, i) => connectionTile(c, i, notifierTypes)).join('')}
      <div class="tile add" id="add" tabindex="0" role="button" aria-label="Add a connection">${icon('plus')}</div>
    </div>`,
  );
  onClick(el, '.tile[data-index]', (tile) => editConnection(settings, Number(tile.dataset.index)));
  onClick(el, '#add', () => chooseType(settings));
}

const mqttTile = ({ notifications, haSensors }) => `
  <div class="tile" style="cursor:default">
    <div class="name">MQTT · Home Assistant</div>
    ${label('arr/notify', notifications ? 'success' : 'ghost')} ${label('sensors', haSensors ? 'success' : 'ghost')}
    <div class="small muted" style="margin-top:6px">Settings → Connections</div>
  </div>`;

const connectionTile = ({ name, type, enabled }, index, types) => `
  <div class="tile" data-index="${index}" tabindex="0" role="button">
    <div class="name">${esc(name)}</div>
    ${enabled ? label('Enabled', 'success') : label('Disabled')} ${label(esc(types[type]?.label ?? type), 'info')}
  </div>`;

/** A box over the page; returns { el, close() }. */
function modal(title, body, footer = '') {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `
    <div class="modal" role="dialog" aria-label="${esc(title)}">
      <header><span>${esc(title)}</span><button aria-label="Close">×</button></header>
      <div class="body">${body}</div>
      ${footer && `<footer>${footer}</footer>`}
    </div>`;
  const close = () => overlay.remove();
  overlay.querySelector('header button').onclick = close;
  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };
  document.body.append(overlay);
  return { el: overlay, close };
}

function chooseType(settings) {
  const tiles = Object.entries(settings.notifierTypes).map(
    ([type, { label: name }]) => `
      <div class="tile" data-type="${type}" tabindex="0" role="button" style="width:200px;min-height:60px">
        <div class="name">${esc(name)}</div>
      </div>`,
  );
  const box = modal(
    'Add Connection',
    `<div class="tiles">${tiles.join('')}</div>
    ${note('Apprise’s API server reaches e-mail and many more services through one connection.')}`,
  );
  onClick(box.el, '.tile[data-type]', ({ dataset: { type } }) => {
    box.close();
    editConnection(settings, settings.notifications.length, type);
  });
}

/** The connection at `index` in the list, or a new one of `type` at its end. */
function editConnection({ notifications, notifierTypes }, index, type) {
  const isNew = index === notifications.length;
  const connection = isNew
    ? { type, name: notifierTypes[type].label, enabled: true, fields: {} }
    : notifications[index];
  const { label: typeName, fields } = notifierTypes[connection.type];
  const box = modal(
    `${isNew ? 'Add' : 'Edit'} Connection - ${typeName}`,
    connectionFields(connection, fields),
    `<div class="left">${isNew ? '' : '<button class="btn danger" id="c-delete">Delete</button>'}</div>
    <button class="btn" id="c-test">Test</button>
    <button class="btn" id="c-cancel">Cancel</button>
    <button class="btn primary" id="c-save">Save</button>`,
  );
  const control = (id) => box.el.querySelector(`#c-${id}`);
  const typed = () => ({
    id: connection.id,
    type: connection.type,
    name: control('name').value,
    enabled: control('on').checked,
    fields: Object.fromEntries(fields.map((f) => [f.name, control(`field-${f.name}`).value])),
  });
  async function saveAll(list) {
    await saveSettings({ notifications: list });
    box.close();
    show();
  }
  onClick(box.el, '#c-cancel', box.close);
  onClick(box.el, '#c-test', () =>
    attempt(async () => {
      const { message } = await post('/notifications/test', { connection: typed() });
      toast(message);
    }),
  );
  onClick(box.el, '#c-save', () =>
    attempt(async () => {
      await saveAll(notifications.toSpliced(index, 1, typed()));
      toast('Connection saved');
    }),
  );
  onClick(box.el, '#c-delete', () => {
    if (confirm(`Delete ${connection.name}?`)) attempt(() => saveAll(notifications.toSpliced(index, 1)));
  });
}

const connectionFields = ({ name, enabled, fields: values }, fields) =>
  field('Name', input('c-name', { value: name }), { id: 'c-name' }) +
  field(
    'Enable',
    `<label class="check"><input type="checkbox" id="c-on" ${enabled ? 'checked' : ''}> Send messages here</label>`,
  ) +
  fields
    .map(({ name: key, label: title, secret: isSecret, required: isRequired, placeholder }) =>
      field(
        esc(title),
        input(`c-field-${key}`, {
          value: values[key] ?? '',
          placeholder: placeholder ?? (isRequired ? '' : 'optional'),
          isSecret,
          autocomplete: 'off',
        }),
        { id: `c-field-${key}`, help: isSecret ? 'Kept in Courierr’s settings, never shown again.' : '' },
      ),
    )
    .join('');
