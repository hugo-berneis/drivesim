import { clamp } from '../core/math';

/** Head or orbit direction relative to straight ahead, in radians. +yaw is left, +pitch is up. */
export interface Look { yaw: number; pitch: number }

export interface LookSource {
  isDown(code: string): boolean;
  /** Right stick, -1..1, or zeros. */
  lookStick(): { x: number; y: number };
}

const RECENTER_DELAY = 1.2;

/** Combines mouse drag, Q/E/B keys and the right stick. Drifts back to center once you drive on. */
export class LookControl {
  readonly value: Look = { yaw: 0, pitch: 0 };
  private drag: Look = { yaw: 0, pitch: 0 };
  private held: Look = { yaw: 0, pitch: 0 };
  private dragging = false;
  private idle = 0;

  constructor(private readonly source: LookSource, element?: HTMLElement) {
    if (!element) return;
    element.style.touchAction = 'none';
    element.addEventListener('pointerdown', (e) => { this.dragging = true; element.setPointerCapture(e.pointerId); });
    element.addEventListener('pointermove', (e) => { if (this.dragging) this.dragBy(e.movementX, e.movementY); });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) element.addEventListener(type, () => { this.dragging = false; });
  }

  sensitivity = 1;
  invert = false;

  dragBy(dx: number, dy: number) {
    const k = 0.004 * this.sensitivity;
    this.drag.yaw -= dx * k;
    this.drag.pitch = clamp(this.drag.pitch - dy * k * (this.invert ? -1 : 1), -1.2, 1.2);
    this.idle = 0;
  }

  reset() { this.drag = { yaw: 0, pitch: 0 }; this.held = { yaw: 0, pitch: 0 }; this.value.yaw = this.value.pitch = 0; }

  /** @param limitYaw how far the head can turn; the outside view has no limit */
  update(dt: number, speed: number, limitYaw: number) {
    this.idle += dt;
    if (!this.dragging && this.idle > RECENTER_DELAY && Math.abs(speed) > 2) {
      this.drag.yaw = Math.atan2(Math.sin(this.drag.yaw), Math.cos(this.drag.yaw)); // return the short way round
      const k = Math.exp(-3 * dt);
      this.drag.yaw *= k;
      this.drag.pitch *= k;
    }
    if (limitYaw < Math.PI) this.drag.yaw = clamp(this.drag.yaw, -limitYaw, limitYaw);

    const stick = this.source.lookStick();
    const side = (this.source.isDown('KeyQ') ? 1 : 0) - (this.source.isDown('KeyE') ? 1 : 0);
    const back = this.source.isDown('KeyB');
    const targetYaw = back ? Math.min(Math.PI, limitYaw) : side * 1.25 - stick.x * 1.9;
    const targetPitch = -stick.y * 0.7 * (this.invert ? -1 : 1);
    const t = 1 - Math.exp(-11 * dt);
    this.held.yaw += (targetYaw - this.held.yaw) * t;
    this.held.pitch += (targetPitch - this.held.pitch) * t;

    const yaw = this.drag.yaw + this.held.yaw;
    this.value.yaw = limitYaw < Math.PI ? clamp(yaw, -limitYaw, limitYaw) : yaw;
    this.value.pitch = clamp(this.drag.pitch + this.held.pitch, -1.2, 1.2);
  }
}
