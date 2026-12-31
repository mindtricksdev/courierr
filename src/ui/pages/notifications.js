// Settings → Notifications: where the readable messages go besides MQTT, one tile per connection.
import { api, attempt, post, saveSettings, toast } from '../lib/api.js';
import { keepUnsaved, mayLeave, redraw, toolbar } from '../lib/frame.js';
import { esc, field, input, label, note, onClick, section, typedIn } from '../lib/html.js';
import { icon } from '../lib/icons.js';
import { sayLostSecret } from './connection-forms.js';

const DELETED = 'This connection was deleted somewhere else meanwhile.';

export async function notificationsPage(el) {
  toolbar(el);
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
      ${notifications.map((c) => connectionTile(c, notifierTypes)).join('')}
      <button class="tile add" id="add" aria-label="Add a connection">${icon('plus')}</button>
    </div>`,
  );
  let isOpening = false;
  onClick(el, '.tile[data-id]', async ({ dataset: { id } }) => {
    if (isOpening) return;
    isOpening = true;
    await attempt(async () => {
      // As it is now: it may have been changed in another tab, or on another device
      const connection = (await api('/settings')).notifications.find((c) => c.id === id);
      if (!el.isConnected) return;
      if (connection) editConnection(el, notifierTypes, connection);
      else {
        toast(DELETED, 'error');
        await redraw(el);
      }
    });
    isOpening = false;
  });
  onClick(el, '#add', () => chooseType(el, notifierTypes));
}

const mqttTile = ({ notifications, haSensors }) => `
  <div class="tile" style="cursor:default">
    <div class="name">MQTT · Home Assistant</div>
    <div>
      ${label('arr/notify', notifications ? 'success' : 'ghost')} ${label('sensors', haSensors ? 'success' : 'ghost')}
    </div>
    <div class="small muted" style="margin-top:6px">Settings → Connections</div>
  </div>`;

const connectionTile = ({ id, name, type, enabled }, types) => `
  <button class="tile" data-id="${esc(id)}">
    <span class="name">${esc(name)}</span>
    <span>
      ${enabled ? label('Enabled', 'success') : label('Disabled')} ${label(esc(types[type]?.label ?? type), 'info')}
    </span>
  </button>`;

/**
 * A box over the page in `el`, gone with it; returns { el, close() }. Something typed in it that isn't saved: asked
 * before it's closed, and before the page is left.
 */
function modal(el, title, body, footer = '') {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `
    <div class="box">
      <header><span>${esc(title)}</span><button aria-label="Close">×</button></header>
      <div class="body">${body}</div>
      ${footer && `<footer>${footer}</footer>`}
    </div>`;
  const close = () => dialog.close();
  const leave = () => mayLeave() && close();
  dialog.querySelector('header button').onclick = leave;
  // Pressed and let go outside the box: a text selected from inside it can end outside
  let isPressedOutside = false;
  dialog.onpointerdown = (e) => {
    isPressedOutside = e.target === dialog;
  };
  dialog.onclick = (e) => {
    if (isPressedOutside && e.target === dialog) leave();
  };
  // As a key: a browser lets a page refuse only the first of two cancel events
  dialog.onkeydown = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    leave();
  };
  // A phone's Back
  dialog.oncancel = (e) => {
    if (!e.cancelable) return;
    e.preventDefault();
    leave();
  };
  dialog.onclose = () => {
    keepUnsaved(el, false);
    dialog.remove();
  };
  el.append(dialog);
  dialog.showModal();
  const drawn = typedIn(dialog);
  dialog.oninput = () => keepUnsaved(el, typedIn(dialog) !== drawn);
  return { el: dialog, close };
}

function chooseType(el, types) {
  const tiles = Object.entries(types).map(
    ([type, { label: name }]) => `
      <button class="tile" data-type="${type}" style="width:200px;min-height:60px">
        <span class="name">${esc(name)}</span>
      </button>`,
  );
  const box = modal(
    el,
    'Add Connection',
    `<div class="tiles">${tiles.join('')}</div>
    ${note('Apprise’s API server reaches e-mail and many more services through one connection.')}`,
  );
  onClick(box.el, '.tile[data-type]', ({ dataset: { type } }) => {
    box.close();
    editConnection(el, types, { type, name: types[type].label, enabled: true, fields: {} });
  });
}

/** A connection as it's saved, or a new one (no id yet). */
function editConnection(el, types, connection) {
  const isNew = !connection.id;
  const { label: typeName, fields } = types[connection.type];
  const box = modal(
    el,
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
  const isThis = (c) => !isNew && c.id === connection.id;
  /** `now`, this connection as it is by now, with only what was changed here over it. */
  function withChanges(now) {
    const { fields: values, ...rest } = typed();
    const changed = (given, before) => Object.entries(given).filter(([key, value]) => value !== (before[key] ?? ''));
    return {
      ...now,
      ...Object.fromEntries(changed(rest, connection)),
      fields: { ...now.fields, ...Object.fromEntries(changed(values, connection.fields)) },
    };
  }
  /** `change(list)`: the connections as they are now (another tab may have changed them) → as they should be. */
  async function save(change) {
    const { notifications } = await api('/settings');
    const saved = await saveSettings({ notifications: change(notifications) });
    box.close();
    await redraw(el);
    return saved.notifications;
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
      const given = typed();
      const saved = await save((list) => {
        if (isNew) return [...list, given];
        if (!list.some(isThis)) throw new Error(DELETED);
        return list.map((c) => (isThis(c) ? withChanges(c) : c));
      });
      toast('Connection saved');
      const secrets = fields.filter((f) => f.secret);
      const after = saved.find(isThis)?.fields;
      if (!isNew) sayLostSecret(given.name, secrets, { before: connection.fields, given: given.fields, after });
    }),
  );
  onClick(box.el, '#c-delete', () => {
    if (confirm(`Delete ${connection.name}?`)) attempt(() => save((list) => list.filter((c) => !isThis(c))));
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
