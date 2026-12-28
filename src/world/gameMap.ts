import type { Group, Vector3 } from 'three';
import type { Surface, Vehicle } from '../vehicle/vehicle';

export interface Spawn { position: Vector3; heading: number }

export interface GameMap {
  group: Group;
  credit: string;
  start: Spawn;
  /** Named places to jump to with the number keys. */
  places: { name: string; spawn: Spawn }[];
  /** Where R puts the car. */
  recover(car: Vehicle): Spawn;
  /** True when the car can't drive on, for example in the sea. */
  lost(car: Vehicle): boolean;
  surface(collider: number): Surface;
  ready(at: Vector3): Promise<void>;
  step(car: Vehicle): void;
  update(at: Vector3): void;
  reset(): void;
}
