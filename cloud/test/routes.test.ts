// Which built file answers which page address.
import { describe, expect, it } from 'vitest';
import { MOVED, pagePath } from '../src/routes';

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
});
