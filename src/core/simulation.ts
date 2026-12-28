import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three';
import type { ClearanceFn } from '../camera/cameraRig';
import type { CarConfig } from '../vehicle/carConfig';
import { Vehicle } from '../vehicle/vehicle';
import { PHYSICS_DT } from './fixedStep';
import type { DriveInput } from './input';

/** Physics world with no graphics, so tests can drive the same car the player does. */
export class Simulation {
  readonly world: RAPIER.World;
  readonly car: Vehicle;

  /** @param flat adds an endless flat floor; real maps bring their own ground */
  static async create(cfg: CarConfig, flat = true) {
    await RAPIER.init();
    return new Simulation(cfg, flat);
  }

  private constructor(cfg: CarConfig, flat: boolean) {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = PHYSICS_DT;
    // Far larger than the visible 1 km plate, so nobody drives off the edge.
    if (flat) this.world.createCollider(RAPIER.ColliderDesc.cuboid(5000, 1, 5000).setTranslation(0, -1, 0).setFriction(0.8));
    this.car = new Vehicle(RAPIER, this.world, cfg);
    this.car.reset(new Vector3());
    this.world.step(); // builds the ray-cast structures before the first suspension query
  }

  private readonly probe = new RAPIER.Ball(0.25);

  /** Sweeps a small ball through the scenery, so the camera keeps its whole lens out of walls. */
  readonly clearance: ClearanceFn = (from, dir, max) => {
    const flags = RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS;
    const hit = this.world.castShape(from, { x: 0, y: 0, z: 0, w: 1 }, dir, this.probe, 0, max, true, flags, undefined, undefined, this.car.body);
    return hit ? hit.time_of_impact : max;
  };

  step(input: DriveInput, dt = PHYSICS_DT) {
    this.car.step(input, dt);
    this.world.step();
  }
}
