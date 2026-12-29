// The sign-in: a Jellyfin administrator's name and password.
import { post } from '../lib/api.js';
import { showAlone } from '../lib/frame.js';
import { esc } from '../lib/html.js';

/** Sent on `window` once signed in; its `detail` is the user's name. */
export const SIGNED_IN = 'courierr:signed-in';

export function renderSignIn({ error = '', note = 'Sign in with a Jellyfin administrator account.' } = {}) {
  const screen = showAlone(
    'Sign in',
    `<div class="login">
      <div class="panel">
        <div class="top"><img src="/logo.svg" alt="Courierr logo"><span>Courierr</span></div>
        <form id="login">
          <input type="text" name="username" placeholder="Username" autocomplete="username" required autofocus
            aria-label="Username">
          <input type="password" name="password" placeholder="Password" autocomplete="current-password"
            aria-label="Password">
          <button class="btn primary" type="submit">Sign in</button>
          <div class="err" id="err">${esc(error)}</div>
          <div class="why">${esc(note)}</div>
        </form>
      </div>
    </div>`,
  );
  screen.querySelector('#login').onsubmit = async (e) => {
    e.preventDefault();
    const form = new FormData(e.target);
    try {
      const { user } = await post('/login', { username: form.get('username'), password: form.get('password') });
      dispatchEvent(new CustomEvent(SIGNED_IN, { detail: user }));
    } catch (err) {
      screen.querySelector('#err').textContent = err.message;
    }
  };
}
