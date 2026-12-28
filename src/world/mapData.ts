import { Vector3 } from 'three';
import { clamp, lerp } from '../core/math';

export interface BridgeInfo { name: string; kind: 'arch' | 'girder'; arch: number; from: number; to: number }
interface MapFile {
  sea: number; tile: number; nx: number; nz: number; x0: number; z0: number;
  near: { step: number; tiles: [number, number, number, number][] };
  far: { step: number; min: number; scale: number };
  road: { points: number; spacing: number };
  bridges: BridgeInfo[];
  credit: string;
}

/** A square of heights with one extra ring around it, so shading matches across tile edges. */
export class HeightGrid {
  /** Cells per side, not counting the extra ring. */
  constructor(readonly heights: Float32Array, readonly cellsX: number, readonly cellsZ: number, readonly step: number, readonly x0: number, readonly z0: number) {}

  static unpack(buffer: ArrayBuffer, min: number, scale: number, cellsX: number, cellsZ: number, step: number, x0: number, z0: number) {
    const raw = new Uint16Array(buffer);
    if (raw.length !== (cellsX + 3) * (cellsZ + 3)) throw new Error(`Map tile has ${raw.length} heights, expected ${(cellsX + 3) * (cellsZ + 3)}`);
    return new HeightGrid(Float32Array.from(raw, (v) => min + v * scale), cellsX, cellsZ, step, x0, z0);
  }

  /** Height at a grid corner. -1 and cells+1 are the extra ring. */
  corner(cx: number, cz: number) { return this.heights[(cz + 1) * (this.cellsX + 3) + cx + 1]; }

  at(x: number, z: number) {
    const fx = clamp((x - this.x0) / this.step, 0, this.cellsX), fz = clamp((z - this.z0) / this.step, 0, this.cellsZ);
    const ix = Math.min(Math.floor(fx), this.cellsX - 1), iz = Math.min(Math.floor(fz), this.cellsZ - 1);
    const tx = fx - ix, tz = fz - iz;
    return lerp(lerp(this.corner(ix, iz), this.corner(ix + 1, iz), tx), lerp(this.corner(ix, iz + 1), this.corner(ix + 1, iz + 1), tx), tz);
  }
}

export interface RoadPoint { position: Vector3; forward: Vector3; right: Vector3; bank: number; half: number }

/** The map with no graphics or physics, so tests can check it directly. */
export class MapData {
  readonly far: HeightGrid;
  readonly count: number;
  private readonly nearInfo = new Map<string, [number, number]>();

  constructor(readonly info: MapFile, private readonly road: Float32Array, farBuffer: ArrayBuffer) {
    const { tile, nx, nz, far } = info;
    this.count = road.length / 5;
    if (this.count !== info.road.points) throw new Error('Road file does not match map.json');
    this.far = HeightGrid.unpack(farBuffer, far.min, far.scale, (nx * tile) / far.step, (nz * tile) / far.step, far.step, info.x0, info.z0);
    for (const [ix, iz, min, scale] of info.near.tiles) this.nearInfo.set(`${ix}_${iz}`, [min, scale]);
  }

  static async load(base: string) {
    const get = async (file: string) => {
      const res = await fetch(base + file);
      if (!res.ok) throw new Error(`Map file ${file} is missing (${res.status}). Run: uv run tools/map/build.py`);
      return res;
    };
    const [info, road, far] = await Promise.all([
      get('map.json').then((r) => r.json()), get('road.bin').then((r) => r.arrayBuffer()), get('far.bin').then((r) => r.arrayBuffer()),
    ]);
    return new MapData(info, new Float32Array(road), far);
  }

  hasDetail(ix: number, iz: number) { return this.nearInfo.has(`${ix}_${iz}`); }

  detail(ix: number, iz: number, buffer: ArrayBuffer) {
    const [min, scale] = this.nearInfo.get(`${ix}_${iz}`)!;
    const { tile, near, x0, z0 } = this.info;
    return HeightGrid.unpack(buffer, min, scale, tile / near.step, tile / near.step, near.step, x0 + ix * tile, z0 + iz * tile);
  }

  /** Coarse data for a tile, used where detail is missing or still loading. */
  coarse(ix: number, iz: number) {
    const { tile, x0, z0 } = this.info;
    const n = tile / this.far.step;
    const out = new Float32Array((n + 3) ** 2);
    for (let r = 0; r < n + 3; r++) for (let c = 0; c < n + 3; c++) out[r * (n + 3) + c] = this.far.corner(ix * n + c - 1, iz * n + r - 1);
    return new HeightGrid(out, n, n, this.far.step, x0 + ix * tile, z0 + iz * tile);
  }

  /** Road surface at a distance along the route (meters from the south end). */
  roadAt(s: number): RoadPoint {
    const f = clamp(s, 0, this.count - 1.001);
    const i = Math.floor(f), t = f - i, r = this.road;
    const v = (k: number, j = i) => r[j * 5 + k];
    const mix = (k: number) => lerp(v(k), v(k, i + 1), t);
    const a = Math.max(0, i - 1), b = Math.min(this.count - 1, i + 2);
    const forward = new Vector3(v(0, b) - v(0, a), v(1, b) - v(1, a), v(2, b) - v(2, a)).normalize();
    const right = new Vector3(-forward.z, 0, forward.x).normalize();
    return { position: new Vector3(mix(0), mix(1), mix(2)), forward, right, bank: mix(3), half: mix(4) };
  }

  /** A point on the road surface, `side` meters right of center. */
  surfacePoint(s: number, side: number, up = 0) {
    const p = this.roadAt(s);
    return p.position.addScaledVector(p.right, side).add(new Vector3(0, p.bank * side + up, 0));
  }

  nearestRoad(x: number, z: number) {
    let best = 0, bestD = Infinity;
    const r = this.road;
    for (let i = 0; i < this.count; i++) {
      const d = (r[i * 5] - x) ** 2 + (r[i * 5 + 2] - z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return { s: best, distance: Math.sqrt(bestD) };
  }

  bridgeAt(s: number) { return this.info.bridges.find((b) => s >= b.from && s <= b.to); }
}
