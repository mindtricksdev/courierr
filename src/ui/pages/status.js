// System → Status: what's wrong, which apps answer, and what this Courierr is.
import { api } from '../lib/api.js';
import { ago } from '../lib/format.js';
import { keepStatus, REFRESH, toolbar } from '../lib/frame.js';
import { cell, esc, iconCell, label, row, section, statusIcon, table } from '../lib/html.js';

const SOURCE = 'github.com/mindtricksdev/courierr';
const LEVEL_ICONS = { notice: 'info', error: 'error' };

export async function statusPage(el) {
  toolbar(el, REFRESH);
  const status = await api('/status');
  keepStatus(status);
  const connections = status.connections.filter((c) => c.configured);
  el.innerHTML = `
    ${section(
      'Health',
      status.health.length
        ? table(status.health.map(healthRow))
        : `<p>${statusIcon('ok', 'ok')} No issues with your configuration.</p>`,
    )}
    ${section('Connections', table(connections.map(connectionRow)))}
    ${section('About', `<dl class="info-grid">${about(status)}</dl>`)}`;
}

const healthRow = ({ level, message, source }) =>
  row(
    iconCell(statusIcon(LEVEL_ICONS[level] ?? 'warning', level), 30),
    cell(esc(message)),
    cell(esc(source), 'small muted hide-phone'),
  );

function connectionRow({ name, version, ok: isOk, detail }) {
  const kind = isOk ? 'ok' : 'error';
  return row(
    iconCell(statusIcon(kind, kind), 30),
    cell(`<b>${esc(name)}</b>`),
    cell(esc(version), 'small'),
    cell(isOk ? 'Connected' : esc(detail), 'small muted'),
  );
}

function about({ version, updateAvailable, latest, features, status: file }) {
  const on = Object.entries(file?.features ?? features).filter(([, isOn]) => isOn);
  const facts = {
    Version: esc(version) + newest(updateAvailable, latest),
    'Features on': on.map(([name]) => label(esc(name), 'accent')).join('') || 'none',
    'Jellyfin socket': esc(file?.jellyfinSocket),
    'Library read': since(file?.libraryOk),
    'Seerr polled': since(file?.seerrOk),
    Source: `<a href="https://${SOURCE}" target="_blank" rel="noopener">${SOURCE}</a>`,
  };
  return Object.entries(facts)
    .map(([title, html]) => `<dt>${title}</dt><dd>${html}</dd>`)
    .join('');
}

function newest(isThereNewer, latest) {
  if (isThereNewer) return ` ${label(`update available: ${esc(latest)}`, 'warning')}`;
  return latest ? ` ${label('up to date', 'success')}` : '';
}

/** When it last worked (ms), or nothing when it never has. */
const since = (ms) => (ms ? ago(new Date(ms).toISOString()) : '');
