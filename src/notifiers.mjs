// Notification connections besides MQTT, like the *arr apps' Settings → Connect: each readable message (title and
// text) goes to every enabled one. Plain HTTP, no packages. Apprise's API server reaches everything else (e-mail,
// Slack, Pushover, Matrix, ...) through one connection.
import { trimSlash } from './files.mjs';

const field = (name, label, more = {}) => ({ name, label, ...more });

/** Each type: its label, its fields (secret ones are never shown back), and how a message is sent. */
export const NOTIFIERS = {
  ntfy: {
    label: 'ntfy',
    fields: [
      field('server', 'Server', { url: true, placeholder: 'https://ntfy.sh' }),
      field('topic', 'Topic', { required: true }),
      field('token', 'Access token', { secret: true }),
    ],
    // Where its secrets go: change it, and the saved ones are dropped (never sent to a new address)
    target: ['server'],
    send: (f, n) =>
      post(
        trimSlash(f.server || 'https://ntfy.sh'),
        { topic: f.topic, title: n.title, message: n.message, ...(n.url ? { click: n.url } : {}) },
        f.token ? { Authorization: `Bearer ${f.token}` } : {},
      ),
  },
  discord: {
    label: 'Discord',
    fields: [field('url', 'Webhook URL', { required: true, secret: true, url: true })],
    send: (f, n) =>
      post(f.url, {
        username: 'Courierr',
        embeds: [
          {
            title: n.title.slice(0, 256),
            description: n.message.slice(0, 4000),
            ...(n.color ? { color: parseInt(n.color.replace('#', ''), 16) || undefined } : {}),
            ...(n.image ? { thumbnail: { url: n.image } } : {}),
            ...(n.url ? { url: n.url } : {}),
          },
        ],
      }),
  },
  telegram: {
    label: 'Telegram',
    fields: [
      field('token', 'Bot token', { required: true, secret: true }),
      field('chat', 'Chat ID', { required: true }),
    ],
    send: (f, n) =>
      post(`https://api.telegram.org/bot${f.token}/sendMessage`, {
        chat_id: f.chat,
        text: `<b>${html(n.title)}</b>\n${html(n.message)}`,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
  },
  gotify: {
    label: 'Gotify',
    fields: [
      field('server', 'Server', { required: true, url: true, placeholder: 'http://gotify:80' }),
      field('token', 'App token', { required: true, secret: true }),
    ],
    target: ['server'],
    send: (f, n) =>
      post(
        `${trimSlash(f.server)}/message`,
        { title: n.title, message: n.message, priority: 5 },
        { 'X-Gotify-Key': f.token },
      ),
  },
  apprise: {
    label: 'Apprise',
    fields: [
      field('url', 'Apprise API URL', {
        required: true,
        url: true,
        placeholder: 'http://apprise:8000/notify/courierr',
      }),
      field('urls', 'Apprise URLs (if the API has no saved config)', { secret: true }),
    ],
    target: ['url'],
    send: (f, n) => post(f.url, { title: n.title, body: n.message, ...(f.urls ? { urls: f.urls } : {}) }),
  },
  webhook: {
    label: 'Webhook',
    fields: [field('url', 'URL', { required: true, secret: true, url: true })],
    // The message as MQTT has it: { title, message, data }
    send: (f, n) => post(f.url, n.call),
  },
};

const html = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

async function post(url, body, headers = {}) {
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new Error(`no answer (${error.cause?.code ?? error.name})`);
  }
  if (!r.ok) throw new Error(`answered ${r.status}`);
}

/** A notify call ({ title, message, data }) → what the senders use. */
export const plain = (call) => ({
  title: call.title ?? '',
  message: call.message ?? '',
  color: call.data?.color,
  image: /^https?:/.test(call.data?.image ?? '') ? call.data.image : undefined,
  url: call.data?.actions?.find((a) => /^https?:/.test(a.uri ?? ''))?.uri,
  call,
});

/** Sends one message through one connection; throws with what went wrong (never the connection's secrets). */
export async function sendTo(connection, call) {
  const kind = NOTIFIERS[connection.type];
  if (!kind) throw new Error(`unknown type ${connection.type}`);
  try {
    await kind.send(connection.fields, plain(call));
  } catch (error) {
    throw new Error(`${connection.name}: ${error.message}`);
  }
}
