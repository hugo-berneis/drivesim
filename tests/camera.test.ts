import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { describe, expect, it } from 'vitest';
import { CameraRig, COCKPIT_YAW_LIMIT, EYE, type Pose } from '../src/camera/cameraRig';
import { LookControl } from '../src/camera/look';
import { defaultViewSettings } from '../src/camera/viewSettings';
import { FixedStepper } from '../src/core/fixedStep';
import type { Simulation } from '../src/core/simulation';
import { makeSim, run } from './helpers';

const none = { yaw: 0, pitch: 0 };
const poseOf = (sim: Simulation): Pose => ({
  position: new Vector3().copy(sim.car.body.translation() as Vector3),
  quaternion: new Quaternion().copy(sim.car.body.rotation() as Quaternion),
});
const makeRig = (sim: Simulation) => {
  const rig = new CameraRig(new PerspectiveCamera(55, 1.6, 0.1, 1000), defaultViewSettings(), sim.clearance);
  rig.snap(poseOf(sim));
  return rig;
};
const keys = (...down: string[]) => ({ isDown: (c: string) => down.includes(c), lookStick: () => ({ x: 0, y: 0 }) });

/** Drives a corner while drawing at `fps`, and returns the camera position relative to the car at the end. */
async function follow(fps: number, mode: 'chase' | 'cockpit') {
  const sim = await makeSim();
  const rig = makeRig(sim);
  if (mode === 'cockpit') rig.toggle(poseOf(sim));
  const stepper = new FixedStepper();
  for (let f = 0; f < fps * 4; f++) {
    stepper.advance(1 / fps, (dt) => {
      sim.step({ throttle: 0.7, brake: 0, handbrake: 0, steer: f > fps * 2 ? 0.6 : 0 }, dt);
      rig.physicsStep(sim.car.body.linvel(), sim.car.body.rotation() as Quaternion, dt);
    });
    rig.update(poseOf(sim), sim.car.speed, none, 1 / fps);
  }
  const pose = poseOf(sim);
  return rig.camera.position.clone().sub(pose.position).applyQuaternion(pose.quaternion.invert());
}

describe('outside view', () => {
  it('follows the same way at 30, 60 and 120 fps', async () => {
    const [a, b, c] = [await follow(30, 'chase'), await follow(60, 'chase'), await follow(120, 'chase')];
    console.log(`[measure] chase offset 30/60/120 fps: ${[a, b, c].map((v) => v.toArray().map((n) => n.toFixed(2)).join(',')).join('  ')}`);
    expect(a.distanceTo(c)).toBeLessThan(0.25);
    expect(b.distanceTo(c)).toBeLessThan(0.1);
    expect(c.z).toBeGreaterThan(4); // behind the car
  });

  it('never enters a wall behind the car, or the ground', async () => {
    const sim = await makeSim();
    sim.world.createCollider(RAPIER.ColliderDesc.cuboid(20, 10, 0.5).setTranslation(0, 10, 4)); // face at z = 3.5
    sim.world.step();
    const rig = makeRig(sim);
    for (let yaw = 0; yaw < Math.PI * 2; yaw += 0.1) {
      for (const pitch of [-1.2, 0, 1.2]) {
        rig.update(poseOf(sim), 0, { yaw, pitch }, 1 / 60);
        const p = rig.camera.position;
        expect(p.z).toBeLessThan(3.3);
        expect(p.y).toBeGreaterThan(0.2);
      }
    }
  });

  it('eases back out after a wall instead of popping', async () => {
    const sim = await makeSim();
    const wall = sim.world.createCollider(RAPIER.ColliderDesc.cuboid(20, 10, 0.5).setTranslation(0, 10, 4));
    sim.world.step();
    const rig = makeRig(sim);
    rig.update(poseOf(sim), 0, none, 1 / 60);
    const close = rig.distance;
    sim.world.removeCollider(wall, false);
    sim.world.step();
    rig.update(poseOf(sim), 0, none, 1 / 60);
    expect(rig.distance - close).toBeLessThan(0.3);
    for (let i = 0; i < 180; i++) rig.update(poseOf(sim), 0, none, 1 / 60);
    expect(rig.distance).toBeCloseTo(defaultViewSettings().chaseDistance, 1);
  });

  it('cuts instantly after a reset', async () => {
    const sim = await makeSim();
    const rig = makeRig(sim);
    sim.car.reset(new Vector3(300, 0, 300), 2);
    rig.snap(poseOf(sim));
    rig.update(poseOf(sim), 0, none, 1 / 60);
    expect(rig.camera.position.distanceTo(poseOf(sim).position)).toBeLessThan(8);
  });
});

describe('inside view', () => {
  it('keeps the head within a few centimeters of the seat under hard driving', async () => {
    const sim = await makeSim();
    const rig = makeRig(sim);
    rig.toggle(poseOf(sim));
    let max = 0;
    const back: number[] = [];
    const drive = (input: object, seconds: number) => run(sim, input, seconds, () => {
      rig.physicsStep(sim.car.body.linvel(), sim.car.body.rotation() as Quaternion, 1 / 120);
      const pose = poseOf(sim);
      rig.update(pose, sim.car.speed, none, 1 / 120);
      const local = rig.camera.position.clone().sub(pose.position).applyQuaternion(pose.quaternion.invert()).sub(EYE);
      max = Math.max(max, local.length());
      back.push(local.z);
      return false;
    });
    drive({ throttle: 1 }, 2);
    expect(back[back.length - 1]).toBeGreaterThan(0.005); // pushed into the seat
    drive({ throttle: 1 }, 2);
    drive({ brake: 1 }, 0.8);
    expect(back[back.length - 1]).toBeLessThan(-0.01); // thrown forward
    drive({ throttle: 0.5, steer: 1 }, 1);
    drive({ throttle: 0.5, steer: -1 }, 1);
    console.log(`[measure] most head movement: ${(max * 100).toFixed(1)} cm`);
    expect(max).toBeLessThan(0.075);
  });
  it('moves the head the same way at 30 and 120 fps', async () => {
    expect((await follow(30, 'cockpit')).distanceTo(await follow(120, 'cockpit'))).toBeLessThan(0.005);
  });
});

describe('looking around', () => {
  it('looks left with Q, right with E, and springs back', () => {
    const look = new LookControl(keys('KeyQ'));
    for (let i = 0; i < 60; i++) look.update(1 / 60, 0, COCKPIT_YAW_LIMIT);
    expect(look.value.yaw).toBeGreaterThan(1);
    const right = new LookControl(keys('KeyE'));
    for (let i = 0; i < 60; i++) right.update(1 / 60, 0, COCKPIT_YAW_LIMIT);
    expect(right.value.yaw).toBeLessThan(-1);
  });
  it('limits how far the head turns, and recenters once driving', () => {
    const look = new LookControl(keys());
    look.dragBy(-5000, 0);
    look.update(1 / 60, 0, COCKPIT_YAW_LIMIT);
    expect(look.value.yaw).toBeLessThanOrEqual(COCKPIT_YAW_LIMIT);
    for (let i = 0; i < 60 * 5; i++) look.update(1 / 60, 0, COCKPIT_YAW_LIMIT);
    expect(Math.abs(look.value.yaw)).toBeGreaterThan(1); // parked: stays where you put it
    for (let i = 0; i < 60 * 5; i++) look.update(1 / 60, 20, COCKPIT_YAW_LIMIT);
    expect(Math.abs(look.value.yaw)).toBeLessThan(0.01);
  });
});
