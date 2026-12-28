import { Quaternion, Vector3 } from 'three';
import { Simulation } from '../src/core/simulation';
import { PHYSICS_DT } from '../src/core/fixedStep';
import { neutralInput, type DriveInput } from '../src/core/input';
import { loadCarConfig, type CarConfig } from '../src/vehicle/carConfig';

export async function makeSim(overrides: Partial<CarConfig> = {}) {
  const sim = await Simulation.create({ ...loadCarConfig(), ...overrides });
  run(sim, {}, 1.5);
  return sim;
}

/** Runs until `until` returns true or time runs out. Returns elapsed seconds. */
export function run(sim: Simulation, input: Partial<DriveInput>, seconds: number, until?: () => boolean) {
  const full = { ...neutralInput(), ...input };
  const steps = Math.round(seconds / PHYSICS_DT);
  for (let i = 0; i < steps; i++) {
    sim.step(full);
    if (until?.()) return (i + 1) * PHYSICS_DT;
  }
  return seconds;
}

export const upright = (sim: Simulation) =>
  new Vector3(0, 1, 0).applyQuaternion(new Quaternion().copy(sim.car.body.rotation() as Quaternion)).y;
export const KMH = 1 / 3.6;
