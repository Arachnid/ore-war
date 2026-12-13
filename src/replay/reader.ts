import { gunzipSync, strFromU8 } from 'fflate';
import { REPLAY_VERSION, type Replay, type ReplayLine } from './format';

/** Parse a replay file (gzipped or plain). Works in Node and in a browser. */
export function parseReplay(bytes: Uint8Array): Replay {
  let text: string;
  try {
    text = strFromU8(bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes);
  } catch { throw new Error('this file is not a replay (it could not be unpacked)'); }
  const r: Partial<Replay> & Pick<Replay, 'designs' | 'cmds' | 'wakes' | 'ticks' | 'mems' | 'hashes'> =
    { designs: [], cmds: [], wakes: [], ticks: [], mems: [], hashes: [] };
  for (const raw of text.split('\n')) {
    if (!raw) continue;
    let line: ReplayLine;
    try { line = JSON.parse(raw); } catch { throw new Error('this file is not a replay (a line is not JSON)'); }
    switch (line.k) {
      case 'header':
        if (line.version !== REPLAY_VERSION) throw new Error(`this replay is version ${line.version}; this program reads only version ${REPLAY_VERSION}` + (line.version < REPLAY_VERSION ? ' (the rules have changed since it was recorded, so it cannot be re-run)' : ''));
        r.header = line; break;
      case 'design': r.designs.push(line); break;
      case 'cmd': r.cmds.push(line); break;
      case 'wake': r.wakes.push(line); break;
      case 'tick': r.ticks.push(line); break;
      case 'mem': r.mems.push(line); break;
      case 'hash': r.hashes.push(line); break;
      case 'end': r.end = line; break;
      default: throw new Error('this file is not a replay (unknown line kind)');
    }
  }
  if (!r.header) throw new Error('this file is not a replay (no header)');
  return r as Replay;
}
