/** Below this speed (m/s) slip is damped, so a parked car doesn't shiver. */
export const LOW_SPEED = 3;
const NOMINAL_LOAD = 3550;

export interface TireParams {
  grip: number;
  gripFalloff: number;
  loadSensitivity: number;
  peakSlipRatio: number;
  peakSlipAngleDeg: number;
}

/** Normalized grip: rises to 1 at rho = 1 (the limit), then falls as the tire slides. */
export function gripCurve(rho: number, shape: number): number {
  const b = Math.tan(Math.PI / (2 * shape));
  return Math.sin(shape * Math.atan(b * rho));
}

export interface TireForce { fx: number; fy: number; slipRatio: number; slipAngle: number; rho: number }

/**
 * Forces from combined slip. Accelerating or braking uses up grip that cornering needs,
 * because both share one limit.
 * @param vx contact speed along the wheel  @param vy contact speed to the wheel's right
 */
export function tireForce(p: TireParams, load: number, vx: number, vy: number, wheelSpeed: number, surface = 1): TireForce {
  const denom = Math.max(Math.abs(vx), LOW_SPEED);
  const slipRatio = (wheelSpeed - vx) / denom;
  const slipLat = -vy / denom;
  const nx = slipRatio / p.peakSlipRatio;
  const ny = slipLat / Math.tan((p.peakSlipAngleDeg * Math.PI) / 180);
  const rho = Math.hypot(nx, ny);
  if (load <= 0 || rho < 1e-9) return { fx: 0, fy: 0, slipRatio, slipAngle: Math.atan(slipLat), rho };
  // Real tires grip relatively less as load rises, which is why weight transfer costs grip.
  const mu = p.grip * surface * Math.max(0.4, 1 - p.loadSensitivity * (load / NOMINAL_LOAD - 1));
  const f = (mu * load * gripCurve(rho, p.gripFalloff)) / rho;
  return { fx: f * nx, fy: f * ny, slipRatio, slipAngle: Math.atan(slipLat), rho };
}
