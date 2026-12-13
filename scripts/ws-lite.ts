// As much of a WebSocket server (RFC 6455) as the local stand-in needs, on Node's own modules: the handshake, text
// frames out, and ping, pong and close. No fragments, extensions or binary. For development only.
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const TEXT = 1, CLOSE = 8, PING = 9, PONG = 10;
const MAX_INCOMING = 64 * 1024; // watchers only listen; anything long from one is a mistake

function frame(opcode: number, payload: Buffer): Buffer {
  const n = payload.length;
  let head: Buffer;
  if (n < 126) head = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) head = Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]);
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, payload]);
}

export interface LiteSocket {
  send(text: string): void;
  /** Says goodbye (code 1000) and ends the connection. */
  close(reason?: string): void;
  onClose(cb: () => void): void;
  /** Called with each text message from the other side. */
  onText(cb: (text: string) => void): void;
}

/** Answers an upgrade request and returns the open socket, or null if the request was not a WebSocket handshake. */
export function acceptWebSocket(req: IncomingMessage, socket: Duplex): LiteSocket | null {
  const key = req.headers['sec-websocket-key'];
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || typeof key !== 'string') return null;
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

  let open = true, pending = Buffer.alloc(0);
  const closers: (() => void)[] = [], listeners: ((text: string) => void)[] = [];
  const write = (opcode: number, payload: Buffer) => { if (open && !socket.destroyed) socket.write(frame(opcode, payload)); };
  const end = () => { if (!open) return; open = false; socket.end(); for (const cb of closers) cb(); };
  const close = (reason = '') => { const body = Buffer.alloc(2 + Buffer.byteLength(reason)); body.writeUInt16BE(1000, 0); body.write(reason, 2); write(CLOSE, body); end(); };

  socket.on('data', (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      if (pending.length < 2) return;
      const opcode = pending[0] & 0x0f, masked = (pending[1] & 0x80) !== 0;
      let length = pending[1] & 0x7f, at = 2;
      if (length === 126) { if (pending.length < 4) return; length = pending.readUInt16BE(2); at = 4; }
      else if (length === 127) { if (pending.length < 10) return; length = Number(pending.readBigUInt64BE(2)); at = 10; }
      if (!masked || length > MAX_INCOMING) { end(); return; } // a browser always masks
      if (pending.length < at + 4 + length) return;
      const mask = pending.subarray(at, at + 4), payload = Buffer.from(pending.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      pending = pending.subarray(at + 4 + length);
      if (opcode === CLOSE) { write(CLOSE, payload.subarray(0, 2)); end(); return; }
      if (opcode === PING) write(PONG, payload);
      if (opcode === TEXT) for (const cb of listeners) cb(payload.toString('utf8'));
    }
  });
  socket.on('close', end);
  socket.on('error', end);
  return { send: (text) => write(TEXT, Buffer.from(text, 'utf8')), close, onClose: (cb) => { closers.push(cb); }, onText: (cb) => { listeners.push(cb); } };
}
