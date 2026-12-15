// The admin's own buttons on the public pages: "New match" at the top right of every page, and on a finished match's
// page a commentary written (or written again) and its video made again. Shown only to the admin: the page asks the
// admin API who is there (ADMIN_ME_PATH), which Cloudflare Access lets through only for the signed-in admin. Anyone
// else gets Access's redirect to its sign-in, which the page does not follow, so they see nothing more. The buttons
// are a convenience: every call they make is checked by Access and the Worker again.
import { ADMIN_ME_PATH, type MatchInfo } from '../../../src/server/api';
import { ROUTES, commentateMatch, remakeVideo, type Fetch } from './api';
import { commentaryState } from './fixtures';
import { h } from './dom';

/** Every commentary is written by Opus (Nick, 2026-12-15). */
export const COMMENTATOR_MODEL = 'anthropic/claude-opus-5.5';

let asked: Promise<boolean> | null = null;

/** Whether the visitor is the admin, signed in through Cloudflare Access: asked once per page. */
export function isAdmin(doFetch: Fetch = (input, init) => fetch(input, init)): Promise<boolean> {
  asked ??= doFetch(ADMIN_ME_PATH, { headers: { accept: 'application/json' }, redirect: 'manual', credentials: 'same-origin' })
    .then(async (res) => res.ok && ((await res.json()) as { admin?: unknown }).admin === true)
    .catch(() => false);
  return asked;
}

/** Puts "New match" at the top right of the page's header, for the admin. */
export async function adminNav(): Promise<void> {
  if (!(await isAdmin())) return;
  const nav = document.querySelector('#top nav');
  if (!nav || nav.querySelector(`a[href="${ROUTES.newMatch}"]`)) return;
  nav.append(h('a', { class: 'button primary', href: ROUTES.newMatch }, 'New match'));
}

/** What the commentary button says for a match: write one, or write it again. */
export const commentaryAction = (m: Pick<MatchInfo, 'commentary'>): string => (m.commentary ? 'Rewrite the commentary' : 'Write a commentary');

/** The admin's box on a finished match's page: write or rewrite its commentary (by Opus), and remake its video. */
export function adminBox(m: MatchInfo): HTMLElement {
  const id = String(m.id), c = m.commentary;
  const status = h('p', { class: 'note', role: 'status' }, c ? `${commentaryState(c)}.` : 'No commentary yet.');
  const write = h('button', { type: 'button', class: 'small', id: 'admin-commentate' }, commentaryAction(m));
  write.disabled = c?.state === 'running';
  write.addEventListener('click', () => {
    write.disabled = true; status.textContent = 'Starting…';
    commentateMatch(id, COMMENTATOR_MODEL).then(
      () => { status.textContent = 'Started with Opus. Ready in about ten minutes: reload the page then.'; },
      (e: unknown) => { write.disabled = false; status.textContent = `Not started. ${e instanceof Error ? e.message : ''}`; });
  });
  // A cut's video, made again on the render queue: after a failed render, or a change to how videos look.
  const video = h('button', { type: 'button', class: 'small', id: 'admin-video' }, 'Remake the video');
  video.hidden = c?.state !== 'done' || c.video === 'rendering';
  video.addEventListener('click', () => {
    video.disabled = true; status.textContent = 'Queuing the video…';
    remakeVideo(id).then(
      () => { status.textContent = 'Video queued. It starts when a renderer is free.'; },
      (e: unknown) => { video.disabled = false; status.textContent = `Not queued. ${e instanceof Error ? e.message : ''}`; });
  });
  return h('div', { id: 'admin-box', class: 'admin-box' }, h('h2', { class: 'plain kicker' }, 'Admin'), h('div', { class: 'row' }, write, video), status);
}
