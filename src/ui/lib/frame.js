// The frame around every page: the header with the connections' dots, the menu, the toolbar, and which page is shown.
// A data page is read again every 5 seconds, and drawn again only when it says something else; a form only until it was
// drawn (it would lose what's being typed).
import { api, isSignedOut, post, SIGNED_OUT, toast } from './api.js';
import { esc, statusIcon } from './html.js';
import { icon } from './icons.js';

const REFRESH_EVERY = 5000;
const STATUS_EVERY = 15000;
/** The user, as Courierr calls a visitor let in for being on the local network (auth.mjs). */
export const LOCAL = 'local network';

const NAV = [
  { path: '/activity', label: 'Activity', icon: 'activity' },
  { path: '/library', label: 'Library', icon: 'library' },
  { path: '/downloads', label: 'Downloads', icon: 'downloads' },
  {
    path: '/settings',
    label: 'Settings',
    icon: 'settings',
    sub: [
      ['/settings/general', 'General'],
      ['/settings/connections', 'Connections'],
      ['/settings/features', 'Features'],
      ['/settings/notifications', 'Notifications'],
    ],
  },
  {
    path: '/system',
    label: 'System',
    icon: 'system',
    sub: [
      ['/system/status', 'Status'],
      ['/system/tasks', 'Tasks'],
      ['/system/logs', 'Logs'],
    ],
  },
];

const $app = document.getElementById('app');
const state = { user: null, status: null, isDirty: false, address: '', draw: null, notice: null };
const timers = { page: null, status: null };
let pages = {};

/**
 * `all`: { <path>: { title, render(element), isForm (drawn once), isLive (draws only what changed, itself) } }. The
 * element isn't on the screen yet when a data page is drawn in it.
 */
export function setPages(all) {
  pages = all;
}

/** The whole frame, for `user`, and its status kept up to date. */
export async function open(user) {
  state.user = user;
  clearInterval(timers.status);
  timers.status = setInterval(refreshStatus, STATUS_EVERY);
  // Not waited for: an app that doesn't answer takes a while to say so
  refreshStatus();
  await show();
}

/** Another screen instead of the frame (the sign-in, the first setup): nothing refreshes behind it. */
export function showAlone(title, html) {
  clearInterval(timers.page);
  clearInterval(timers.status);
  state.notice?.remove();
  state.isDirty = false;
  document.title = `${title} - Courierr`;
  $app.innerHTML = html;
  return $app;
}

// ---- which page

function currentPath() {
  const path = location.pathname.replace(/\/+$/, '');
  if (pages[path]) return path;
  return NAV.find((n) => n.sub && n.path === path)?.sub[0][0] ?? NAV[0].path;
}

/** Whether something typed on the page isn't saved. */
export const hasUnsaved = () => state.isDirty;

/** Whether what's typed may be left: asked when something isn't saved. */
export const mayLeave = () => !state.isDirty || confirm('You have unsaved changes. Leave without saving?');

function go(path) {
  if (!mayLeave()) return;
  history.pushState(null, '', path);
  show();
}

addEventListener('popstate', () => {
  if (mayLeave()) show();
  // The browser has moved already: back to the page that stays
  else history.pushState(null, '', state.address);
});
addEventListener('beforeunload', (e) => {
  if (state.isDirty) e.preventDefault();
});
document.addEventListener('click', (e) => {
  const link = e.target.closest('a[data-go]');
  if (!link || e.metaKey || e.ctrlKey) return;
  e.preventDefault();
  go(link.getAttribute('href'));
});

