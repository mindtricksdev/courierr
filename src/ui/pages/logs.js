// System → Logs: the log's last lines, with a filter.
import { api } from '../lib/api.js';
import { REFRESH, toolbar, updateHtml } from '../lib/frame.js';
import { cell, empty, esc, iconCell, row, statusIcon, table } from '../lib/html.js';

const COLUMNS = '<th style="width:30px"></th><th class="hide-phone">Time</th><th>Message</th>';
const TYPING_PAUSE = 300;

let filter = '';

/** The filter is drawn once (what's being typed stays), the lines at each refresh. */
export async function logsPage(el) {
  if (!el.querySelector('#log-filter')) {
    toolbar(el, REFRESH);
    drawFilter(el);
  }
  await drawLines(el);
}

function drawFilter(el) {
  el.innerHTML = `
    <div class="section">
      <p class="small muted">The last 1000 lines, newest first. The full log is in /config/logs/courierr.txt.</p>
      <div class="filter">
        <input type="text" id="log-filter" placeholder="Filter (e.g. tracks, downloads, failed)" value="${esc(filter)}"
          aria-label="Filter the log">
      </div>
      <div id="log-lines">${empty('Loading…')}</div>
    </div>`;
  let pause = null;
  el.querySelector('#log-filter').oninput = (e) => {
    clearTimeout(pause);
    pause = setTimeout(() => {
      filter = e.target.value;
      // (a refresh says it too, if this one can't)
      drawLines(el).catch(() => {});
    }, TYPING_PAUSE);
  };
}

async function drawLines(el) {
  const asked = filter;
  const lines = await api(`/logs?filter=${encodeURIComponent(asked)}`);
  // An answer that took longer than the next letter
  if (asked !== filter) return;
  const html = lines.length ? table(lines.map(lineRow), COLUMNS) : empty('No log lines match.');
  updateHtml(el.querySelector('#log-lines'), html);
}

const lineRow = ({ at, level, text }) =>
  row(
    iconCell(level === 'warn' ? statusIcon('warning', 'warning') : statusIcon('info', 'notice'), 30),
    cell(new Date(at).toLocaleTimeString(), 'nowrap small muted hide-phone'),
    `<td style="font-family:var(--mono);font-size:13px;word-break:break-word">${esc(text)}</td>`,
  );
