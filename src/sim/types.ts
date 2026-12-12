import type { Parts } from '../config';

export interface MapFile {
  name: string; width: number; height: number;
  rows: string[]; // '.' open, '#' wall
  deposits: { x: number; y: number; kind: 'ore' | 'fuel'; amount: number }[];
  sites: { x: number; y: number }[];
}
export interface GameMap {
  name: string; width: number; height: number; walls: Uint8Array;
  deposits: { x: number; y: number; kind: 'ore' | 'fuel'; amount: number }[];
  sites: { x: number; y: number }[];
}

export interface Design {
  faction: number; name: string; kind: 'bot' | 'base';
  parts: Parts | null; source: string; wasm: Uint8Array;
}
