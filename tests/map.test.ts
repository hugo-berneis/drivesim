import RAPIER from '@dimforge/rapier3d-compat';
import { InstancedMesh, Matrix4, MeshStandardMaterial, Vector3 } from 'three';
import { buildBridges } from '../src/world/bridges';
import { beforeAll, describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/simulation';
import { loadCarConfig } from '../src/vehicle/carConfig';
import { addRoadColliders, laneSpawn } from '../src/world/bigSur';
import type { MapData } from '../src/world/mapData';
import { heightfield } from '../src/world/terrain';
import { buffer, readMap } from './mapFiles';

let map: MapData;

beforeAll(async () => {
  await RAPIER.init();
  map = readMap();
});

const allDetail = () => map.info.near.tiles.map(([ix, iz]) => ({ ix, iz, grid: map.detail(ix, iz, buffer(`tiles/${ix}_${iz}.bin`)) }));

describe('road shape', () => {
  it('has no steps, kinks or impossible slopes', () => {
    let grade = 0, bend = 0, crest = 0;
    for (let s = 2; s < map.count - 3; s++) {
      const [a, b, c] = [map.roadAt(s - 1), map.roadAt(s), map.roadAt(s + 1)];
      expect(a.position.distanceTo(b.position)).toBeLessThan(1.1);
      grade = Math.max(grade, Math.abs(b.forward.y));
      crest = Math.max(crest, Math.abs(c.forward.y - b.forward.y));
      bend = Math.max(bend, new Vector3(b.forward.x, 0, b.forward.z).normalize().angleTo(new Vector3(c.forward.x, 0, c.forward.z).normalize()));
      expect(Math.abs(b.bank)).toBeLessThan(0.1);
    }
    console.log(`[measure] ${map.count} m, steepest ${(grade * 100).toFixed(1)}%, tightest corner ${(1 / bend).toFixed(0)} m`);
    expect(grade).toBeLessThan(0.1);
    expect(1 / bend).toBeGreaterThan(20);
    expect(crest).toBeLessThan(0.01);
  });
});

describe('terrain', () => {
  it('matches exactly along every shared tile edge', () => {
    const tiles = new Map(allDetail().map((t) => [`${t.ix}_${t.iz}`, t.grid]));
    let worst = 0, pairs = 0;
    for (const { ix, iz } of allDetail()) {
      const g = tiles.get(`${ix}_${iz}`)!, e = tiles.get(`${ix + 1}_${iz}`), s = tiles.get(`${ix}_${iz + 1}`);
      const n = g.cellsX;
      for (let i = 0; i <= n; i++) {
        if (e) { worst = Math.max(worst, Math.abs(g.corner(n, i) - e.corner(0, i))); pairs++; }
        if (s) { worst = Math.max(worst, Math.abs(g.corner(i, n) - s.corner(i, 0))); pairs++; }
      }
    }
    console.log(`[measure] ${pairs} edge points, worst step ${(worst * 1000).toFixed(1)} mm`);
    expect(pairs).toBeGreaterThan(10000);
    expect(worst).toBeLessThan(0.02);
  });

  it('never pokes up through the asphalt, and leaves no gap beside it', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    for (const t of allDetail()) world.createCollider(heightfield(t.grid));
    world.step();
    const groundAt = (p: Vector3) => {
      const hit = world.castRay(new RAPIER.Ray({ x: p.x, y: p.y + 60, z: p.z }, { x: 0, y: -1, z: 0 }), 500, true);
      return hit ? p.y + 60 - hit.timeOfImpact : null;
    };
    const poke: string[] = [], gap: string[] = [];
    for (let s = 5; s < map.count - 5; s += 1) {
      const b = map.bridgeAt(s);
      const half = map.roadAt(s).half;
      for (const side of [-half, -half / 2, 0, half / 2, half]) {
        const p = map.surfacePoint(s, side);
        const g = groundAt(p);
        if (g === null || g > p.y - 0.01) poke.push(`${s}/${side.toFixed(1)}: ${g === null ? 'no ground' : (g - p.y).toFixed(2)}`);
      }
      // Beside the road the ground must rise above the buried edge of the verge.
      if (!b) for (const side of [-1, 1]) {
        const p = map.surfacePoint(s, side * (half + 2.15), -0.78);
        const g = groundAt(p);
        if (g === null || g < p.y) gap.push(`${s}/${side}: ${g === null ? 'none' : (g - p.y).toFixed(2)}`);
      }
    }
    console.log(`[measure] poke-through ${poke.length}, gaps ${gap.length}`, poke.slice(0, 8), gap.slice(0, 8));
    expect(poke.length).toBe(0);
    expect(gap.length).toBe(0);
  });
});

describe('bridges', () => {
  it('keep the whole road clear, from the asphalt up to car height', () => {
    const mesh = buildBridges(map, new RAPIER.World({ x: 0, y: 0, z: 0 }), new MeshStandardMaterial()).children[0] as InstancedMesh;
    const boxes = Array.from({ length: mesh.count }, (_, i) => { const m = new Matrix4(); mesh.getMatrixAt(i, m); return m.invert(); });
    const blocked = new Map<string, number>();
    const p = new Vector3();
    for (const b of map.info.bridges) for (let s = b.from - 5; s <= b.to + 5; s++) {
      const half = map.roadAt(s).half;
      for (let x = -half; x <= half + 0.001; x += half / 8) for (const up of [0.01, 0.3, 1]) {
        const at = map.surfacePoint(s, x, up);
        if (boxes.some((m) => { p.copy(at).applyMatrix4(m); return Math.abs(p.x) < 0.5 && Math.abs(p.y) < 0.5 && Math.abs(p.z) < 0.5; }))
          blocked.set(`${b.name} ${x < 0 ? 'left' : 'right'}`, (blocked.get(`${b.name} ${x < 0 ? 'left' : 'right'}`) ?? 0) + 1);
      }
    }
    console.log('[measure] road points inside bridge parts:', Object.fromEntries(blocked), 'bank', map.info.bridges.map((b) => map.roadAt((b.from + b.to) / 2).bank.toFixed(3)));
    expect(blocked.size).toBe(0);
  });
});

describe('parking', () => {
  it('parks on a hill without creeping', async () => {
    const sim = await Simulation.create(loadCarConfig(), false);
    addRoadColliders(map, sim.world);
    let steep = 100;
    for (let s = 100; s < map.count - 100; s++) if (Math.abs(map.roadAt(s).forward.y) > Math.abs(map.roadAt(steep).forward.y)) steep = s;
    const spawn = laneSpawn(map, steep, true);
    sim.world.step();
    sim.car.reset(spawn.position, spawn.heading);
    const idle = { steer: 0, throttle: 0, brake: 1, handbrake: 0 };
    for (let i = 0; i < 20; i++) sim.step(idle);
    for (let i = 0; i < 240; i++) sim.step({ ...idle, brake: 0, handbrake: 1 });
    const before = new Vector3().copy(sim.car.body.translation() as Vector3);
    for (let i = 0; i < 1200; i++) sim.step({ ...idle, brake: 0 });
    const moved = before.distanceTo(sim.car.body.translation() as Vector3);
    console.log(`[measure] parked 10 s on a ${(Math.abs(map.roadAt(steep).forward.y) * 100).toFixed(1)}% slope: moved ${(moved * 100).toFixed(1)} cm`);
    expect(moved).toBeLessThan(0.05);
  });
});
