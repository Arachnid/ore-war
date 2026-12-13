// The name a notes or shots file knows its replay by: the SHA-256 of the replay's uncompressed bytes, in hex.
// WebCrypto, so the same code runs in Node and in a browser (a page must be https or on localhost to have it).
import { gunzipSync } from 'fflate';

/** The digest of a replay file as given: a gzipped one is unpacked first, so the file's packing does not matter. */
export async function replayDigest(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('this page cannot work out a SHA-256 (it must be served over https or from localhost)');
  const plain = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  const hash = new Uint8Array(await subtle.digest('SHA-256', plain as Uint8Array<ArrayBuffer>));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}
