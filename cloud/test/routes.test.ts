// Which built file answers which page address.
import { describe, expect, it } from 'vitest';
import { MOVED, canonicalUrl, movedTo, pagePath } from '../src/routes';

const at = (path: string, query = '') => pagePath(path, new URLSearchParams(query), '/', '/home');

describe('page addresses', () => {
  it('serves the admin pages under /admin, which Cloudflare Access guards, with their files beside them', () => {
    expect(at('/admin')).toBe('/admin');
    expect(at('/admin/models')).toBe('/admin-models');
    expect(at('/admin/models/')).toBe('/admin-models');
    expect(at('/admin/assets/admin-models-1a2b.js')).toBe('/assets/admin-models-1a2b.js');
    expect(at('/admin/favicon.svg')).toBe('/favicon.svg');
  });
  it('keeps the other pages where they were', () => {
    expect(at('/')).toBe('/home');
    expect(at('/', 'replay=x')).toBe('/');
    expect(at('/m/abcdefgh12345678', 'frame=small')).toBe('/');
    expect(at('/m/abcdefgh12345678', 'shots=x&play=1')).toBe('/');
    expect(at('/m/assets/x.js')).toBe('/assets/x.js');
    expect(at('/index.html')).toBe('/');
    expect(at('/matches')).toBe('/matches');
  });
  it('serves the team ladder at /ladder, and a team\'s page at /t/<handle>', () => {
    expect(at('/ladder')).toBe('/ladder');
    expect(at('/t/Night%20Shift')).toBe('/ladder');
    expect(at('/t/aces/')).toBe('/ladder');
    expect(at('/t/aces/more')).toBe('/t/aces/more');
    expect(at('/kit')).toBe('/kit');
  });
  it('serves a match\'s page at /m/<id>, and the viewer there when the address asks for it', () => {
    expect(at('/m/abcdefgh12345678')).toBe('/match');
    expect(at('/m/abcdefgh12345678/')).toBe('/match');
    expect(at('/m/abcdefgh12345678', 't=1200')).toBe('/match');
    expect(at('/m/abcdefgh12345678', 't=1200&cut=0')).toBe('/');
    expect(pagePath('/m/abcdefgh12345678', new URLSearchParams(), '/index.html', '/home.html', '/match.html')).toBe('/match.html');
  });
  it('sends the old endpoint editor and setup page to their admin addresses', () => {
    expect(MOVED['/admin-endpoints']).toBe('/admin/models');
    expect(MOVED['/new']).toBe('/admin/new');
  });
  it('serves code, model and series pages at their paths', () => {
    const c = 'f'.repeat(40);
    expect(at(`/m/abcdefgh12345678/code/0/${c}`)).toBe('/code');
    expect(at(`/m/abcdefgh12345678/code/0/${c}/src/a.ts`)).toBe('/code');
    expect(at(`/m/abcdefgh12345678/commit/1/${c}`)).toBe('/code');
    expect(at('/models/openai/gpt-6-luna')).toBe('/models');
    expect(at('/models')).toBe('/models');
    expect(at('/series/xyz')).toBe('/series');
    expect(at('/tournaments')).toBe('/tournaments');
    expect(at('/tournaments/open-weights-cup/2026-12')).toBe('/tournament');
    expect(at('/tournaments/open-weights-cup/2026-12-2/')).toBe('/tournament');
    expect(at('/tournaments/Bad/2026-12')).toBe('/tournaments/Bad/2026-12');
  });
  it('moves old query addresses to their paths, keeping the rest of the query', () => {
    const q = (path: string, query = '') => movedTo(path, new URLSearchParams(query));
    expect(q('/new', 'x=1')).toBe('/admin/new?x=1');
    expect(q('/match', 'id=abcdefgh12345678')).toBe('/m/abcdefgh12345678');
    expect(q('/match.html', 'id=abcdefgh12345678&t=9')).toBe('/m/abcdefgh12345678?t=9');
    expect(q('/match', 'id=nope')).toBeNull();
    expect(q('/models', 'name=custom-x%2Fa%2Fb')).toBe('/models/custom-x/a/b');
    expect(q('/models')).toBeNull();
    expect(q('/matches', 'tests')).toBeNull();
    expect(q('/m/abcdefgh12345678', 't=5')).toBeNull();
  });
});

describe('the canonical address', () => {
  const at = (href: string, canonical: string | undefined = 'https://orewars.ai') => canonicalUrl(new URL(href), canonical);
  it('sends the workers.dev address and www to the apex, path and query kept', () => {
    expect(at('https://ore-war.arachnid-857.workers.dev/m/abcdefgh12345678?t=5')).toBe('https://orewars.ai/m/abcdefgh12345678?t=5');
    expect(at('https://www.orewars.ai/')).toBe('https://orewars.ai/');
    expect(at('https://www.orewars.ai/api/matches?limit=3')).toBe('https://orewars.ai/api/matches?limit=3');
  });
  it('leaves the apex, internal hosts, localhost and an unset canonical origin alone', () => {
    expect(at('https://orewars.ai/admin')).toBeNull();
    expect(at('http://site.internal/api/matches/x/replay')).toBeNull();
    expect(at('http://localhost:8787/')).toBeNull();
    expect(at('https://ore-war.arachnid-857.workers.dev/', '')).toBeNull();
  });
});
