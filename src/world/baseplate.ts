import RAPIER from '@dimforge/rapier3d-compat';
import {
  BoxGeometry, CanvasTexture, ConeGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry,
  Quaternion, RepeatWrapping, RingGeometry, SRGBColorSpace, Vector3,
} from 'three';

import type { GameMap } from './gameMap';
import { CAR_GROUP, ROAD, type Vehicle } from '../vehicle/vehicle';

const SIZE = 1000;
// Cones touch everything except the car. Real ones squash; rigid ones wedge underneath and launch it.
const CONE_GROUPS = (0x0002 << 16) | (0xffff & ~CAR_GROUP);
const START = { position: new Vector3(0, 0, 420), heading: 0 };

/** Flat 1 km test plate: 1 m grid, drag strip, slalom, skidpad, speed bumps and ramps. */
export function createBaseplate(world: RAPIER.World, anisotropy: number): GameMap {
  const group = new Group();
  const plane = (w: number, d: number, m: MeshStandardMaterial, y: number, x = 0, z = 0) => {
    const mesh = new Mesh(new PlaneGeometry(w, d).rotateX(-Math.PI / 2), m);
    mesh.position.set(x, y, z);
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  plane(12000, 12000, new MeshStandardMaterial({ color: 0x5d6256, roughness: 1 }), -0.25);
  plane(SIZE, SIZE, new MeshStandardMaterial({ map: gridTexture(anisotropy), roughness: 0.95 }), 0);

  const paint = new MeshStandardMaterial({ color: 0xe8e6dc, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  // Drag strip: edge lines, plus a cross line and post every 100 m from the start.
  for (const x of [-6, 6]) plane(0.2, 860, paint, 0.012, x, -10);
  const post = new MeshStandardMaterial({ color: 0xd8472b, roughness: 0.6 });
  for (let i = 0; i <= 8; i++) {
    plane(12, 0.5, paint, 0.012, 0, 410 - i * 100);
    for (const x of [-8, 8]) {
      const m = new Mesh(new BoxGeometry(0.2, 2, 0.2), post);
      m.position.set(x, 1, 410 - i * 100);
      m.castShadow = true;
      group.add(m);
    }
  }
  // Skidpad: 50 m radius circle for judging cornering balance.
  const ring = new Mesh(new RingGeometry(49.8, 50.2, 160).rotateX(-Math.PI / 2), paint);
  ring.position.set(150, 0.012, 150);
  group.add(ring);

  const solid = new MeshStandardMaterial({ color: 0xb9a13c, roughness: 0.8 });
  const block = (w: number, h: number, d: number, x: number, y: number, z: number, pitch = 0) => {
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch);
    const mesh = new Mesh(new BoxGeometry(w, h, d), solid);
    mesh.position.set(x, y, z);
    mesh.quaternion.copy(q);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2).setTranslation(x, y, z).setRotation(q));
  };
  // Sharp 15 cm bumps, then a ramp up, a flat top and a ramp down.
  for (let i = 0; i < 6; i++) block(8, 0.4, 0.4 * Math.SQRT1_2 * 2, -40, -0.19, 300 - i * 12, Math.PI / 4);
  const a = Math.atan2(2, 16);
  block(8, 0.5, Math.hypot(16, 2), -40, 1 - 0.25 * Math.cos(a), 150, a);
  block(8, 0.5, 14, -40, 1.75, 135);
  block(8, 0.5, Math.hypot(16, 2), -40, 1 - 0.25 * Math.cos(a), 120, -a);

  // Camera test: a narrow alley, then a low tunnel.
  for (const x of [-94, -86]) block(1, 4, 60, x, 2, 330);
  for (const x of [-94, -86]) block(1, 3.2, 40, x, 1.6, 260);
  block(9, 0.4, 40, -90, 3.4, 260);

  // Slalom cones, light enough to knock over.
  const cones: RAPIER.RigidBody[] = [];
  const home: Vector3[] = [];
  for (let i = 0; i < 16; i++) home.push(new Vector3(40, 0.35, 360 - i * 18));
  for (const p of home) {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z).setAngularDamping(0.8));
    world.createCollider(RAPIER.ColliderDesc.cone(0.35, 0.2).setMass(2).setFriction(0.8).setCollisionGroups(CONE_GROUPS), body);
    cones.push(body);
  }
  const coneMesh = new InstancedMesh(new ConeGeometry(0.2, 0.7, 20), new MeshStandardMaterial({ color: 0xff6a1f, roughness: 0.6 }), cones.length);
  coneMesh.castShadow = true;
  coneMesh.frustumCulled = false;
  group.add(coneMesh);
  const m = new Matrix4(), q = new Quaternion(), p = new Vector3(), one = new Vector3(1, 1, 1);

  const local = new Vector3(), inverse = new Quaternion(), away = new Vector3();
  return {
    group,
    credit: '',
    start: START,
    places: [{ name: 'Start', spawn: START }],
    recover: () => START,
    lost: (car) => car.body.translation().y < -5,
    surface: () => ROAD,
    ready: async () => {},
    /** Knocks cones away from the car. Call once per physics step. */
    step(car: Vehicle) {
      const carPos = car.body.translation() as Vector3;
      inverse.copy(car.body.rotation() as Quaternion).invert();
      const v = car.body.linvel();
      for (const b of cones) {
        local.copy(b.translation() as Vector3).sub(carPos).applyQuaternion(inverse);
        if (Math.abs(local.x) > 1.05 || Math.abs(local.z) > 2.35 || Math.abs(local.y) > 0.9) continue;
        const speed = Math.hypot(v.x, v.z);
        if (speed < 0.3) continue;
        // Outward to the nearer side, plus a little faster than the car so it clears.
        away.set(Math.sign(local.x || 1) * (1 + speed * 0.12), 1 + speed * 0.08, 0).applyQuaternion(car.body.rotation() as Quaternion);
        b.setLinvel({ x: v.x * 1.15 + away.x, y: away.y, z: v.z * 1.15 + away.z }, true);
        b.setAngvel({ x: v.z * 0.6, y: local.x * 4, z: -v.x * 0.6 }, true);
      }
    },
    update() {
      cones.forEach((b, i) => coneMesh.setMatrixAt(i, m.compose(p.copy(b.translation() as Vector3), q.copy(b.rotation() as Quaternion), one)));
      coneMesh.instanceMatrix.needsUpdate = true;
    },
    reset() {
      cones.forEach((b, i) => {
        b.setTranslation(home[i], true);
        b.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
        b.setLinvel({ x: 0, y: 0, z: 0 }, true);
        b.setAngvel({ x: 0, y: 0, z: 0 }, true);
      });
    },
  };
}

/** One 10 m tile: thin lines each meter, a heavier one every ten. */
function gridTexture(anisotropy: number) {
  const px = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#6d7276';
  g.fillRect(0, 0, px, px);
  g.fillStyle = '#878d91';
  for (let i = 1; i < 10; i++) { const o = (i * px) / 10 - 1; g.fillRect(o, 0, 3, px); g.fillRect(0, o, px, 3); }
  g.fillStyle = '#bcc2c5';
  for (const o of [0, px - 4]) { g.fillRect(o, 0, 4, px); g.fillRect(0, o, px, 4); }
  const t = new CanvasTexture(canvas);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.repeat.set(SIZE / 10, SIZE / 10);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}
