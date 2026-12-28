import type { WebGLRenderer } from 'three';
import type { Vehicle } from '../vehicle/vehicle';

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;

export class Hud {
  private speed = $('#speed b');
  private gear = $('#gear');
  private rpm = $('#rpm i');
  private stats = $('#stats');
  private lamps = { abs: $('[data-lamp=abs]'), tc: $('[data-lamp=tc]'), esc: $('[data-lamp=esc]') };
  private frames: number[] = [];
  private lastStats = 0;

  update(car: Vehicle) {
    this.speed.textContent = String(Math.round(Math.abs(car.speed) * 2.23694));
    const g = car.drivetrain.gear;
    this.gear.textContent = g < 0 ? 'R' : String(g);
    const f = Math.min(1, car.drivetrain.rpm / car.cfg.redlineRpm);
    this.rpm.style.transform = `scaleX(${f})`;
    this.rpm.classList.toggle('high', f > 0.93);
    this.lamps.abs.classList.toggle('on', car.absActive);
    this.lamps.tc.classList.toggle('on', car.tcActive);
    this.lamps.esc.classList.toggle('on', car.escActive);
  }

  /** `cpuMs` is our own work per frame; fps alone hides how much headroom is left. */
  frame(now: number, frameMs: number, cpuMs: number, renderer: WebGLRenderer) {
    this.frames.push(frameMs);
    if (now - this.lastStats < 500) return;
    this.lastStats = now;
    const sorted = [...this.frames].sort((a, b) => a - b);
    const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length;
    const { calls, triangles } = renderer.info.render;
    this.stats.textContent =
      `${(1000 / avg).toFixed(0)} fps  worst ${sorted[sorted.length - 1].toFixed(1)} ms\n` +
      `cpu ${cpuMs.toFixed(1)} ms\n${calls} draws  ${(triangles / 1000).toFixed(1)}k tris`;
    this.frames.length = 0;
  }
}
