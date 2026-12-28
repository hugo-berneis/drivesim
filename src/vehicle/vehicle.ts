import type RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { approach, clamp } from '../core/math';
import type { DriveInput } from '../core/input';
import type { CarConfig } from './carConfig';
import { Drivetrain } from './drivetrain';
import { tireForce } from './tire';

/** Collision group bit for the car body. */
export const CAR_GROUP = 0x0001;
/** `drag` is rolling resistance as a share of load. */
export interface Surface { grip: number; drag: number }
export const ROAD: Surface = { grip: 1, drag: 0 };
const G = 9.81;
const BUMP_START = 0.19; // compression (m) where the bump stop begins
const BUMP_RATE = 220_000;

/** Axes: -Z forward, +X right, +Y up. The body origin is the center of mass. */
export interface Wheel {
  front: boolean;
  side: -1 | 1; // -1 left, 1 right
  mount: Vector3;
  /** spin speed, rad/s, positive rolling forward */
  omega: number;
  spin: number;
  steer: number;
  /** distance from mount down to the hub */
  length: number;
  compression: number;
  load: number;
  grounded: boolean;
  slipRatio: number;
  slipAngle: number;
  rho: number;
  absRelease: number;
  surface: Surface;
}

interface Contact { point: Vector3; forward: Vector3; right: Vector3; normal: Vector3; vx: number; vy: number }

export class Vehicle {
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  readonly wheels: Wheel[];
  readonly drivetrain: Drivetrain;
  /** forward speed, m/s */
  speed = 0;
  absActive = false;
  tcActive = false;
  escActive = false;
  /** Set by the map: what a ground collider feels like to the tires. */
  surfaceOf: (collider: number) => Surface = () => ROAD;

  /** Road-wheel angle in radians, positive left. */
  steerAngle = 0;
  private tcCut = 0;
  private reverseHold = 0;
  private readonly anchor = new Vector3();
  private parked = false;
  private readonly ray: RAPIER.Ray;
  private readonly q = new Quaternion();
  private readonly pos = new Vector3();
  private readonly vel = new Vector3();
  private readonly ang = new Vector3();
  private readonly up = new Vector3();
  private readonly fwd = new Vector3();

  constructor(private readonly R: typeof RAPIER, private readonly world: RAPIER.World, readonly cfg: CarConfig, spawn = new Vector3()) {
    this.drivetrain = new Drivetrain(cfg);
    this.ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this.body = world.createRigidBody(
      R.RigidBodyDesc.dynamic().setTranslation(spawn.x, spawn.y + cfg.comHeight, spawn.z).setCanSleep(false).setCcdEnabled(true),
    );
    // Mass is set explicitly below, so the collision box has none of its own.
    this.collider = world.createCollider(
      R.ColliderDesc.cuboid(0.9, 0.42, 2.2).setTranslation(0, 0.13, 0).setDensity(0).setFriction(0.35).setRestitution(0.1)
        .setCollisionGroups((CAR_GROUP << 16) | 0xffff), this.body,
    );
    this.wheels = ([[true, -1], [true, 1], [false, -1], [false, 1]] as const).map(([front, side]) => ({
      front, side, mount: new Vector3(), omega: 0, spin: 0, steer: 0, length: cfg.suspensionLength, compression: 0,
      load: 0, grounded: false, slipRatio: 0, slipAngle: 0, rho: 0, absRelease: 0, surface: ROAD,
    }));
    this.applyConfig();
  }

  /** Call after changing mass or dimensions in the tuning panel. */
  applyConfig() {
    const c = this.cfg;
    const m = c.mass;
    this.body.setAdditionalMassProperties(m, { x: 0, y: 0, z: 0 }, { x: m * 1.5, y: m * 1.65, z: m * 0.38 }, { x: 0, y: 0, z: 0, w: 1 }, true);
    for (const w of this.wheels) {
      const share = w.front ? c.frontWeight : 1 - c.frontWeight;
      const sag = (m * G * share) / 2 / (w.front ? c.springFront : c.springRear);
      // Mounts are placed so the car settles at comHeight.
      w.mount.set((w.side * c.track) / 2, -c.comHeight + c.wheelRadius + c.suspensionLength - sag,
        w.front ? -c.wheelbase * (1 - c.frontWeight) : c.wheelbase * c.frontWeight);
    }
  }

