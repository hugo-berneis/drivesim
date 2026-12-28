import { existsSync, readFileSync } from 'node:fs';
import { MapData } from '../src/world/mapData';

const DIR = 'public/map/bigsur/';
export const buffer = (f: string) => { const b = readFileSync(DIR + f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };

export function readMap() {
  if (!existsSync(DIR + 'map.json')) throw new Error('No map. Run: uv run tools/map/fetch.py && uv run tools/map/build.py');
  return new MapData(JSON.parse(readFileSync(DIR + 'map.json', 'utf8')), new Float32Array(buffer('road.bin')), buffer('far.bin'));
}
