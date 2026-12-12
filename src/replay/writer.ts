import { gzipSync, strToU8 } from 'fflate';
import type { ReplayLine } from './format';

export class ReplayWriter {
  private all: ReplayLine[] = [];
  push(line: ReplayLine): void { this.all.push(line); }
  lines(): ReplayLine[] { return this.all; }
  bytes(): Uint8Array { return gzipSync(strToU8(this.all.map((l) => JSON.stringify(l)).join('\n')), { level: 6 }); }
}