  reset(position: Vector3, heading = 0) {
    this.body.setTranslation({ x: position.x, y: position.y + this.cfg.comHeight + 0.05, z: position.z }, true);
    this.q.setFromAxisAngle(new Vector3(0, 1, 0), heading);
    this.body.setRotation(this.q, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const w of this.wheels) { w.omega = 0; w.absRelease = 0; }
    this.body.resetForces(true);
    this.body.resetTorques(true);
    this.steerAngle = this.tcCut = this.reverseHold = 0;
    this.parked = false;
    this.drivetrain.reset();
  }

  /** Applies one step of forces. Call right before world.step(). */
  step(input: DriveInput, dt: number) {
    const c = this.cfg;
    // Forces, not impulses: Rapier then spreads them across its substeps the same way it does gravity.
    this.body.resetForces(true);
    this.body.resetTorques(true);
    this.q.copy(this.body.rotation() as Quaternion);
    this.pos.copy(this.body.translation() as Vector3);
    this.vel.copy(this.body.linvel() as Vector3);
    this.ang.copy(this.body.angvel() as Vector3);
    this.up.set(0, 1, 0).applyQuaternion(this.q);
    this.fwd.set(0, 0, -1).applyQuaternion(this.q);
    this.speed = this.vel.dot(this.fwd);

    const { throttle, brake } = this.pedals(input, dt);
    this.updateSteering(input.steer, dt);
    const contacts = this.wheels.map((w) => this.suspension(w));
    this.antiRoll();

    const esc = this.stability(input, contacts);
    this.escActive = esc !== null;

    const rear = this.wheels.filter((w) => !w.front);
    const wheelOmega = (rear[0].omega + rear[1].omega) / 2;
    this.updateTractionControl(rear, throttle, dt);
    const axleTorque = this.drivetrain.update(dt, throttle, wheelOmega, this.speed, 1 - (1 - this.tcCut) * (esc === null ? 1 : 0.4));
    // The engine's own inertia is felt at the wheels, multiplied by gearing squared.
    const geared = this.drivetrain.shifting ? 0 : (c.engineInertia * this.drivetrain.ratio ** 2) / 2;
    const diff = c.diffLock * (rear[1].omega - rear[0].omega);

    this.absActive = false;
    this.wheels.forEach((w, i) => {
      const contact = contacts[i];
      const drive = w.front ? 0 : axleTorque / 2 - w.side * diff;
      let brakeTorque = brake * (w.front ? c.brakeTorqueFront : c.brakeTorqueRear);
      brakeTorque *= 1 - this.updateAbs(w, brake, dt);
      if (!w.front) brakeTorque += input.handbrake * c.handbrakeTorque;
      if (esc === i) brakeTorque += 1500;
      this.spinAndPush(w, contact, drive, brakeTorque, c.wheelInertia + (w.front ? 0 : geared), dt);
    });

    this.holdOnHill(throttle);

    // Air resistance, at the center of mass.
    const drag = -0.5 * 1.2 * c.dragArea * this.vel.length();
    this.body.addForce(this.vel.clone().multiplyScalar(drag), true);
  }

  /** Stops a parked car from creeping downhill. The tire model alone lets it slide a little. */
  private holdOnHill(throttle: number) {
    const grounded = this.wheels.filter((w) => w.grounded).length >= 3;
    if (throttle > 0.02 || !grounded || this.vel.length() > (this.parked ? 0.6 : 0.12)) { this.parked = false; return; }
    if (!this.parked) { this.parked = true; this.anchor.copy(this.pos); }
    const m = this.cfg.mass;
    const pull = this.anchor.clone().sub(this.pos).multiplyScalar(m * 60).addScaledVector(this.vel, -m * 12);
    pull.addScaledVector(this.up, -pull.dot(this.up)).clampLength(0, m * G * 0.5); // along the ground only
    this.body.addForce(pull, true);
  }

