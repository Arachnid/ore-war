// The name a notes or shots file knows its replay by: the SHA-256, in lower-case hex, of the replay's UNCOMPRESSED
// bytes. A replay file may be gzipped or plain (the reader, src/replay/reader.ts, takes either, telling them apart
// by gzip's two magic bytes); this tells them apart the same way and unpacks first, so a replay has one digest
// however it is stored or served. WebCrypto, so the same code runs in Node and in a browser (a page must be https
// or on localhost to have it).
import { gunzipSync } from 'fflate';

export async function replayDigest(bytes: Uint8Array): Promise<string> {
  let raw = bytes;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try { raw = gunzipSync(bytes); } catch { throw new Error('this file is not a replay (it could not be unpacked)'); }
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('SHA-256 is not available here (a browser offers it only on https or localhost)');
  const hash = new Uint8Array(await subtle.digest('SHA-256', raw as Uint8Array<ArrayBuffer>));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}
