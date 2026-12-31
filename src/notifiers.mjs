// Notification connections besides MQTT, like the *arr apps' Settings → Connect: each readable message (title and
// text) goes to every enabled one. Plain HTTP, no packages. Apprise's API server reaches everything else (e-mail,
// Slack, Pushover, Matrix, ...) through one connection.
import { trimSlash } from './files.mjs';

const field = (name, label, more = {}) => ({ name, label, ...more });

/** Telegram takes 4096 characters, title and message together. */
const TELEGRAM_MOST = { title: 256, message: 3800 };

/** A text's first `most` characters, never half of one. */
const cut = (text, most) => (text.length > most ? `${text.slice(0, most - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : text);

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
            title: cut(n.title, 256),
            description: cut(n.message, 4000),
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
        text: `<b>${html(cut(n.title, TELEGRAM_MOST.title))}</b>\n${html(cut(n.message, TELEGRAM_MOST.message))}`,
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

/** What a request fails at before anything is sent: finding the server, or connecting to it. */
const BEFORE_SENDING = ['getaddrinfo', 'connect'];
/** Whether the server never got it, so it's safe to send again (a server with several addresses: at none of them). */
const neverSent = (cause) =>
  (cause?.errors ?? [cause]).every((e) => BEFORE_SENDING.includes(e?.syscall) || e?.code === 'UND_ERR_CONNECT_TIMEOUT');
/** Not now: too many at once, or what's behind a proxy is starting. */
const NOT_NOW = [429, 502, 503, 504];

/** What went wrong; isTemporary: worth sending again, in retryIn ms when the server says it. */
const failed = (message, more = {}) => Object.assign(new Error(message), more);

/** How long a server asks to wait (ms): its Retry-After (seconds, or a date), Telegram's in its answer; else undefined. */
async function askedToWait(r) {
  const { parameters } = (await r.json().catch(() => null)) ?? {};
  const said = r.headers.get('retry-after') ?? parameters?.retry_after;
  const seconds = Number(said) || (Date.parse(said) - Date.now()) / 1000;
  return seconds > 0 ? Math.min(seconds, 3600) * 1000 : undefined;
}

async function post(url, body, headers = {}) {
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      // Followed, a POST turns into a GET: it would look sent
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    const why = error.cause?.code ?? error.name;
    throw failed(`no answer (${why})`, { isTemporary: neverSent(error.cause) });
  }
  if (r.ok) return;
  const to = r.status < 400 && URL.parse(r.headers.get('location') ?? '', url);
  // (only its host: the rest can hold the connection's secret)
  if (to) throw failed(`answered ${r.status}: it's at ${to.origin} now, set that address`);
  if (!NOT_NOW.includes(r.status)) throw failed(`answered ${r.status}`);
  throw failed(`answered ${r.status}`, { isTemporary: true, retryIn: await askedToWait(r) });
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

/** Sends one message through one connection; throws failed()'s, with its name (never the connection's secrets). */
export async function sendTo(connection, call) {
  const kind = NOTIFIERS[connection.type];
  if (!kind) throw new Error(`unknown type ${connection.type}`);
  try {
    await kind.send(connection.fields, plain(call));
  } catch (error) {
    throw failed(`${connection.name}: ${error.message}`, { isTemporary: error.isTemporary, retryIn: error.retryIn });
  }
}
