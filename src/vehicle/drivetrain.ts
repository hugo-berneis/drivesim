import { clamp, lerp } from '../core/math';
import type { CarConfig } from './carConfig';

const TO_RPM = 60 / (2 * Math.PI);

/** Share of peak torque by fraction of redline. */
const TORQUE_CURVE: [number, number][] = [
  [0, 0.5], [0.12, 0.62], [0.25, 0.8], [0.4, 0.94], [0.6, 1], [0.75, 0.97], [0.9, 0.87], [1, 0.74],
];

export function torqueFraction(rpmFraction: number): number {
  const x = clamp(rpmFraction, 0, 1);
  for (let i = 1; i < TORQUE_CURVE.length; i++) {
    const [x1, y1] = TORQUE_CURVE[i];
    const [x0, y0] = TORQUE_CURVE[i - 1];
    if (x <= x1) return lerp(y0, y1, (x - x0) / (x1 - x0));
  }
  return TORQUE_CURVE[TORQUE_CURVE.length - 1][1];
}

export class Drivetrain {
  /** -1 = reverse, 1.. = forward gears */
  gear = 1;
  rpm: number;
  private shiftTimer = 0;
  private cooldown = 0;

  constructor(private readonly cfg: CarConfig) { this.rpm = cfg.idleRpm; }

  get ratio() { return this.ratioOf(this.gear); }
  get shifting() { return this.shiftTimer > 0; }

  private ratioOf(gear: number) {
    return (gear < 0 ? -this.cfg.reverseGear : this.cfg.gears[gear - 1]) * this.cfg.finalDrive;
  }

  reset() { this.gear = 1; this.rpm = this.cfg.idleRpm; this.shiftTimer = this.cooldown = 0; }

  setGear(gear: number) {
    if (gear === this.gear) return;
    this.gear = gear;
    this.shiftTimer = this.cfg.shiftTime;
    this.cooldown = 0.6;
  }

  /**
   * Total torque at the driven axle. `pedal` is what the driver asks for and decides the gear;
   * `cut` (0..1) is how much the assists remove, which must not look like lifting off.
   `groundSpeed` picks gears, so wheelspin can't cause a shift.
   */
  update(dt: number, pedal: number, wheelOmega: number, groundSpeed: number, cut = 0): number {
    const c = this.cfg;
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.gear > 0 && this.cooldown === 0) this.autoShift(pedal, groundSpeed);
    const throttle = pedal * (1 - cut);

    const locked = Math.max(0, wheelOmega * this.ratio * TO_RPM);
    // Pulling away, the clutch slips and lets the engine rev above the wheels.
    const launch = Math.abs(this.gear) === 1 ? lerp(c.idleRpm, c.launchRpm, throttle) : c.idleRpm;
    const target = Math.min(c.redlineRpm * 1.03, Math.max(locked, launch));
    this.rpm += (target - this.rpm) * Math.min(1, dt * 18);
    if (this.shifting) return 0;

    const power = locked >= c.redlineRpm ? 0 : c.peakTorque * torqueFraction(Math.max(locked, launch) / c.redlineRpm) * throttle;
    const drag = locked > c.idleRpm ? c.engineBraking * (locked / c.redlineRpm) * (1 - throttle) : 0;
    return (power * c.driveEfficiency - drag) * this.ratio;
  }

  private autoShift(throttle: number, speed: number) {
    const c = this.cfg;
    const rpmIn = (g: number) => (Math.max(0, speed) / c.wheelRadius) * this.ratioOf(g) * TO_RPM;
    const up = lerp(0.36, 0.94, throttle) * c.redlineRpm;
    const down = lerp(0.18, 0.5, throttle) * c.redlineRpm;
    if (this.gear < c.gears.length && rpmIn(this.gear) > up) this.setGear(this.gear + 1);
    // The second check stops it hunting back and forth between two gears.
    else if (this.gear > 1 && rpmIn(this.gear) < down && rpmIn(this.gear - 1) < up * 0.88) this.setGear(this.gear - 1);
  }
}
