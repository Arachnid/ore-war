// What every admin page does when the server refuses it. The admin pages and their API sit behind Cloudflare Access
// (Zero Trust), which signs the admin in before either is reached: the pages hold no secret of their own. A refusal
// puts the page's `#desk` away and shows the reason in `#gate`; signing in again is a reload, which Access meets.
import { ApiError } from './api';
import { $ } from './dom';

export function shut(status: number, message: string): void {
  $('desk').hidden = true;
  $('gate').hidden = false;
  $('gate-text').textContent = status === 401 ? 'Your sign-in has run out, or this page was opened without one. Sign in again to go on.' : `${message.charAt(0).toUpperCase()}${message.slice(1)}.`;
  $('gate-retry').hidden = status !== 401;
}

/** A failure of any admin call: a refusal shuts the desk and gives null; anything else is returned to show. */
export function refused(e: unknown): string | null {
  if (e instanceof ApiError && (e.status === 401 || e.status === 403)) { shut(e.status, e.message); return null; }
  return e instanceof Error ? e.message : 'Something went wrong.';
}

/** Shows the desk, once the server has let the admin in. */
export function open(): void { $('gate').hidden = true; $('desk').hidden = false; }

$('gate-retry').addEventListener('click', () => { location.reload(); });
