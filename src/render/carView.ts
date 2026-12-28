import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, Object3D, Quaternion, Vector3 } from 'three';
import type { ViewMode } from '../camera/cameraRig';
import type { Vehicle } from '../vehicle/vehicle';
import { Interior } from './interior';
import { Mirrors } from './mirrors';

/** Placeholder car. The real model later swaps in using these same names and origins. */
export class CarView {
  readonly root = new Group();
  private readonly hubs: { hub: Object3D; wheel: Object3D }[];
  private readonly brakeMat = new MeshStandardMaterial({ color: 0x5a0a0a, emissive: 0xff1a0a, emissiveIntensity: 0 });
  readonly mirrors = new Mirrors();
  private readonly interior: Interior;
  private readonly cabin: Object3D;
  private prev = snapshot();
  private curr = snapshot();

  constructor(private readonly car: Vehicle) {
    const paint = new MeshStandardMaterial({ color: 0x2f6f9f, roughness: 0.35, metalness: 0.2 });
    const glass = new MeshStandardMaterial({ color: 0x10161b, roughness: 0.1 });
    const lamp = new MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2d0, emissiveIntensity: 0.6 });
    const box = (name: string, w: number, h: number, d: number, x: number, y: number, z: number, m: MeshStandardMaterial) => {
      const mesh = new Mesh(new BoxGeometry(w, h, d), m);
      mesh.name = name;
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      this.root.add(mesh);
      return mesh;
    };
    this.root.name = 'car';
    // Leaves a gap over the wheels so suspension movement is visible.
    // The middle is hollow, so the driver sits inside instead of in a solid block.
    box('nose', 1.32, 0.42, 1.5, 0, 0.02, -1.45, paint);
    box('floor', 1.32, 0.08, 2.0, 0, -0.13, 0.3, paint);
    box('boot', 1.32, 0.42, 0.9, 0, 0.02, 1.75, paint);
    box('hood', 1.8, 0.16, 1.5, 0, 0.28, -1.45, paint);
    box('deck', 1.8, 0.2, 0.9, 0, 0.3, 1.75, paint);
    for (const s of [-1, 1]) {
      box('door', 0.08, 0.2, 2.0, s * 0.86, 0.3, 0.3, paint);
      box('sill', 0.08, 0.35, 1.6, s * 0.7, 0.03, 0.05, paint);
    }
    this.cabin = box('cabin', 1.45, 0.42, 1.9, 0, 0.6, 0.35, glass);
    for (const s of [-1, 1]) {
      box('headlight', 0.36, 0.1, 0.04, s * 0.62, 0.3, -2.21, lamp);
      box('taillight', 0.4, 0.1, 0.04, s * 0.62, 0.3, 2.21, this.brakeMat);
    }

    const tire = new MeshStandardMaterial({ color: 0x17181a, roughness: 0.9 });
    const rim = new MeshStandardMaterial({ color: 0xc4c8cc, roughness: 0.4, metalness: 0.7 });
    const r = car.cfg.wheelRadius;
    this.hubs = car.wheels.map((w, i) => {
      const hub = new Object3D();
      hub.name = `hub_${['FL', 'FR', 'RL', 'RR'][i]}`;
      const wheel = new Group();
      const t = new Mesh(new CylinderGeometry(r, r, 0.23, 32).rotateZ(Math.PI / 2), tire);
      t.castShadow = true;
      wheel.add(t);
      // A cross on the outer face makes spin and lock-up readable.
      for (const a of [0, Math.PI / 2]) {
        const spoke = new Mesh(new BoxGeometry(0.02, r * 1.4, 0.07), rim);
        spoke.position.x = w.side * 0.115;
        spoke.rotation.x = a;
        wheel.add(spoke);
      }
      hub.add(wheel);
      this.root.add(hub);
      return { hub, wheel };
    });
    this.interior = new Interior(car);
    this.root.add(this.interior.root, this.mirrors.root);
    this.setView('chase', true);
    this.teleport();
  }

  /** The cabin is a solid block from outside and a full interior from the driver's seat. */
  setView(mode: ViewMode, mirrors: boolean) {
    const inside = mode === 'cockpit';
    this.cabin.visible = !inside;
    this.interior.root.visible = inside;
    this.mirrors.root.visible = inside && mirrors;
  }

  /** Call after every physics step. */
  capture() {
    [this.prev, this.curr] = [this.curr, this.prev];
    const { body, wheels } = this.car;
    this.curr.pos.copy(body.translation() as Vector3);
    this.curr.rot.copy(body.rotation() as Quaternion);
    wheels.forEach((w, i) => { this.curr.length[i] = w.length; this.curr.steer[i] = w.steer; });
  }

  /** Call after a reset, so the car doesn't smear across the map. */
  teleport() { this.capture(); this.capture(); }

  /** Blends the last two physics states, so motion is smooth at any refresh rate. */
  render(alpha: number, braking: boolean) {
    const { prev, curr } = this;
    this.root.position.lerpVectors(prev.pos, curr.pos, alpha);
    this.root.quaternion.slerpQuaternions(prev.rot, curr.rot, alpha);
    this.car.wheels.forEach((w, i) => {
      const { hub, wheel } = this.hubs[i];
      const length = prev.length[i] + (curr.length[i] - prev.length[i]) * alpha;
      hub.position.set(w.mount.x, w.mount.y - length, w.mount.z);
      hub.rotation.y = prev.steer[i] + (curr.steer[i] - prev.steer[i]) * alpha;
      wheel.rotation.x = -(w.spin + w.omega * (alpha - 1) / 120);
    });
    if (this.interior.root.visible) this.interior.update(prev.steer[0] + (curr.steer[0] - prev.steer[0]) * alpha);
    this.brakeMat.emissiveIntensity = braking ? 2.5 : 0.15;
  }
}

const snapshot = () => ({ pos: new Vector3(), rot: new Quaternion(), length: [0, 0, 0, 0], steer: [0, 0, 0, 0] });
