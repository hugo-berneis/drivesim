import RAPIER from '@dimforge/rapier3d-compat';
import { describe, expect, it } from 'vitest';
import { FixedStepper, PHYSICS_DT } from '../src/core/fixedStep';
import { loadCarConfig } from '../src/vehicle/carConfig';
import { Drivetrain, torqueFraction } from '../src/vehicle/drivetrain';
import { gripCurve, tireForce } from '../src/vehicle/tire';

const cfg = loadCarConfig();

describe('fixed step', () => {
  const drop = (fps: number) => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = PHYSICS_DT;
    world.createCollider(RAPIER.ColliderDesc.cuboid(50, 1, 50).setTranslation(0, -1, 0));
    const box = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, 0).setRotation({ x: 0.2, y: 0.1, z: 0, w: 0.97 }));
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5).setRestitution(0.4), box);
    const stepper = new FixedStepper();
    const path: number[] = [];
    let steps = 0;
    for (let f = 0; f < fps * 3; f++) stepper.advance(1 / fps, () => { world.step(); steps++; path.push(box.translation().y); });
    return { steps, path };
  };
  it('drops a box identically at 30, 60, 120 and 144 fps', async () => {
    await RAPIER.init();
    const ref = drop(120);
    expect(ref.steps).toBe(360);
    for (const fps of [30, 60, 144]) {
      const other = drop(fps);
      expect(Math.abs(other.steps - ref.steps)).toBeLessThanOrEqual(1);
      const n = Math.min(other.path.length, ref.path.length);
      expect(other.path.slice(0, n)).toEqual(ref.path.slice(0, n));
    }
  });
  it('drops time after a stall instead of bursting', () => {
    let steps = 0;
    new FixedStepper().advance(5, () => steps++);
    expect(steps).toBeLessThanOrEqual(12);
  });
});

describe('tire', () => {
  it('peaks at the limit and falls off in a slide', () => {
    expect(gripCurve(1, cfg.gripFalloff)).toBeCloseTo(1);
    expect(gripCurve(0.5, cfg.gripFalloff)).toBeLessThan(1);
    expect(gripCurve(5, cfg.gripFalloff)).toBeLessThan(0.9);
  });
  it('gives up cornering grip under braking', () => {
    const corner = tireForce(cfg, 3500, 20, -2, 20);
    const both = tireForce(cfg, 3500, 20, -2, 16);
    expect(corner.fy).toBeGreaterThan(0); // pushes back against leftward sliding
    expect(both.fx).toBeLessThan(0);
    expect(both.fy).toBeLessThan(corner.fy);
  });
  it('grips relatively less as load rises', () => {
    expect(tireForce(cfg, 7000, 20, -2, 20).fy).toBeLessThan(2 * tireForce(cfg, 3500, 20, -2, 20).fy);
  });
  it('makes no force with no load', () => expect(tireForce(cfg, 0, 20, 5, 0).fx).toBe(0));
});

describe('drivetrain', () => {
  it('has a torque peak below redline', () => expect(torqueFraction(0.6)).toBeGreaterThan(torqueFraction(1)));
  it.each([0.15, 0.5, 1])('settles in one gear at a steady speed (throttle %d)', (throttle) => {
    for (let v = 2; v < 65; v += 1.5) {
      const d = new Drivetrain(cfg);
      let changes = 0; let last = 0;
      for (let i = 0; i < 120 * 12; i++) {
        d.update(PHYSICS_DT, throttle, v / cfg.wheelRadius, v);
        if (i > 120 * 7 && d.gear !== last) changes++;
        last = d.gear;
      }
      expect(changes, `hunting at ${v} m/s`).toBeLessThanOrEqual(1);
    }
  });
});
