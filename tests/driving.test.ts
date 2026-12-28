import { describe, expect, it } from 'vitest';
import { KMH, makeSim, run, upright } from './helpers';

const log = (name: string, v: string) => console.log(`[measure] ${name}: ${v}`);

describe('at rest', () => {
  it('sits still at the designed height without shivering', async () => {
    const sim = await makeSim();
    const y0 = sim.car.body.translation().y;
    let lo = y0, hi = y0;
    run(sim, {}, 3, () => { const y = sim.car.body.translation().y; lo = Math.min(lo, y); hi = Math.max(hi, y); return false; });
    expect(hi - lo).toBeLessThan(0.001);
    expect(y0).toBeCloseTo(sim.car.cfg.comHeight, 1);
    expect(Math.hypot(...Object.values(sim.car.body.linvel()) as number[])).toBeLessThan(0.01);
    const total = sim.car.wheels.reduce((s, w) => s + w.load, 0);
    expect(total / (sim.car.cfg.mass * 9.81)).toBeCloseTo(1, 1);
  });
});

describe('performance figures', () => {
  it('accelerates 0-100 km/h like a quick road coupe', async () => {
    const sim = await makeSim();
    const t = run(sim, { throttle: 1 }, 20, () => sim.car.speed >= 100 * KMH);
    log('0-100 km/h', `${t.toFixed(2)} s, gear ${sim.car.drivetrain.gear}`);
    expect(t).toBeGreaterThan(4.2); expect(t).toBeLessThan(7);
    expect(Math.abs(sim.car.body.translation().x)).toBeLessThan(0.5);
    run(sim, { throttle: 1 }, 45);
    log('top speed', `${(sim.car.speed * 3.6).toFixed(0)} km/h, gear ${sim.car.drivetrain.gear}`);
    expect(sim.car.speed).toBeGreaterThan(210 * KMH); expect(sim.car.speed).toBeLessThan(300 * KMH);
  });

  it.each([true, false])('brakes from 100 km/h in a road-car distance (ABS %s)', async (abs) => {
    const sim = await makeSim({ abs });
    run(sim, { throttle: 1 }, 20, () => sim.car.speed >= 100 * KMH);
    const z0 = sim.car.body.translation().z;
    const t = run(sim, { brake: 1 }, 8, () => sim.car.speed < 0.3);
    const d = Math.abs(sim.car.body.translation().z - z0);
    log(`100-0 km/h, ABS ${abs}`, `${d.toFixed(1)} m in ${t.toFixed(2)} s`);
    expect(d).toBeGreaterThan(32); expect(d).toBeLessThan(abs ? 43 : 55);
  });

  it('corners at about 0.9-1.05 g and stays flat and stable', async () => {
    const sim = await makeSim({ stabilityControl: false });
    run(sim, { throttle: 0.6 }, 15, () => sim.car.speed >= 21);
    let sum = 0, n = 0, roll = 1;
    for (let i = 0; i < 8 * 120; i++) {
      const throttle = sim.car.speed < 21 ? 0.5 : 0.05;
      run(sim, { throttle, steer: 1 }, 1 / 120);
      roll = Math.min(roll, upright(sim));
      if (i > 3 * 120) { sum += Math.abs(sim.car.body.angvel().y) * Math.hypot(sim.car.body.linvel().x, sim.car.body.linvel().z); n++; }
    }
    const g = sum / n / 9.81;
    log('cornering grip', `${g.toFixed(2)} g, body lean ${(Math.acos(roll) * 57.3).toFixed(1)} deg`);
    expect(g).toBeGreaterThan(0.85); expect(g).toBeLessThan(1.1);
    expect(roll).toBeGreaterThan(Math.cos(6 / 57.3));
  });
});

describe('control', () => {
  it('turns right for right steering, and left for left', async () => {
    for (const steer of [1, -1]) {
      const sim = await makeSim();
      run(sim, { throttle: 0.3 }, 3);
      run(sim, { throttle: 0.2, steer: steer * 0.5 }, 1.5);
      expect(Math.sign(sim.car.body.translation().x)).toBe(steer);
    }
  });
  it.each([60, 100, 150, 200])('survives full-lock swerves at %d km/h without rolling or spinning', async (kmh) => {
    const sim = await makeSim();
    run(sim, { throttle: 1 }, 40, () => sim.car.speed >= kmh * KMH);
    let minUp = 1, maxDrift = 0;
    for (const steer of [1, -1, 1, -1, 0]) {
      run(sim, { throttle: 0.4, steer }, 0.9, () => {
        minUp = Math.min(minUp, upright(sim));
        const v = sim.car.body.linvel();
        const total = Math.hypot(v.x, v.z);
        if (total > 5) maxDrift = Math.max(maxDrift, Math.acos(Math.min(1, sim.car.speed / total)) * 57.3);
        return false;
      });
    }
    log(`swerve ${kmh} km/h`, `max drift ${maxDrift.toFixed(1)} deg, min upright ${minUp.toFixed(3)}`);
    expect(minUp).toBeGreaterThan(0.97);
    expect(maxDrift).toBeLessThan(35);
  });
  it('slides the rear on the handbrake', async () => {
    const sim = await makeSim();
    run(sim, { throttle: 1 }, 10, () => sim.car.speed >= 60 * KMH);
    run(sim, { steer: 1, handbrake: 1 }, 1);
    expect(Math.abs(sim.car.wheels[2].omega)).toBeLessThan(1);
    expect(Math.abs(sim.car.body.angvel().y)).toBeGreaterThan(0.5);
  });
  it('spins the wheels off the line only with traction control off', async () => {
    const slip = async (tractionControl: boolean) => {
      const sim = await makeSim({ tractionControl });
      let max = 0;
      run(sim, { throttle: 1 }, 2, () => { if (sim.car.speed > 3) max = Math.max(max, sim.car.wheels[2].slipRatio); return false; });
      return max;
    };
    const [on, off] = [await slip(true), await slip(false)];
    log('launch slip', `TC on ${on.toFixed(2)}, off ${off.toFixed(2)}`);
    expect(on).toBeLessThan(off);
  });
  it('holds its gear when assists cut power in a corner', async () => {
    const sim = await makeSim();
    run(sim, { throttle: 1 }, 10, () => sim.car.speed >= 72 * KMH);
    expect(sim.car.drivetrain.gear).toBe(2);
    let cut = false;
    run(sim, { throttle: 1, steer: 1 }, 1, () => { cut ||= sim.car.tcActive || sim.car.escActive; return false; });
    expect(cut).toBe(true);
    expect(sim.car.drivetrain.gear).toBe(2);
  });
  it('stops, then reverses, then drives forward again', async () => {
    const sim = await makeSim();
    run(sim, { throttle: 0.5 }, 2);
    run(sim, { brake: 1 }, 5);
    expect(sim.car.drivetrain.gear).toBe(-1);
    expect(sim.car.speed).toBeLessThan(-2);
    run(sim, { throttle: 1 }, 5);
    expect(sim.car.drivetrain.gear).toBeGreaterThan(0);
    expect(sim.car.speed).toBeGreaterThan(5);
  });
});
