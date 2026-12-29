// System → Logs: the log's last lines, with a filter.
import { api } from '../lib/api.js';
import { REFRESH, toolbar } from '../lib/frame.js';
import { cell, empty, esc, iconCell, row, statusIcon, table } from '../lib/html.js';

const COLUMNS = '<th style="width:30px"></th><th class="hide-phone">Time</th><th>Message</th>';
const TYPING_PAUSE = 300;

let filter = '';

export async function logsPage(el) {
  toolbar(REFRESH);
  const lines = await api(`/logs?filter=${encodeURIComponent(filter)}`);
  const isTyping = document.activeElement?.id === 'log-filter';
  el.innerHTML = `
    <div class="section">
      <p class="small muted">The last 1000 lines, newest first. The full log is in /config/logs/courierr.txt.</p>
      <div class="filter">
        <input type="text" id="log-filter" placeholder="Filter (e.g. tracks, downloads, failed)" value="${esc(filter)}"
          aria-label="Filter the log">
      </div>
      ${lines.length ? table(lines.map(lineRow), COLUMNS) : empty('No log lines match.')}
    </div>`;
  const input = el.querySelector('#log-filter');
  if (isTyping) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  let pause = null;
  input.oninput = () => {
    clearTimeout(pause);
    pause = setTimeout(() => {
      filter = input.value;
      logsPage(el);
    }, TYPING_PAUSE);
  };
}

const lineRow = ({ at, level, text }) =>
  row(
    iconCell(level === 'warn' ? statusIcon('warning', 'warning') : statusIcon('info', 'notice'), 30),
    cell(new Date(at).toLocaleTimeString(), 'nowrap small muted hide-phone'),
    `<td style="font-family:var(--mono);font-size:13px;word-break:break-word">${esc(text)}</td>`,
  );
