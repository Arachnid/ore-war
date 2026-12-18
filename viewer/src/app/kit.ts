// Play as a team (`/kit`): getting started with the `orewar` kit, for a person and the agent they bring (the centaur
// arena: docs/decisions-centaur.md). A page of words; the brief has a button to copy it.
import './fonts';
import './app.css';
import './admin-nav';
import { h } from './dom';

const brief = document.getElementById('brief');
if (brief && navigator.clipboard) {
  const copy = h('button', { type: 'button', class: 'small' }, 'Copy the brief');
  copy.addEventListener('click', () => { void navigator.clipboard.writeText(brief.textContent ?? '').then(() => { copy.textContent = 'Copied'; }); });
  brief.before(copy);
}
