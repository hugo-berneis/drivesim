import { approach, clamp } from './math';

export interface DriveInput {
  /** -1 = full left, 1 = full right */
  steer: number;
  throttle: number;
  brake: number;
  handbrake: number;
}

export const neutralInput = (): DriveInput => ({ steer: 0, throttle: 0, brake: 0, handbrake: 0 });

const DRIVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

export class InputManager {
  readonly state = neutralInput();
  private keys = new Set<string>();
  private pressed = new Map<string, () => void>();
  private padHeld = new Set<string>();
  private stick = { x: 0, y: 0 };
  usingGamepad = false;

  constructor(target: Window) {
    target.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.matches?.('input[type=text], input[type=number], input:not([type]), select')) return;
      if (DRIVE_KEYS.has(e.code)) { e.preventDefault(); this.usingGamepad = false; }
      this.keys.add(e.code);
      if (!e.repeat) this.pressed.get(e.code)?.();
    });
    target.addEventListener('keyup', (e) => this.keys.delete(e.code));
    // Without this, a key released while the window is unfocused stays stuck down.
    target.addEventListener('blur', () => this.keys.clear());
  }

  isDown(code: string) { return this.keys.has(code); }
  lookStick() { return this.stick; }

  onPress(code: string, fn: () => void) { this.pressed.set(code, fn); }

  /** Call once per physics step, so key smoothing is independent of frame rate. */
  update(dt: number, speed: number) {
    const pad = this.readGamepad();
    if (pad) { Object.assign(this.state, pad); return; }

    const down = (...codes: string[]) => (codes.some((c) => this.keys.has(c)) ? 1 : 0);
    const steer = down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft');
    const s = this.state;
    // Keys are on/off, so ramp them. Hands turn the wheel less quickly at speed.
    const turnIn = clamp(4.5 - Math.abs(speed) * 0.05, 2.2, 4.5);
    const returning = steer === 0 || Math.sign(steer) !== Math.sign(s.steer);
    s.steer = approach(s.steer, steer, (returning ? 6 : turnIn) * dt);
    s.throttle = ramp(s.throttle, down('KeyW', 'ArrowUp'), 4, 8, dt);
    s.brake = ramp(s.brake, down('KeyS', 'ArrowDown'), 5, 10, dt);
    s.handbrake = down('Space');
  }

  private readGamepad(): DriveInput | null {
    const pad = navigator.getGamepads?.().find((p) => p?.connected && p.mapping === 'standard');
    if (!pad) { this.usingGamepad = false; this.stick.x = this.stick.y = 0; return null; }
    const raw = pad.axes[0] ?? 0;
    const throttle = pad.buttons[7]?.value ?? 0;
    const brake = pad.buttons[6]?.value ?? 0;
    const handbrake = pad.buttons[0]?.value ?? 0;
    const dead = 0.1;
    const mag = Math.max(0, (Math.abs(raw) - dead) / (1 - dead));
    const axis = (i: number) => { const v = pad.axes[i] ?? 0; return Math.abs(v) < 0.15 ? 0 : v; };
    this.stick.x = axis(2);
    this.stick.y = axis(3);
    // Y / triangle switches view, Back / share resets.
    for (const [button, code] of [[3, 'KeyC'], [8, 'KeyR']] as const) {
      if (!pad.buttons[button]?.pressed) this.padHeld.delete(code);
      else if (!this.padHeld.has(code)) { this.padHeld.add(code); this.pressed.get(code)?.(); }
    }
    if (mag > 0 || throttle > 0.05 || brake > 0.05 || handbrake > 0) this.usingGamepad = true;
    if (!this.usingGamepad) return null;
    return { steer: Math.sign(raw) * mag ** 1.5, throttle, brake, handbrake };
  }
}

const ramp = (v: number, target: number, up: number, downRate: number, dt: number) =>
  approach(v, target, (target > v ? up : downRate) * dt);