/** Draws the page the address names, from the start. */
export async function show() {
  clearInterval(timers.page);
  state.notice?.remove();
  document.body.classList.remove('nav-open');
  state.isDirty = false;
  state.address = location.href;
  const { title, render, isForm, isLive } = pages[currentPath()];
  document.title = `${title} - Courierr`;
  $app.innerHTML = frame();
  $app.querySelector('.menu').onclick = () => document.body.classList.toggle('nav-open');
  document.getElementById('signout').onclick = async () => {
    if (!mayLeave()) return;
    state.isDirty = false;
    await post('/logout').catch(() => {});
    dispatchEvent(new Event(SIGNED_OUT));
  };
  const page = document.getElementById('page');
  let isDrawn = false;
  let isFailing = false;
  const draw = async () => {
    const sheet = isForm || isLive ? page : document.createElement('div');
    screens.set(sheet, page);
    try {
      await render(sheet);
      isDrawn = true;
      isFailing = false;
      if (page.isConnected) state.notice?.remove();
    } catch (error) {
      if (isSignedOut(error)) return;
      isFailing = true;
      // A phone changing networks, a restart: what's there stays, and it's said for as long as it's old. Not a form's:
      // drawn again after it was saved, it would show what isn't true any more
      if (isDrawn && !isForm) {
        if (page.isConnected && !state.notice?.isConnected)
          state.notice = toast(`Not up to date: ${error.message}`, 'error', { stays: true });
        return;
      }
      sheet.innerHTML = `<div class="section">${statusIcon('error', 'error')} ${esc(error.message)}</div>`;
    }
    if (sheet !== page) update(page, sheet);
  };
  state.draw = draw;
  await draw();
  // Signed out meanwhile, or another page by now: nothing to refresh
  if (!page.isConnected) return;
  let isDrawing = false;
  timers.page = setInterval(async () => {
    if (isDrawing || (isForm && !isFailing)) return;
    isDrawing = true;
    await draw();
    isDrawing = false;
  }, REFRESH_EVERY);
}

/**
 * Draws the page in `el` again, in its place, after something done on it: where it's scrolled and the focus stay.
 * Another page on the screen by now: nothing.
 */
export async function redraw(el) {
  if (!isShown(el)) return;
  state.isDirty = false;
  const page = document.getElementById('page');
  const focused = focusedIn(page);
  await state.draw();
  if (document.activeElement === document.body) focusAgain(page, focused);
}

/**
 * Runs `action` with `button`, in the page drawing in `el`, off meanwhile. A button that's off loses the focus: it comes
 * back to it, as it's drawn by then.
 */
export async function withButtonOff(el, button, action) {
  const focused = button === document.activeElement ? identity(button) : null;
  button.disabled = true;
  await action();
  button.disabled = false;
  if (isShown(el) && document.activeElement === document.body) focusAgain(document.getElementById('page'), focused);
}

/** What a page draws in → where it goes on the screen. */
const screens = new WeakMap();
/** Whether the page drawing in `el` is still the one on the screen (it may have waited for an answer meanwhile). */
const isShown = (el) => !!(screens.get(el) ?? el).isConnected;

/** An element's HTML as it was last given to update(). */
const drawn = new WeakMap();

/** Puts the content of `fresh` in `el`, if it says something else; what was open stays open, and the focus where it was. */
function update(el, fresh) {
  const html = fresh.innerHTML;
  if (drawn.get(el) === html) return;
  drawn.set(el, html);
  const opened = new Set([...el.querySelectorAll('details[open][data-key]')].map((d) => d.dataset.key));
  for (const d of fresh.querySelectorAll('details[data-key]')) d.open = opened.has(d.dataset.key);
  const focused = focusedIn(el);
  el.replaceChildren(...fresh.childNodes);
  focusAgain(el, focused);
}

export function updateHtml(el, html) {
  const fresh = document.createElement('div');
  fresh.innerHTML = html;
  update(el, fresh);
}

/** What makes a control the same one after it's drawn again (the menu has two links to a group's first page). */
const identity = (el) =>
  JSON.stringify([
    ...[el.tagName, el.id, el.dataset, el.getAttribute('href')],
    ...[el.closest('details')?.dataset.key, !!el.closest('.sub')],
  ]);

/** The identity of the control with the focus in `el`, or null. */
const focusedIn = (el) => (el.contains(document.activeElement) ? identity(document.activeElement) : null);

/** Puts the focus on that control as it's drawn now, when it's still there; what's scrolled to stays. */
function focusAgain(el, focused) {
  const controls = focused ? [...el.querySelectorAll('a, button, input, select, summary')] : [];
  controls.find((x) => identity(x) === focused)?.focus({ preventScroll: true });
}

// ---- what's drawn

function frame() {
  return `
    <header class="header">
      <button class="menu" aria-label="Menu">${icon('menu')}</button>
      <a class="brand" href="/activity" data-go><img src="/logo.svg" alt="Courierr logo"><span>Courierr</span></a>
      <div class="spacer"></div>
      <div class="dots" id="dots">${connectionDots()}</div>
      <div class="user">
        <span class="hide-phone">${esc(state.user)}</span>
        ${signButton()}
      </div>
    </header>
    <nav class="sidebar nav" aria-label="Pages">${menu()}</nav>
    <main class="content">
      <div class="toolbar" id="toolbar"></div>
      <div class="page" id="page"><div class="empty">Loading…</div></div>
    </main>`;
}

