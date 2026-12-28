import RAPIER from '@dimforge/rapier3d-compat';
import { BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial, Sphere, Vector3 } from 'three';
import type { HeightGrid, MapData } from './mapData';

const LOAD = 650, UNLOAD = 850; // detailed ground, meters from the car
const FULL = 330; // beyond this, detailed tiles draw a quarter of their triangles
const FAR_FULL = 1600;
const SOLID = 160, SOLID_DROP = 260; // ground you can touch

interface Tile {
  ix: number; iz: number;
  far: Mesh;
  farSize: number;
  near?: Mesh;
  grid?: HeightGrid;
  loading?: Promise<void>;
  /** Downloaded, waiting for its turn to be built. */
  data?: ArrayBuffer;
  body?: { collider: RAPIER.Collider; detailed: boolean };
}

/** Draws the whole map coarsely at once, and swaps in detailed ground around the car. */
export class Terrain {
  readonly group = new Group();
  private readonly tiles: Tile[] = [];
  private readonly indexes = new Map<string, BufferAttribute>();
  private readonly colliders = new Set<number>();
  private readonly retired: RAPIER.Collider[] = [];
  private disposed = 0;

  constructor(private readonly map: MapData, private readonly world: RAPIER.World, private readonly fetchTile: (name: string) => Promise<ArrayBuffer>, private readonly material: MeshStandardMaterial) {
    for (let iz = 0; iz < map.info.nz; iz++) for (let ix = 0; ix < map.info.nx; ix++) {
      const far = this.mesh(map.coarse(ix, iz), 14);
      this.group.add(far);
      this.tiles.push({ ix, iz, far, farSize: map.info.tile / map.info.far.step });
    }
  }

  isTerrain(handle: number) { return this.colliders.has(handle); }
  get stats() { return { detailed: this.tiles.filter((t) => t.near).length, solid: this.colliders.size, unloaded: this.disposed }; }

  /** Call every frame with the car's position. */
  update(at: Vector3) {
    for (const c of this.retired.splice(0)) this.world.removeCollider(c, false);
    // Building ground takes a few milliseconds, so do one piece per frame, nearest first.
    let build: Tile | undefined, solid: Tile | undefined, buildD = Infinity, solidD = Infinity;
    for (const t of this.tiles) {
      const d = this.distance(t, at);
      if (t.data && d < buildD) { build = t; buildD = d; }
      if (d < LOAD && !t.near && !t.data && !t.loading && this.map.hasDetail(t.ix, t.iz)) this.load(t).catch((e) => console.warn(e));
      else if (d > UNLOAD && t.near) this.unload(t);
      if (t.near) this.setDetail(t.near, this.map.info.tile / this.map.info.near.step, d < FULL ? 1 : 2);
      this.setDetail(t.far, t.farSize, d < FAR_FULL ? 1 : 2);
      t.far.visible = !t.near;

      if (d < SOLID && (!t.body || (!t.body.detailed && t.grid))) { if (d < solidD) { solid = t; solidD = d; } }
      else if (d > SOLID_DROP && t.body) this.dropSolid(t);
    }
    if (solid) this.makeSolid(solid);
    else if (build) this.build(build);
  }

  /** Waits until the ground around a spot is loaded and solid. */
  async ready(at: Vector3) {
    const close = this.tiles.filter((t) => this.distance(t, at) < SOLID);
    await Promise.all(close.filter((t) => this.map.hasDetail(t.ix, t.iz) && !t.near && !t.data).map((t) => t.loading ?? this.load(t)));
    for (const t of close) {
      if (t.data) this.build(t);
      if (!t.body || (!t.body.detailed && t.grid)) this.makeSolid(t);
    }
    this.update(at);
  }

  private distance(t: Tile, p: Vector3) {
    const { tile, x0, z0 } = this.map.info;
    const dx = Math.max(x0 + t.ix * tile - p.x, 0, p.x - (x0 + (t.ix + 1) * tile));
    const dz = Math.max(z0 + t.iz * tile - p.z, 0, p.z - (z0 + (t.iz + 1) * tile));
    return Math.hypot(dx, dz);
  }

  private load(t: Tile) {
    t.loading = this.fetchTile(`${t.ix}_${t.iz}.bin`).then((buffer) => {
      t.data = buffer;
      t.loading = undefined;
    });
    // Failed downloads try again after a pause, not on every frame.
    t.loading.catch(() => setTimeout(() => { t.loading = undefined; }, 3000));
    return t.loading;
  }

  private build(t: Tile) {
    t.grid = this.map.detail(t.ix, t.iz, t.data!);
    t.data = undefined;
    t.near = this.mesh(t.grid, 4);
    this.group.add(t.near);
  }

