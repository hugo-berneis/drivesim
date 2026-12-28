import RAPIER from '@dimforge/rapier3d-compat';
import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import type { BridgeInfo, MapData } from './mapData';

const UP = new Vector3(0, 1, 0);

/** Placeholder bridges at real size: deck, parapets, piers and, for the two concrete bridges, twin arches. */
export function buildBridges(map: MapData, world: RAPIER.World, material: MeshStandardMaterial) {
  const boxes: Matrix4[] = [];
  /** A box from a to b, `w` wide and `h` tall. `bank` tilts it sideways with the road. */
  const beam: Beam = (a, b, w, h, bank = 0, solid = false) => {
    const dir = b.clone().sub(a), length = dir.length();
    dir.normalize();
    const vertical = Math.abs(dir.y) > 0.99;
    const right = vertical ? new Vector3(1, 0, 0) : new Vector3().crossVectors(dir, UP).normalize();
    if (bank) right.addScaledVector(new Vector3().crossVectors(right, dir), bank).normalize();
    const basis = new Matrix4().makeBasis(right, new Vector3().crossVectors(right, dir), dir.clone().negate());
    const q = new Quaternion().setFromRotationMatrix(basis);
    const mid = a.clone().lerp(b, 0.5);
    boxes.push(new Matrix4().compose(mid, q, new Vector3(w, h, length + 0.02)));
    if (solid) world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, length / 2).setTranslation(mid.x, mid.y, mid.z).setRotation(q).setFriction(0.4));
  };
  for (const b of map.info.bridges) build(map, b, beam);

  const mesh = new InstancedMesh(new BoxGeometry(1, 1, 1), material, boxes.length);
  boxes.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  const group = new Group();
  group.add(mesh);
  return group;
}

type Beam = (a: Vector3, b: Vector3, w: number, h: number, bank?: number, solid?: boolean) => void;

function build(map: MapData, b: BridgeInfo, beam: Beam) {
  const STEP = 4;
  const steps = Math.ceil((b.to - b.from) / STEP);
  const at = (i: number) => b.from + ((b.to - b.from) * i) / steps;
  for (let i = 0; i < steps; i++) {
    const [s0, s1] = [at(i), at(i + 1)];
    const { half, bank } = map.roadAt((s0 + s1) / 2);
    beam(map.surfacePoint(s0, 0, -0.6), map.surfacePoint(s1, 0, -0.6), half * 2 + 1.4, 1.0, bank); // deck
    for (const side of [-1, 1]) {
      const x = side * (half + 0.55);
      beam(map.surfacePoint(s0, x, 0.45), map.surfacePoint(s1, x, 0.45), 0.3, 1.0, bank, true); // parapet
    }
  }

  const deck = (s: number, x: number) => map.surfacePoint(s, x, -1.05);
  const ground = (s: number, x: number) => { const p = map.surfacePoint(s, x); return map.far.at(p.x, p.z) - 3; };
  const pier = (s: number, x: number, bottom: number, w: number) => {
    const top = deck(s, x);
    if (top.y - bottom > 1) beam(new Vector3(top.x, bottom, top.z), top, w, w);
  };

  // Center the arch over the deepest stretch of the gorge.
  let center = (b.from + b.to) / 2;
  if (b.kind === 'arch') {
    let low = Infinity;
    for (let c = b.from + b.arch / 2 + 6; c <= b.to - b.arch / 2 - 6; c++) {
      let sum = 0;
      for (let d = -b.arch / 3; d <= b.arch / 3; d += b.arch / 6) sum += ground(c + d, 0);
      if (sum < low) { low = sum; center = c; }
    }
  }
  const [a0, a1] = [center - b.arch / 2, center + b.arch / 2];
  const rise = Math.min(b.arch * 0.37, Math.max(4, map.roadAt(center).position.y - ground(center, 0) - 6));
  const archY = (s: number) => map.roadAt(s).position.y - 2 - rise * ((s - center) / (b.arch / 2)) ** 2;
  const RIB = 2.4;
  if (b.kind === 'arch') {
    const n = 24;
    for (const x of [-RIB, RIB]) for (let i = 0; i < n; i++) {
      const p = (k: number) => { const s = a0 + (b.arch * k) / n; const v = map.surfacePoint(s, x); v.y = archY(s); return v; };
      beam(p(i), p(i + 1), 1.3, 1.6);
    }
    for (const s of [a0, a1]) for (const x of [-RIB, RIB]) pier(s, x, ground(s, x), 2.4); // towers at the arch ends
  }
  const gap = b.kind === 'arch' ? 7 : 14;
  for (let s = b.from + gap; s < b.to - gap / 2; s += gap) {
    if (b.kind === 'arch' && (Math.abs(s - a0) < 3 || Math.abs(s - a1) < 3)) continue;
    const onArch = b.kind === 'arch' && s > a0 && s < a1;
    for (const x of [-RIB, RIB]) pier(s, x, onArch ? archY(s) : ground(s, x), onArch ? 0.6 : 0.9);
  }
}
