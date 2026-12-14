import { gunzipSync, strFromU8 } from 'fflate';
import { OLDEST_READABLE_VERSION, REPLAY_VERSION, type HeaderLine, type Replay, type ReplayLine } from './format';

/** The lines of a replay file (gzipped or plain), in file order. Works in Node and in a browser. */
export function parseReplayLines(bytes: Uint8Array): ReplayLine[] {
  let text: string;
  try {
    text = strFromU8(bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes);
  } catch { throw new Error('this file is not a replay (it could not be unpacked)'); }
  const out: ReplayLine[] = [];
  for (const raw of text.split('\n')) {
    if (!raw) continue;
    try { out.push(JSON.parse(raw)); } catch { throw new Error('this file is not a replay (a line is not JSON)'); }
  }
  return out;
}

/** Refuse a header this program cannot read. */
export function checkHeader(line: HeaderLine): HeaderLine {
  if (!(line.version >= OLDEST_READABLE_VERSION && line.version <= REPLAY_VERSION))
    throw new Error(`this replay is version ${line.version}; this program reads versions ${OLDEST_READABLE_VERSION} to ${REPLAY_VERSION}` + (line.version < OLDEST_READABLE_VERSION ? ' (the rules have changed since it was recorded, so it cannot be re-run)' : ''));
  // Recorded before radio was opened up (2026-12-14): played with the old radio rules.
  if (line.rules && (line.rules as { radio?: string }).radio === undefined) line.rules = { ...line.rules, radio: 'range' };
  // Recorded before bases had a gun and new bots appeared away from enemies (2026-12-14): played without either.
  if (line.rules && (line.rules as { turret?: unknown }).turret === undefined) line.rules = { ...line.rules, turret: { range: 0, damage: 0, every: 1 }, spawn: 'middle' };
  // Recorded before only bots low on charge could be flashed (2026-12-14): any bot could be.
  if (line.rules && (line.rules as { flashMaxCharge?: number }).flashMaxCharge === undefined) line.rules = { ...line.rules, flashMaxCharge: 100 };
  return line;
}

/** A replay with a header and nothing else yet: the start of one that grows by `addLine` (a match in progress). */
export function emptyReplay(header: HeaderLine): Replay {
  return { header: checkHeader(header), designs: [], cmds: [], wakes: [], ticks: [], mems: [], hashes: [], styles: [] };
}

/** Put one more line, the next in file order, into a replay. A second header is refused. */
export function addLine(r: Replay, line: ReplayLine): void {
  switch (line?.k) {
    case 'header': throw new Error('this file is not a replay (a second header)');
    case 'design': r.designs.push(line); break;
    case 'style': r.styles.push(line); break;
    case 'cmd': r.cmds.push(line); break;
    case 'wake': r.wakes.push(line); break;
    case 'tick': r.ticks.push(line); break;
    case 'mem': r.mems.push(line); break;
    case 'hash': r.hashes.push(line); break;
    case 'end': r.end = line; break;
    case 'debrief': (r.debriefs ??= []).push(line); break;
    case 'setup': (r.setups ??= []).push(line); break;
    default: throw new Error('this file is not a replay (unknown line kind)');
  }
}

/** A replay from its lines. The header is first in a file; wherever it is, it is found (the last, if there are several). */
export function replayFromLines(lines: readonly ReplayLine[]): Replay {
  let header: HeaderLine | undefined;
  for (const l of lines) if (l?.k === 'header') header = checkHeader(l);
  if (!header) throw new Error('this file is not a replay (no header)');
  const r = emptyReplay(header);
  for (const line of lines) if (line?.k !== 'header') addLine(r, line);
  return r;
}
/** Parse a replay file (gzipped or plain). Works in Node and in a browser. */
export function parseReplay(bytes: Uint8Array): Replay { return replayFromLines(parseReplayLines(bytes)); }
