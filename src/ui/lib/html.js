// The pieces every page is made of, as HTML. They take HTML: text from the API goes through esc() first.
import { icon } from './icons.js';

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Text, safe inside HTML and its attributes. */
export const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);

/** A page's box, with its title. */
export const section = (title, html) => `<div class="section"><div class="legend">${title}</div>${html}</div>`;

/** kind: success, warning, danger, info, accent or ghost. */
export const label = (html, kind = 'ghost') => `<span class="label ${kind}">${html}</span>`;

/** kind (its color): ok, warning, error, notice or none. */
export const statusIcon = (name, kind = '', title = '') =>
  `<span class="status-icon ${kind}"${title && ` title="${esc(title)}"`}>${icon(name)}</span>`;

export const note = (html) => `<p class="small muted">${html}</p>`;
export const empty = (text) => `<div class="empty">${text}</div>`;

/** A big number with what it counts. */
export const stat = (number, what, { isWarning = false } = {}) =>
  `<div class="stat"${isWarning ? ' style="border-left-color:var(--warning)"' : ''}>
    <div class="n">${number}</div><div class="t">${what}</div>
  </div>`;

/** `rows`: <tr>s (row()); `head`: the columns' <th>s, when they have titles. */
export const table = (rows, head = '') =>
  `<table>${head && `<thead><tr>${head}</tr></thead>`}<tbody>${rows.join('')}</tbody></table>`;
export const row = (...cells) => `<tr>${cells.join('')}</tr>`;
export const cell = (html, kind = '') => `<td${kind && ` class="${kind}"`}>${html}</td>`;
export const iconCell = (html, width = 36) => `<td style="width:${width}px">${html}</td>`;

/** One line of a form: its label, its control, and what it's for. */
export const field = (title, control, { id = '', help = '' } = {}) =>
  `<div class="form-group">
    <label${id && ` for="${id}"`}>${title}</label>
    <div>${control}${help && `<div class="help">${help}</div>`}</div>
  </div>`;

/** `value` and `placeholder` are text: made safe here. `autocomplete`: the browser's own wish when not given. */
export const input = (id, { value, placeholder = '', isSecret = false, isLocked = false, autocomplete } = {}) =>
  `<input type="${isSecret ? 'password' : 'text'}" id="${id}"
    ${value === undefined ? '' : `value="${esc(value)}"`}
    placeholder="${esc(placeholder)}"
    ${autocomplete ? `autocomplete="${autocomplete}"` : ''}
    ${isLocked ? 'disabled' : ''}>`;

/** `options`: { value: text }. */
export const select = (id, options, { value, isLocked = false } = {}) =>
  `<select id="${id}" ${isLocked ? 'disabled' : ''}>${Object.entries(options)
    .map(([k, text]) => `<option value="${k}" ${k === value ? 'selected' : ''}>${esc(text)}</option>`)
    .join('')}</select>`;

/** What's typed and chosen in `root`, to compare with what it said before. */
export const typedIn = (root) =>
  JSON.stringify([...root.querySelectorAll('input, select')].map((i) => (i.type === 'checkbox' ? i.checked : i.value)));

/** What `selector` finds in `root` calls `handler(element)` when clicked. */
export function onClick(root, selector, handler) {
  for (const el of root.querySelectorAll(selector)) el.onclick = () => handler(el);
}