/** Out, or in: a visitor let in for being on the local network hasn't signed in. */
function signButton() {
  const isIn = state.user !== LOCAL;
  const label = isIn ? 'Sign out' : 'Sign in';
  return `<button title="${label}" aria-label="${label}" id="signout">${icon(isIn ? 'signout' : 'signin')}</button>`;
}

function connectionDots() {
  const dot = ({ ok, name, version, detail }) => {
    const connected = version ? `connected (${version})` : 'connected';
    const title = `${name}: ${ok ? connected : (detail ?? '')}`;
    return `<span class="dot ${ok ? 'ok' : 'bad'}" title="${esc(title)}"><i></i>${esc(name)}</span>`;
  };
  return (state.status?.connections ?? [])
    .filter((c) => c.configured)
    .map(dot)
    .join('');
}

function menu() {
  const path = currentPath();
  const link = (to, html, isActive) => `<a href="${to}" data-go class="${isActive ? 'active' : ''}">${html}</a>`;
  return NAV.map((n) => {
    const isActive = path === n.path || path.startsWith(`${n.path}/`);
    const badge = n.path === '/system' ? healthBadge() : '';
    const main = link(n.sub?.[0][0] ?? n.path, `${icon(n.icon)}<span>${n.label}</span>${badge}`, isActive);
    if (!n.sub || !isActive) return main;
    return `${main}<div class="sub">${n.sub.map(([to, label]) => link(to, label, to === path)).join('')}</div>`;
  }).join('');
}

/** How many problems there are, red when one is an error. */
function healthBadge() {
  const health = state.status?.health ?? [];
  const errors = health.filter((h) => h.level === 'error').length;
  const warnings = health.filter((h) => h.level === 'warning').length;
  return errors + warnings ? `<span class="badge ${errors ? 'error' : ''}">${errors + warnings}</span>` : '';
}

/** The status as last read, or null: what a page shows at once, while it's read again. */
export const lastStatus = () => state.status;

/** A page that has just read the status gives it to the frame too. */
export function keepStatus(status) {
  state.status = status;
}

async function refreshStatus() {
  // Something typed isn't saved: signed out meanwhile, that's said when it's saved
  if (state.isDirty) return;
  try {
    state.status = await api('/status');
  } catch {
    // Said by the page itself
    return;
  }
  const dots = document.getElementById('dots');
  if (!dots) return;
  updateHtml(dots, connectionDots());
  const sidebar = document.querySelector('.sidebar');
  const scrolled = sidebar.scrollTop;
  updateHtml(sidebar, menu());
  sidebar.scrollTop = scrolled;
}

// ---- the toolbar

export const REFRESH = { id: 'refresh', icon: 'refresh', label: 'Refresh', run: () => mayLeave() && show() };
export const SEPARATOR = '|';

/** For the page drawing in `el`; `buttons`: { id, icon, label, title?, isDisabled?, run() }, or SEPARATOR. */
export function toolbar(el, ...buttons) {
  if (!isShown(el)) return;
  const bar = document.getElementById('toolbar');
  const html = buttons
    .map((b) =>
      b === SEPARATOR
        ? '<span class="sep"></span>'
        : `<button data-act="${b.id}" ${b.isDisabled ? 'disabled' : ''} title="${esc(b.title ?? b.label)}">
            ${icon(b.icon)}<span>${esc(b.label)}</span>
          </button>`,
    )
    .join('');
  updateHtml(bar, html);
  bar.onclick = (e) => {
    const { act } = e.target.closest('button[data-act]:not([disabled])')?.dataset ?? {};
    buttons.find((b) => act && b.id === act)?.run();
  };
}

/** Whether something typed in the form in `el` isn't saved: leaving the page then asks first. */
export function keepUnsaved(el, isDirty) {
  if (isShown(el)) state.isDirty = isDirty;
}

/** A form's toolbar: Save, once something changed. */
export function saveBar(el, isDirty, save) {
  keepUnsaved(el, isDirty);
  toolbar(el, {
    id: 'save',
    icon: 'save',
    label: isDirty ? 'Save Changes' : 'No Changes',
    isDisabled: !isDirty,
    run: save,
  });
}
