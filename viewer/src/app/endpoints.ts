// The endpoint editor's rules, apart from the page: a slug from a name, and the form checked into the body the admin
// API takes (cloud/src/endpoints.ts checks the same again). A new endpoint is created whole; a changed one sends only
// what changed, and its key only when a new one is typed or the old one is to go.

/** One custom endpoint, as the admin API shows it: its key is never shown, only whether it has one. */
export interface Endpoint { slug: string; name: string; baseUrl: string; enabled: boolean; hasKey: boolean; created: number | null }
export interface CreateEndpointBody { slug: string; name: string; baseUrl: string; enabled: boolean; key?: string }
export interface UpdateEndpointBody { name?: string; baseUrl?: string; enabled?: boolean; key?: string | null }

export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export type EndpointField = 'name' | 'slug' | 'baseUrl' | 'key';
export interface EndpointForm { name: string; slug: string; baseUrl: string; key: string; enabled: boolean; removeKey: boolean }

/** A slug made from a name: lower case, runs of anything else as one dash, at most 40 characters. */
export function slugFrom(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');
}

/** How a match names a model on this endpoint. */
export const customModel = (slug: string, model = '<model>'): string => `custom-${slug}/${model}`;

/** The base address as the server wants it: https, no user, query or fragment, without a trailing slash or the
 *  `/chat/completions` that people often paste with it. A string is a reason it will not do. */
export function baseUrlOf(text: string): { url: string } | string {
  let u: URL;
  try { u = new URL(text.trim()); } catch { return 'Give a web address, such as https://api.example.com/v1.'; }
  if (u.protocol !== 'https:') return 'It must start with https://.';
  if (u.username || u.password) return 'Leave the user name and password out; give a key below.';
  if (u.search || u.hash) return 'Leave out anything after ? or #.';
  const url = u.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  return url.length > 300 ? 'At most 300 characters.' : { url };
}

/** The form as a body to send, or what is wrong with it. `editing` is the endpoint being changed, or null for a new one. */
export function buildEndpoint(form: EndpointForm, editing: Endpoint | null):
  { create: CreateEndpointBody } | { update: UpdateEndpointBody } | { errors: Partial<Record<EndpointField, string>> } {
  const errors: Partial<Record<EndpointField, string>> = {};
  const name = form.name.trim();
  if (!name) errors.name = 'Give it a name.';
  else if (name.length > 60) errors.name = 'At most 60 characters.';
  const slug = form.slug.trim();
  if (!editing && !SLUG.test(slug)) errors.slug = 'Up to 40 of a-z, 0-9 and -, not starting or ending with -.';
  const base = baseUrlOf(form.baseUrl);
  if (typeof base === 'string') errors.baseUrl = base;
  const key = form.key.trim();
  if (key && !/^[\x21-\x7e]{1,2000}$/.test(key)) errors.key = 'A key is printable text without spaces.';
  if (Object.keys(errors).length || typeof base === 'string') return { errors };
  if (!editing) return { create: { slug, name, baseUrl: base.url, enabled: form.enabled, ...(key ? { key } : {}) } };
  const update: UpdateEndpointBody = {};
  if (name !== editing.name) update.name = name;
  if (base.url !== editing.baseUrl) update.baseUrl = base.url;
  if (form.enabled !== editing.enabled) update.enabled = form.enabled;
  if (key) update.key = key;
  else if (form.removeKey && editing.hasKey) update.key = null;
  return { update };
}
