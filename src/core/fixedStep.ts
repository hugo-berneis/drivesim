export const PHYSICS_DT = 1 / 120;

/** Runs the simulation at a fixed rate, whatever the display's frame rate is. */
export class FixedStepper {
  private accumulator = 0;
  constructor(readonly dt = PHYSICS_DT, private readonly maxFrame = 0.1) {}

  /** Returns 0..1: how far the display is between the previous and current physics state. */
  advance(frameSeconds: number, step: (dt: number) => void): number {
    // A long stall drops time instead of forcing a burst of catch-up steps.
    this.accumulator += Math.min(Math.max(frameSeconds, 0), this.maxFrame);
    while (this.accumulator >= this.dt - 1e-9) {
      step(this.dt);
      this.accumulator -= this.dt;
    }
    return Math.max(0, this.accumulator / this.dt);
  }
}