  private unload(t: Tile) {
    this.group.remove(t.near!);
    t.near!.geometry.index = null; // shared between tiles
    t.near!.geometry.dispose();
    t.near = t.grid = undefined;
    this.disposed++;
  }

  private makeSolid(t: Tile) {
    const grid = t.grid ?? this.map.coarse(t.ix, t.iz);
    this.dropSolid(t);
    const collider = this.world.createCollider(heightfield(grid));
    this.colliders.add(collider.handle);
    t.body = { collider, detailed: !!t.grid };
  }

  private dropSolid(t: Tile) {
    if (!t.body) return;
    this.colliders.delete(t.body.collider.handle);
    // New ground only becomes solid at the next physics step, so the old piece stays until then.
    this.retired.push(t.body.collider);
    t.body = undefined;
  }

  private setDetail(mesh: Mesh, cells: number, stride: number) {
    const index = this.index(cells, stride);
    if (mesh.geometry.index !== index) mesh.geometry.setIndex(index);
  }

  private mesh(grid: HeightGrid, skirt: number) {
    const mesh = new Mesh(terrainGeometry(grid, skirt), this.material);
    this.setDetail(mesh, grid.cellsX, 1);
    mesh.receiveShadow = true;
    mesh.castShadow = grid.step <= 2;
    return mesh;
  }

  /** Triangle lists are shared by all tiles of the same size. */
  private index(cells: number, stride: number) {
    const key = `${cells}/${stride}`;
    let found = this.indexes.get(key);
    if (!found) this.indexes.set(key, (found = new BufferAttribute(terrainIndex(cells, stride), 1)));
    return found;
  }
}

export function heightfield(grid: HeightGrid) {
  const n = grid.cellsX, size = n * grid.step;
  const h = new Float32Array((n + 1) ** 2);
  for (let cx = 0; cx <= n; cx++) for (let cz = 0; cz <= n; cz++) h[cx * (n + 1) + cz] = grid.corner(cx, cz); // column by column
  return RAPIER.ColliderDesc.heightfield(n, n, h, { x: size, y: 1, z: size })
    .setTranslation(grid.x0 + size / 2, 0, grid.z0 + size / 2).setFriction(0.7);
}

/** Grid vertices, then a ring of edge vertices pushed down to hide cracks between detail levels. */
function terrainGeometry(grid: HeightGrid, skirt: number) {
  const n = grid.cellsX, side = n + 1;
  const position = new Float32Array((side * side + 4 * side) * 3), normal = new Float32Array(position.length);
  const v = new Vector3();
  const put = (k: number, cx: number, cz: number, drop: number) => {
    v.set(grid.x0 + cx * grid.step, grid.corner(cx, cz) - drop, grid.z0 + cz * grid.step).toArray(position, k * 3);
    v.set(grid.corner(cx - 1, cz) - grid.corner(cx + 1, cz), 2 * grid.step, grid.corner(cx, cz - 1) - grid.corner(cx, cz + 1)).normalize().toArray(normal, k * 3);
  };
  for (let cz = 0; cz <= n; cz++) for (let cx = 0; cx <= n; cx++) put(cz * side + cx, cx, cz, 0);
  for (let i = 0; i <= n; i++) edges(n).forEach((at, e) => put(side * side + e * side + i, ...at(i), skirt));
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setAttribute('normal', new BufferAttribute(normal, 3));
  // Set by hand: the shared index would otherwise be scanned for every tile.
  g.computeBoundingBox();
  g.boundingSphere = g.boundingBox!.getBoundingSphere(new Sphere());
  return g;
}

/** The four edges, each walked so that the skirt faces outward. */
const edges = (n: number): ((i: number) => [number, number])[] => [(i) => [i, 0], (i) => [n, i], (i) => [n - i, n], (i) => [0, n - i]];

function terrainIndex(n: number, stride: number) {
  const side = n + 1, out: number[] = [];
  for (let cz = 0; cz < n; cz += stride) for (let cx = 0; cx < n; cx += stride) {
    const a = cz * side + cx, b = a + stride, c = a + stride * side, d = c + stride;
    out.push(a, c, b, b, c, d);
  }
  edges(n).forEach((at, e) => {
    for (let i = 0; i < n; i += stride) {
      const [x0, z0] = at(i), [x1, z1] = at(i + stride);
      const a = z0 * side + x0, b = z1 * side + x1, base = side * side + e * side;
      out.push(a, b, base + i, b, base + i + stride, base + i);
    }
  });
  return new Uint32Array(out);
}
