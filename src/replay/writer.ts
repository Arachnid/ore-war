import { gzipSync, strToU8 } from 'fflate';
import type { ReplayLine } from './format';

/** The replay file of these lines: gzip of one JSON object per line. */
export const packLines = (lines: readonly ReplayLine[]): Uint8Array => gzipSync(strToU8(lines.map((l) => JSON.stringify(l)).join('\n')), { level: 6 });

export class ReplayWriter {
  private all: ReplayLine[] = [];
  /** `onLine` is told of every line as it is written, in file order: how a live match is streamed. */
  constructor(private onLine?: (line: ReplayLine) => void) {}
  push(line: ReplayLine): void { this.all.push(line); this.onLine?.(line); }
  lines(): ReplayLine[] { return this.all; }
  bytes(): Uint8Array { return packLines(this.all); }
}