  /** The brake pedal becomes reverse once the car has been held stopped for a moment. */
  private pedals(input: DriveInput, dt: number) {
    const d = this.drivetrain;
    if (d.gear > 0) {
      const wantsReverse = input.brake > 0.1 && input.throttle < 0.05 && Math.abs(this.speed) < 0.4;
      this.reverseHold = wantsReverse ? this.reverseHold + dt : 0;
      if (this.reverseHold > 0.25) d.setGear(-1);
    } else if (input.throttle > 0.05 && this.speed > -0.4) {
      this.reverseHold = 0;
      d.setGear(1);
    }
    return d.gear > 0 ? { throttle: input.throttle, brake: input.brake } : { throttle: input.brake, brake: input.throttle };
  }

  private updateSteering(steer: number, dt: number) {
    const c = this.cfg;
    const max = (c.maxSteerDeg * Math.PI) / 180;
    let left = max;
    let right = max;
    if (c.steerAssist && this.speed > 5) {
      // Limit steering to roughly what the front tires can use at this speed...
      const useful = Math.atan((c.wheelbase * c.grip * G) / this.speed ** 2) + ((c.peakSlipAngleDeg * Math.PI) / 180) * 0.9;
      // ...but always leave room to steer into a slide.
      const drift = Math.atan2(this.vel.dot(new Vector3(1, 0, 0).applyQuaternion(this.q)), this.speed);
      right = clamp(useful + drift, useful * 0.4, max);
      left = clamp(useful - drift, useful * 0.4, max);
    }
    const target = -(steer > 0 ? steer * right : steer * left);
    this.steerAngle = approach(this.steerAngle, target, ((c.steerSpeedDeg * Math.PI) / 180) * dt);
    // Ackermann: the inner wheel turns tighter because it follows a smaller circle.
    const t = Math.tan(this.steerAngle);
    for (const w of this.wheels) {
      w.steer = w.front ? Math.atan(t / (1 + (w.side * c.track * t) / (2 * c.wheelbase))) : 0;
    }
  }

  private suspension(w: Wheel): Contact | null {
    const c = this.cfg;
    const reach = c.suspensionLength + c.wheelRadius;
    const origin = w.mount.clone().applyQuaternion(this.q).add(this.pos);
    this.ray.origin = origin;
    this.ray.dir = { x: -this.up.x, y: -this.up.y, z: -this.up.z };
    const hit = this.world.castRayAndGetNormal(this.ray, reach, true, this.R.QueryFilterFlags.EXCLUDE_DYNAMIC, undefined, undefined, this.body);
    w.grounded = hit !== null;
    if (!hit) {
      w.compression = w.load = 0;
      w.length = c.suspensionLength;
      return null;
    }
    w.surface = this.surfaceOf(hit.collider.handle);
    w.compression = reach - hit.timeOfImpact;
    w.length = Math.max(0.05, hit.timeOfImpact - c.wheelRadius);
    const normal = new Vector3().copy(hit.normal as Vector3);
    const point = origin.addScaledVector(this.up, -hit.timeOfImpact);
    const v = this.velocityAt(point);
    const closing = -v.dot(this.up);
    const spring = w.front ? c.springFront : c.springRear;
    const damper = w.front ? c.damperFront : c.damperRear;
    w.load = spring * w.compression + damper * closing + BUMP_RATE * Math.max(0, w.compression - BUMP_START);

    const heading = new Vector3(-Math.sin(w.steer), 0, -Math.cos(w.steer)).applyQuaternion(this.q);
    const forward = heading.addScaledVector(normal, -heading.dot(normal)).normalize();
    const right = new Vector3().crossVectors(forward, normal);
    return { point, normal, forward, right, vx: v.dot(forward), vy: v.dot(right) };
  }

  private velocityAt(point: Vector3) {
    return point.clone().sub(this.pos).cross(this.ang).negate().add(this.vel);
  }

  /** Links left and right suspension so the body leans less. */
  private antiRoll() {
    for (const [l, r, rate] of [[0, 1, this.cfg.antiRollFront], [2, 3, this.cfg.antiRollRear]] as const) {
      const [a, b] = [this.wheels[l], this.wheels[r]];
      const f = rate * (a.compression - b.compression);
      if (a.grounded) a.load += f;
      if (b.grounded) b.load -= f;
    }
    for (const w of this.wheels) w.load = Math.max(0, w.load);
  }

