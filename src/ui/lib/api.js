// Courierr's own API (/api/v1/...), and the short messages that say how a request went.

/** Sent on `window` when Courierr says nobody is signed in (any more): app.js shows the sign-in, or says so. */
export const SIGNED_OUT = 'courierr:signed-out';

const NO_SIGN_IN = 'Authentication required';

/** The JSON it answers; throws with what Courierr says went wrong. */
export async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(`/api/v1${path}`, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new Error("Courierr doesn't answer");
  });
  if (response.status === 401 && path !== '/login' && !path.startsWith('/setup')) {
    dispatchEvent(new Event(SIGNED_OUT));
    throw new Error(NO_SIGN_IN);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `${response.status}`);
  return data;
}

export const post = (path, body = {}) => api(path, { method: 'POST', body });
export const saveSettings = (body) => api('/settings', { method: 'PUT', body });

/** Whether an error only says that nobody is signed in: that's been said by now. */
export const isSignedOut = (error) => error.message === NO_SIGN_IN;

/** A short message in the corner, for a few seconds, or (`stays`) until what it returns is removed. */
export function toast(text, kind = '', { stays = false } = {}) {
  let box = document.querySelector('.toasts');
  if (!box) {
    box = document.createElement('div');
    box.className = 'toasts';
    box.role = 'status';
  }
  // In the box that's open, if any: what's under it can't be read
  const place = document.querySelector('dialog[open]') ?? document.body;
  if (box.parentElement !== place) place.append(box);
  const message = document.createElement('div');
  message.className = `toast ${kind}`;
  message.textContent = text;
  box.append(message);
  if (!stays) setTimeout(() => message.remove(), 5000);
  return message;
}

/** Runs `action`; what goes wrong is said in a toast (signed out: app.js says it). Resolves to whether it worked. */
export async function attempt(action) {
  try {
    await action();
    return true;
  } catch (error) {
    if (!isSignedOut(error)) toast(error.message, 'error');
    return false;
  }
}
