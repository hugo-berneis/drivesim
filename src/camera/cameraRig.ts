import { Euler, Quaternion, Vector3, type PerspectiveCamera } from 'three';
import { clamp } from '../core/math';
import type { Look } from './look';
import type { ViewSettings } from './viewSettings';

export type ViewMode = 'chase' | 'cockpit';
export interface Pose { position: Vector3; quaternion: Quaternion }
/** How far a small ball can travel along a unit direction before hitting something, up to `max`. */
export type ClearanceFn = (from: Vector3, dir: Vector3, max: number) => number;

/** Driver's eyes relative to the center of mass (left-hand drive). */
export const EYE = new Vector3(-0.36, 0.63, 0.25);
export const COCKPIT_YAW_LIMIT = 2.5;
const PIVOT_HEIGHT = 0.95;
const MIN_DISTANCE = 0.6;
const G = 9.81;

export class CameraRig {
  mode: ViewMode = 'chase';
  /** Current distance behind the car, after collision. */
  distance: number;

  private yaw = 0;
  private slope = 0;
  private pivotY = 0;
  private stretch = 0;
  private readonly accel = new Vector3();
  private readonly lastVel = new Vector3();
  private readonly head = new Vector3();
  private readonly fwd = new Vector3();
  private readonly dir = new Vector3();
  private readonly pivot = new Vector3();
  private readonly q = new Quaternion();
  private readonly e = new Euler(0, 0, 0, 'YXZ');

  constructor(readonly camera: PerspectiveCamera, private readonly settings: ViewSettings, private readonly clearance: ClearanceFn) {
    this.distance = settings.chaseDistance;
  }

  toggle(car: Pose) {
    this.mode = this.mode === 'chase' ? 'cockpit' : 'chase';
    this.snap(car);
  }

  /** Hard cut: call after a reset or a view switch, so the camera never flies across the map. */
  snap(car: Pose) {
    this.fwd.set(0, 0, -1).applyQuaternion(car.quaternion);
    this.yaw = Math.atan2(-this.fwd.x, -this.fwd.z);
    this.slope = Math.asin(clamp(this.fwd.y, -1, 1));
    this.pivotY = car.position.y;
    this.stretch = 0;
    this.distance = this.settings.chaseDistance;
    this.accel.set(0, 0, 0);
    this.head.set(0, 0, 0);
    this.lastVel.set(NaN, 0, 0);
  }

  /** Call every physics step. Measuring acceleration here keeps head motion the same at any frame rate. */
  physicsStep(velocity: { x: number; y: number; z: number }, rotation: Quaternion, dt: number) {
    if (Number.isNaN(this.lastVel.x)) this.lastVel.copy(velocity as Vector3);
    const a = this.dir.copy(velocity as Vector3).sub(this.lastVel).divideScalar(dt);
    this.lastVel.copy(velocity as Vector3);
    a.applyQuaternion(this.q.copy(rotation).invert()).clampLength(0, 3 * G);
    this.accel.lerp(a, 1 - Math.exp(-14 * dt));
    // The head lags behind the body: back under power, forward under braking, outward in corners.
    const target = a.set(-this.accel.x * 0.0035, -this.accel.y * 0.0025, -this.accel.z * 0.005).clampLength(0, 0.07);
    this.head.lerp(target, 1 - Math.exp(-9 * dt));
    this.stretch += (clamp(-this.accel.z * 0.045, -0.4, 0.45) - this.stretch) * (1 - Math.exp(-4 * dt));
  }

  /** Call once per frame, after the car's displayed position is set. */
  update(car: Pose, speed: number, look: Look, dt: number) {
    // Outside, nothing gets close to the lens. A larger near limit keeps distant shorelines from flickering.
    const near = this.mode === 'cockpit' ? 0.1 : 0.3;
    if (this.camera.near !== near) { this.camera.near = near; this.camera.updateProjectionMatrix(); }
    if (this.mode === 'cockpit') this.cockpit(car, look);
    else this.chase(car, speed, look, dt);
    const s = Math.min(1, Math.abs(speed) / 60);
    const base = this.mode === 'cockpit' ? this.settings.cockpitFov : this.settings.chaseFov + s * 12;
    // Tall, narrow windows need a taller view, or the car fills the screen.
    const fov = Math.min(95, base * Math.max(1, 1.2 / this.camera.aspect));
    if (Math.abs(fov - this.camera.fov) > 0.01) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
  }

  private cockpit(car: Pose, look: Look) {
    const cam = this.camera;
    cam.position.copy(EYE).addScaledVector(this.head, this.settings.headMotion);
    // Turning the head swings the eyes toward that side a little, as leaning to look does.
    cam.position.x -= Math.sin(clamp(look.yaw, -1.5, 1.5)) * 0.06;
    cam.position.applyQuaternion(car.quaternion).add(car.position);
    this.e.set(look.pitch - 0.07, look.yaw, 0);
    cam.quaternion.copy(car.quaternion).multiply(this.q.setFromEuler(this.e));
  }

  private chase(car: Pose, speed: number, look: Look, dt: number) {
    this.fwd.set(0, 0, -1).applyQuaternion(car.quaternion);
    const heading = Math.atan2(-this.fwd.x, -this.fwd.z);
    const diff = Math.atan2(Math.sin(heading - this.yaw), Math.cos(heading - this.yaw));
    this.yaw += diff * (1 - Math.exp(-5 * dt)); // lags slightly, so slides are visible
    this.slope += (Math.asin(clamp(this.fwd.y, -1, 1)) - this.slope) * (1 - Math.exp(-4 * dt));
    this.pivotY += (car.position.y - this.pivotY) * (1 - Math.exp(-14 * dt)); // soaks up small bumps

    const yaw = this.yaw + look.yaw;
    const pitch = clamp(-0.13 + this.slope * Math.cos(look.yaw) + look.pitch, -1.35, 0.5);
    this.dir.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    this.pivot.set(car.position.x, this.pivotY + PIVOT_HEIGHT, car.position.z);

    const wanted = this.settings.chaseDistance + Math.min(1, Math.abs(speed) / 60) * 0.7 + this.stretch;
    const free = Math.max(MIN_DISTANCE, this.clearance(this.pivot, this.fwd.copy(this.dir).negate(), wanted));
    // Pull in at once so the view never enters a cliff; ease back out so it doesn't pop.
    this.distance = free < this.distance ? free : this.distance + (free - this.distance) * (1 - Math.exp(-3.5 * dt));

    this.camera.position.copy(this.pivot).addScaledVector(this.dir, -this.distance);
    this.camera.quaternion.setFromEuler(this.e.set(pitch, yaw, 0));
  }
}
