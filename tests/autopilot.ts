import { MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { expect } from 'vitest';
import { clamp } from '../src/core/math';
import { Simulation } from '../src/core/simulation';
import { loadCarConfig } from '../src/vehicle/carConfig';
import { ROAD } from '../src/vehicle/vehicle';
import { addRoadColliders, laneSpawn } from '../src/world/bigSur';
import { buildBridges } from '../src/world/bridges';
import { Terrain } from '../src/world/terrain';
import { buffer, readMap } from './mapFiles';

/** Drives the whole route in the right-hand lane, braking for corners in time, on the game's real ground. */
export async function autopilot(kmh: number, north: boolean) {
  await RAPIER.init();
  const map = readMap();
  const sim = await Simulation.create(loadCarConfig(), false);
  addRoadColliders(map, sim.world);
  buildBridges(map, sim.world, new MeshStandardMaterial());
  const terrain = new Terrain(map, sim.world, async (name) => buffer(`tiles/${name}`), new MeshStandardMaterial());
  sim.car.surfaceOf = (h) => (terrain.isTerrain(h) ? { grip: 0.62, drag: 0.06 } : ROAD);
  const dir = north ? 1 : -1;
  const LAST = map.count - 1;

  // Top speed for each meter: corners at 0.4 g, then brake early enough to reach them at 0.35 g.
  const plan = new Float32Array(map.count);
  for (let s = 0; s <= LAST; s++) {
    const a = map.roadAt(Math.max(0, s - 5)).forward, b = map.roadAt(Math.min(LAST, s + 5)).forward;
    plan[s] = Math.min(kmh / 3.6, Math.sqrt((0.4 * 9.81) / Math.max(a.angleTo(b) / 10, 1e-4)));
  }
  for (let s = north ? LAST - 1 : 1; s >= 0 && s <= LAST; s -= dir) plan[s] = Math.min(plan[s], Math.sqrt(plan[s + dir] ** 2 + 2 * 0.35 * 9.81));

  let s = north ? 30 : LAST - 30;
  const spawn = laneSpawn(map, s, north);
  await terrain.ready(spawn.position);
  sim.world.step();
  sim.car.reset(spawn.position, spawn.heading);
  const out = { s, time: 0, top: 0, offLane: 0, offLaneAt: 0, hardest: 0, hardestAt: 0, air: 0, dirt: 0 };
  const pos = new Vector3(), local = new Vector3(), q = new Quaternion();
  const goal = () => (north ? s >= LAST - 40 : s <= 40);
  let vy = 0, progressAt = 0;
  for (let i = 0; !goal() && i - progressAt < 120 * 6; i++) {
    pos.copy(sim.car.body.translation() as Vector3);
    const flat = (k: number) => { const p = map.roadAt(k).position; return Math.hypot(p.x - pos.x, p.z - pos.z); };
    while (!goal() && flat(s + dir) < flat(s)) { s += dir; progressAt = i; }
    if (i % 12 === 0) { terrain.update(pos); await Promise.resolve(); }
    const v = Math.max(3, sim.car.speed);
    local.copy(map.surfacePoint(s + dir * (4 + v * 0.4), 1.8 * dir)).sub(pos).applyQuaternion(q.copy(sim.car.body.rotation() as Quaternion).invert());
    const wheel = Math.atan((2 * local.x * 2.65) / (local.x ** 2 + local.z ** 2));
    const limit = plan[clamp(s, 0, LAST)];
    sim.step({ steer: clamp(wheel / 0.28, -1, 1), throttle: clamp((limit - v) * 0.5, 0, 1), brake: clamp((v - limit - 0.3) * 0.3, 0, 1), handbrake: 0 });

    const p = map.roadAt(s);
    const off = Math.abs((pos.x - p.position.x) * p.right.x + (pos.z - p.position.z) * p.right.z - 1.8 * dir);
    if (off > out.offLane) { out.offLane = off; out.offLaneAt = s; }
    const a = Math.abs((sim.car.body.linvel().y - vy) * 120) / 9.81;
    vy = sim.car.body.linvel().y;
    if (i > 120) {
      if (a > out.hardest) { out.hardest = a; out.hardestAt = s; }
      if (sim.car.wheels.every((w) => !w.grounded)) out.air++;
      if (sim.car.wheels.some((w) => w.grounded && w.surface !== ROAD)) out.dirt++;
    }
    out.top = Math.max(out.top, sim.car.speed * 3.6);
    out.time = i / 120;
  }
  out.s = s;
  console.log(`[measure] ${kmh} km/h ${north ? 'north' : 'south'}: ${out.time.toFixed(0)} s, top ${out.top.toFixed(0)} km/h, off lane center ${out.offLane.toFixed(2)} m at ${out.offLaneAt}, hardest bump ${out.hardest.toFixed(2)} g at ${out.hardestAt}, airborne ${out.air}, on dirt ${out.dirt}, ended at ${out.s} of ${LAST} m`);
  return { ...out, finished: goal() };
}

export async function expectCleanRun(kmh: number, north: boolean) {
  const r = await autopilot(kmh, north);
  expect(r.finished, `stuck at ${r.s} m`).toBe(true);
  expect(r.air).toBe(0);
  expect(r.dirt).toBe(0);
  expect(r.offLane).toBeLessThan(1.6);
  expect(r.hardest).toBeLessThan(0.8);
}
