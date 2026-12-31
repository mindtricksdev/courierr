// System → Tasks: each job's last run, and a button to run it now.
import { api } from '../lib/api.js';
import { ago } from '../lib/format.js';
import { REFRESH, toolbar, withButtonOff } from '../lib/frame.js';
import { cell, esc, label, onClick, row, section, table } from '../lib/html.js';
import { icon } from '../lib/icons.js';
import { runTask } from './shared.js';

// (their widths given: a task's new result moves none of them)
const COLUMNS = `
  <th>Name</th>
  <th class="hide-phone" style="width:200px">Last run</th>
  <th style="width:40%">Result</th>
  <th style="width:60px"></th>`;

export async function tasksPage(el) {
  toolbar(el, REFRESH);
  const tasks = await api('/tasks');
  el.innerHTML = section('Tasks', table(tasks.map(taskRow), COLUMNS));
  onClick(el, 'button[data-run]', (button) => withButtonOff(el, button, () => runTask(el, button.dataset.run)));
}

const taskRow = ({ id, name, available: isAvailable, last }) =>
  row(
    cell(esc(name) + (isAvailable ? '' : ` ${label('feature off')}`)),
    cell(last ? ago(last.at) : 'not since Courierr started', 'small muted hide-phone'),
    cell(esc(last?.result), 'small'),
    cell(
      `<button class="btn icon-only" data-run="${id}" title="Run now" aria-label="Run ${esc(name)}"
        ${isAvailable ? '' : 'disabled'}>${icon('play')}</button>`,
      'num',
    ),
  );
