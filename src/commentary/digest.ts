// The name a notes or shots file knows its replay by: the SHA-256, in lower-case hex, of the replay's UNCOMPRESSED
// bytes, leaving out the lines that are talk around the match rather than the match: a dev-box agent's setup turn
// (`{"k":"setup"…`) and its debrief (`{"k":"debrief"…`). The runner writes those into the replay it keeps, and the
// debrief only after the match is over, while the commentary is made from the match as it ended; so without this a
// commentary would name a replay that no one ever stores. A replay with neither kind of line has the same digest as
// before they were left out (the bytes are taken as they are, line by line, never re-written).
//
// A replay file may be gzipped or plain (the reader, src/replay/reader.ts, takes either, telling them apart by
// gzip's two magic bytes); this tells them apart the same way and unpacks first, so a replay has one digest however
// it is stored or served. WebCrypto, so the same code runs in Node and in a browser (a page must be https or on
// localhost to have it).
import { gunzipSync } from 'fflate';

const AROUND = ['{"k":"setup"', '{"k":"debrief"'].map((s) => new TextEncoder().encode(s));

function unpack(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  try { return gunzipSync(bytes); } catch { throw new Error('this file is not a replay (it could not be unpacked)'); }
}

const startsWith = (raw: Uint8Array, at: number, p: Uint8Array): boolean => {
  if (at + p.length > raw.length) return false;
  for (let i = 0; i < p.length; i++) if (raw[at + i] !== p[i]) return false;
  return true;
};

/** The uncompressed replay without its setup and debrief lines (the same bytes when it has none). */
export function matchBytes(raw: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [];
  let dropped = false;
  for (let at = 0; at <= raw.length;) {
    let end = raw.indexOf(0x0a, at);
    if (end < 0) end = raw.length;
    if (AROUND.some((p) => startsWith(raw, at, p))) dropped = true;
    else kept.push(raw.subarray(at, end));
    at = end + 1;
  }
  if (!dropped) return raw;
  const out = new Uint8Array(kept.reduce((n, k) => n + k.length, 0) + Math.max(0, kept.length - 1));
  let o = 0;
  kept.forEach((k, i) => { if (i) out[o++] = 0x0a; out.set(k, o); o += k.length; });
  return out;
}

async function sha256(raw: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('SHA-256 is not available here (a browser offers it only on https or localhost)');
  const hash = new Uint8Array(await subtle.digest('SHA-256', raw as Uint8Array<ArrayBuffer>));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The digest a new notes or shots file names this replay by. */
export async function replayDigest(bytes: Uint8Array): Promise<string> {
  return sha256(matchBytes(unpack(bytes)));
}

/** Every name a notes or shots file may know this replay by: its digest first, then, if the replay has setup or
 *  debrief lines, the digest of the whole file (what a file made from the stored replay before this rule named). */
export async function replayNames(bytes: Uint8Array): Promise<string[]> {
  const raw = unpack(bytes), core = matchBytes(raw);
  return core === raw ? [await sha256(raw)] : [await sha256(core), await sha256(raw)];
}