  /** Returns the index of the wheel to brake when the car turns more or less than asked, else null. */
  private stability(input: DriveInput, contacts: (Contact | null)[]): number | null {
    const c = this.cfg;
    if (!c.stabilityControl || input.handbrake > 0.1 || this.speed < 7 || contacts.some((x) => !x)) return null;
    const limit = (c.grip * G * 0.95) / this.speed;
    const wanted = clamp((this.speed * Math.tan(this.steerAngle)) / (c.wheelbase + 0.004 * this.speed ** 2), -limit, limit);
    const yaw = this.ang.dot(this.up);
    const error = yaw - wanted;
    if (Math.abs(error) < 0.14) return null;
    const oversteer = Math.sign(error) === Math.sign(yaw) && Math.abs(yaw) > Math.abs(wanted);
    const rightSide = error > 0 ? 1 : 0;
    return (oversteer ? 0 : 2) + rightSide;
  }

  private updateTractionControl(rear: Wheel[], throttle: number, dt: number) {
    const slip = Math.max(...rear.map((w) => (w.grounded ? w.slipRatio * Math.sign(this.drivetrain.gear) : 0)));
    const over = slip / this.cfg.peakSlipRatio - 1;
    const active = this.cfg.tractionControl && throttle > 0.05;
    this.tcCut = active ? clamp(this.tcCut + clamp(over * 6, -2.5, 10) * dt, 0, 0.95) : 0;
    this.tcActive = this.tcCut > 0.05;
  }

  private updateAbs(w: Wheel, brake: number, dt: number) {
    const on = this.cfg.abs && brake > 0.05 && Math.abs(this.speed) > 2 && w.grounded;
    const over = (-w.slipRatio * Math.sign(this.speed)) / this.cfg.peakSlipRatio - 1;
    w.absRelease = on ? clamp(w.absRelease + clamp(over * 10, -5, 18) * dt, 0, 0.95) : 0;
    if (w.absRelease > 0.05) this.absActive = true;
    return w.absRelease;
  }

  private spinAndPush(w: Wheel, k: Contact | null, drive: number, brake: number, inertia: number, dt: number) {
    const c = this.cfg;
    const r = c.wheelRadius;
    let roadTorque = 0;
    let stiffness = 0;
    if (k && w.load > 0) {
      const now = tireForce(c, w.load, k.vx, k.vy, w.omega * r, w.surface.grip);
      roadTorque = now.fx * r;
      const slipSpeed = w.omega * r - k.vx;
      // Tire grip is very stiff, so solve wheel spin implicitly. A plain explicit step would oscillate.
      if (Math.abs(slipSpeed) > 1e-6) stiffness = (now.fx / slipSpeed) * r * r;
      else stiffness = (now.rho < 1e-6 ? tireForce(c, w.load, k.vx, k.vy, k.vx + 1e-3, w.surface.grip).fx / 1e-3 : 0) * r * r;
    }
    const effective = inertia + dt * Math.max(0, stiffness);
    w.omega += (dt * (drive - roadTorque)) / effective;
    // Brakes can stop a wheel but never spin it backwards.
    const resist = brake + (k ? (c.rollingResistance + w.surface.drag) * w.load * r : 0);
    w.omega = approach(w.omega, 0, (resist * dt) / effective);
    w.spin = (w.spin + w.omega * dt) % (Math.PI * 2);

    if (!k || w.load <= 0) { w.slipRatio = w.slipAngle = w.rho = 0; return; }
    const f = tireForce(c, w.load, k.vx, k.vy, w.omega * r, w.surface.grip);
    w.slipRatio = f.slipRatio;
    w.slipAngle = f.slipAngle;
    w.rho = f.rho;
    const force = k.normal.multiplyScalar(w.load).addScaledVector(k.forward, f.fx).addScaledVector(k.right, f.fy);
    this.body.addForceAtPoint(force, k.point, true);
  }
}
