import {
  BoxGeometry, CanvasTexture, CircleGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, SRGBColorSpace, TorusGeometry, Vector3,
} from 'three';
import type { Vehicle } from '../vehicle/vehicle';

const EYE_X = -0.36;
const STEERING_RATIO = 13;
const MAX_MPH = 180;
const SWEEP = (270 * Math.PI) / 180;

/** Placeholder cockpit: dash, working gauges and a turning wheel, sized like the final interior. */
export class Interior {
  readonly root = new Group();
  private readonly wheel = new Group();
  private readonly speedo: Group;
  private readonly tacho: Group;
  private readonly gearCanvas = document.createElement('canvas');
  private readonly gearTexture: CanvasTexture;
  private shownGear = '';

  constructor(private readonly car: Vehicle) {
    this.root.name = 'interior';
    const dark = new MeshStandardMaterial({ color: 0x22262a, roughness: 0.85 });
    const trim = new MeshStandardMaterial({ color: 0x3a3f45, roughness: 0.7 });
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, m = dark) => {
      const mesh = new Mesh(new BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z);
      mesh.receiveShadow = true;
      this.root.add(mesh);
      return mesh;
    };
    box(1.52, 0.1, 0.3, 0, 0.35, -0.62); // dash top
    box(1.52, 0.42, 0.12, 0, 0.1, -0.62, trim);
    box(0.42, 0.02, 0.17, EYE_X, 0.425, -0.5); // hood over the gauges
    box(0.28, 0.3, 0.9, 0, 0.02, -0.1, trim); // center console
    for (const s of [-1, 1]) {
      box(0.06, 0.52, 2.0, s * 0.63, 0.13, 0.3, trim);
      box(0.2, 0.03, 2.0, s * 0.72, 0.385, 0.3); // door card
      box(0.5, 0.14, 0.5, s * 0.36, 0.0, 0.42); // seat
      if (s > 0) box(0.48, 0.62, 0.12, s * 0.36, 0.33, 0.72); // passenger seatback
      this.pillar(new Vector3(s * 0.73, 0.38, -0.78), new Vector3(s * 0.6, 0.83, -0.08), dark);
      this.pillar(new Vector3(s * 0.7, 0.38, 1.35), new Vector3(s * 0.6, 0.83, 0.95), dark);
    }
    box(1.26, 0.04, 1.1, 0, 0.85, 0.44).castShadow = true; // roof
    box(1.5, 0.05, 0.5, 0, 0.36, 1.15); // rear shelf

    // Gauges: static faces, with needles that only rotate. No texture upload per frame.
    const mph = Array.from({ length: 10 }, (_, i) => String(i * 20));
    const maxK = Math.ceil(car.cfg.redlineRpm / 1000) + 1;
    this.maxRpm = maxK * 1000;
    this.speedo = this.gauge(EYE_X - 0.095, mph, 'mph', 1.1);
    this.tacho = this.gauge(EYE_X + 0.095, Array.from({ length: maxK + 1 }, (_, i) => String(i)), '×1000 rpm', car.cfg.redlineRpm / this.maxRpm);

    this.gearCanvas.width = this.gearCanvas.height = 64;
    this.gearTexture = new CanvasTexture(this.gearCanvas);
    this.gearTexture.colorSpace = SRGBColorSpace;
    const gear = new Mesh(new CircleGeometry(0.019, 24), new MeshBasicMaterial({ map: this.gearTexture }));
    gear.position.set(EYE_X, 0.29, -0.42);
    gear.rotation.x = -0.35;
    this.root.add(gear);

    const column = new Group();
    column.position.set(EYE_X, 0.31, -0.27);
    column.rotation.x = -0.4;
    const rim = new Mesh(new TorusGeometry(0.175, 0.014, 12, 48), dark);
    this.wheel.add(rim);
    for (const a of [0, Math.PI, -Math.PI / 2]) {
      const spoke = new Mesh(new BoxGeometry(0.16, 0.032, 0.012), trim);
      spoke.position.set(Math.cos(a) * 0.09, Math.sin(a) * 0.09, 0);
      spoke.rotation.z = a;
      this.wheel.add(spoke);
    }
    const mark = new Mesh(new BoxGeometry(0.02, 0.03, 0.03), new MeshStandardMaterial({ color: 0xc23b2a, roughness: 0.6 }));
    mark.position.y = 0.175; // top marker, so you can see how far the wheel is turned
    this.wheel.add(mark);
    column.add(this.wheel);
    this.root.add(column);
  }

  private readonly maxRpm: number;

  private pillar(a: Vector3, b: Vector3, m: MeshStandardMaterial) {
    const mesh = new Mesh(new BoxGeometry(0.035, 0.05, a.distanceTo(b)), m);
    mesh.position.copy(a).lerp(b, 0.5);
    mesh.lookAt(b);
    this.root.add(mesh);
  }

  /** @param redFrom fraction of the scale where the red zone starts (over 1 = none) */
  private gauge(x: number, labels: string[], unit: string, redFrom: number) {
    const px = 512, c = px / 2;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#0b0e10';
    g.fillRect(0, 0, px, px);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const minor = (labels.length - 1) * 2;
    for (let i = 0; i <= minor; i++) {
      const f = i / minor;
      const a = Math.PI * 0.75 + f * SWEEP;
      const major = i % 2 === 0;
      g.strokeStyle = g.fillStyle = f >= redFrom ? '#ff5038' : '#e8ecee';
      g.lineWidth = major ? 8 : 4;
      g.beginPath();
      g.moveTo(c + Math.cos(a) * 240, c + Math.sin(a) * 240);
      g.lineTo(c + Math.cos(a) * (major ? 208 : 222), c + Math.sin(a) * (major ? 208 : 222));
      g.stroke();
      if (major) {
        g.font = '600 40px system-ui, sans-serif';
        g.fillText(labels[i / 2], c + Math.cos(a) * 168, c + Math.sin(a) * 168);
      }
    }
    g.fillStyle = '#aab2b8';
    g.font = '30px system-ui, sans-serif';
    g.fillText(unit, c, c + 120);
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = 4;

    const group = new Group();
    group.position.set(x, 0.33, -0.44);
    group.rotation.x = -0.35;
    group.add(new Mesh(new CircleGeometry(0.08, 48), new MeshBasicMaterial({ map })));
    const needle = new Group();
    const arm = new Mesh(new BoxGeometry(0.062, 0.003, 0.002), new MeshBasicMaterial({ color: 0xff6a3c }));
    arm.position.x = 0.027;
    needle.add(arm);
    needle.position.z = 0.004;
    group.add(needle);
    this.root.add(group);
    return needle;
  }

  update(steerAngle: number) {
    this.wheel.rotation.z = steerAngle * STEERING_RATIO;
    const angle = (f: number) => -Math.PI * 0.75 - Math.min(1, Math.max(0, f)) * SWEEP;
    this.speedo.rotation.z = angle((Math.abs(this.car.speed) * 2.23694) / MAX_MPH);
    this.tacho.rotation.z = angle(this.car.drivetrain.rpm / this.maxRpm);
    const gear = this.car.drivetrain.gear < 0 ? 'R' : String(this.car.drivetrain.gear);
    if (gear === this.shownGear) return;
    this.shownGear = gear;
    const g = this.gearCanvas.getContext('2d')!;
    g.fillStyle = '#0b0e10';
    g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#fff';
    g.font = '700 44px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(gear, 32, 35);
    this.gearTexture.needsUpdate = true;
  }
}
