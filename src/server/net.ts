// Where the runner may send a key: https endpoints on public addresses only, so a match request cannot
// point it at something inside the network it runs in.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

const blocked = new BlockList();
for (const [net, bits] of <[string, number][]>[
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of <[string, number][]>[
  ['::', 127], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) blocked.addSubnet(net, bits, 'ipv6');

/** True for loopback, private, link-local (which covers the cloud metadata addresses), multicast, reserved and
 *  documentation addresses, and for anything that is not an address at all. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return true;
  if (family === 4) return blocked.check(address, 'ipv4');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return blocked.check(mapped[1], 'ipv4');
  // An IPv4 address written in the IPv6 form some other way is refused rather than decoded.
  return /^(::ffff:|0{0,4}:0{0,4}:0{0,4}:0{0,4}:0{0,4}:ffff:)/i.test(address) || blocked.check(address, 'ipv6');
}

export type Lookup = (host: string) => Promise<string[]>;
export const systemLookup: Lookup = async (host) => (await dns.promises.lookup(host, { all: true })).map((a) => a.address);

const bare = (hostname: string): string => hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

/** What is wrong with this URL as a model endpoint, without looking anything up; null if nothing. */
export function urlProblem(url: URL, allowPrivate: boolean): string | null {
  if (url.username || url.password) return 'must not carry a user name or password';
  if (allowPrivate) return url.protocol === 'https:' || url.protocol === 'http:' ? null : 'must be an http or https URL';
  if (url.protocol !== 'https:') return 'must be an https URL';
  const host = bare(url.hostname);
  if (isIP(host)) return isPrivateAddress(host) ? 'must be a public address' : null;
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|corp|intranet)$/.test(host) || !host.includes('.')) return 'must be a public host';
  return null;
}

/** Check a model endpoint from a match request: https, and a host whose every address is public. */
export async function baseUrlProblem(text: string, o: { allowPrivate: boolean; lookup?: Lookup }): Promise<string | null> {
  let url: URL;
  try { url = new URL(text); } catch { return 'is not a URL'; }
  const bad = urlProblem(url, o.allowPrivate);
  if (bad || o.allowPrivate) return bad;
  const host = bare(url.hostname);
  if (isIP(host)) return null;
  let found: string[];
  try { found = await (o.lookup ?? systemLookup)(host); } catch { return 'names a host that could not be found'; }
  if (!found.length) return 'names a host that could not be found';
  return found.some(isPrivateAddress) ? 'must be a public host (it resolves to a private address)' : null;
}

/** Largest reply read from a model endpoint. */
const REPLY_BYTES = 32 * 1024 * 1024;

/**
 * A fetch for model calls that checks the address it really connects to, so a host name that passed the check
 * when the match was set up cannot be re-pointed at a private address afterwards. It follows no redirects.
 * Enough of fetch for the two adapters: a string or byte body, and the whole reply read before it returns.
 */
export function guardedFetch(o: { allowPrivate: boolean }): typeof fetch {
  const lookup = ((host: string, opts: dns.LookupOptions, cb: (err: Error | null, address?: unknown, family?: number) => void) => {
    dns.lookup(host, opts, (err, address, family) => {
      if (err) return cb(err);
      const all = Array.isArray(address) ? address.map((a) => a.address) : [String(address)];
      if (!o.allowPrivate && all.some(isPrivateAddress)) return cb(new Error('the endpoint resolves to a private address'));
      cb(null, address, family);
    });
  }) as unknown as NonNullable<https.RequestOptions['lookup']>;

  return (input, init) => new Promise<Response>((ok, fail) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const bad = urlProblem(url, o.allowPrivate);
    if (bad) return fail(new Error(`the endpoint ${bad}`));
    const body = init?.body;
    if (body != null && typeof body !== 'string' && !(body instanceof Uint8Array)) return fail(new Error('unsupported request body'));
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    headers['accept-encoding'] = 'gzip, br';
    const req = (url.protocol === 'https:' ? https : http).request(url, { method: init?.method ?? 'GET', headers, lookup, signal: init?.signal ?? undefined }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > REPLY_BYTES) req.destroy(new Error('the endpoint sent too large a reply')); else chunks.push(c); });
      res.on('error', fail);
      res.on('end', () => {
        try {
          const status = res.statusCode ?? 502;
          let bytes: Buffer = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
          if (bytes.length && enc === 'gzip') bytes = gunzipSync(bytes);
          else if (bytes.length && enc === 'br') bytes = brotliDecompressSync(bytes);
          else if (bytes.length && enc === 'deflate') bytes = inflateSync(bytes);
          const out = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined || k === 'content-encoding' || k === 'content-length' || k === 'transfer-encoding') continue;
            for (const one of Array.isArray(v) ? v : [v]) out.append(k, one);
          }
          ok(new Response([101, 204, 205, 304].includes(status) || status < 200 ? null : new Uint8Array(bytes), { status: status < 200 ? 502 : status, headers: out }));
        } catch (e) { fail(e as Error); }
      });
    });
    req.on('error', fail);
    req.end(body ?? undefined);
  });
}
