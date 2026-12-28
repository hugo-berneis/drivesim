import RAPIER from '@dimforge/rapier3d-compat';
import { Group, Mesh, MeshStandardMaterial, PlaneGeometry, Vector3 } from 'three';
import { ROAD, type Surface } from '../vehicle/vehicle';
import { buildBridges } from './bridges';
import type { GameMap, Spawn } from './gameMap';
import { MapData } from './mapData';
import { buildLines, buildRoadChunks, toGeometry } from './roadMesh';
import { Terrain } from './terrain';

const LANE = 1.8; // middle of the right-hand lane
const DIRT: Surface = { grip: 0.62, drag: 0.06 };

/** Puts the car in the right-hand lane at `s`, facing north (up the route) or south. */
export function laneSpawn(map: MapData, s: number, north: boolean): Spawn {
  const p = map.roadAt(s);
  const dir = north ? 1 : -1;
  return { position: map.surfacePoint(s, LANE * dir, 0.12), heading: Math.atan2(-p.forward.x * dir, -p.forward.z * dir) };
}

export function addRoadColliders(map: MapData, world: RAPIER.World) {
  const chunks = buildRoadChunks(map);
  for (const c of chunks) world.createCollider(RAPIER.ColliderDesc.trimesh(c.vertices, c.indices).setFriction(0.8));
  return chunks;
}

export async function createBigSur(world: RAPIER.World): Promise<GameMap> {
  const base = `${import.meta.env.BASE_URL}map/bigsur/`;
  const map = await MapData.load(base);
  const group = new Group();

  const ground = new MeshStandardMaterial({ color: 0x8f9290, roughness: 1 });
  const asphalt = new MeshStandardMaterial({ color: 0x55585b, roughness: 0.95 });
  const paint = new MeshStandardMaterial({ color: 0xdddddd, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  const concrete = new MeshStandardMaterial({ color: 0xb6b4ae, roughness: 0.9 });
  const water = new MeshStandardMaterial({ color: 0x5d6d78, roughness: 0.45 });

  const terrain = new Terrain(map, world, async (name) => {
    const res = await fetch(`${base}tiles/${name}`);
    if (!res.ok) throw new Error(`Map tile ${name}: ${res.status}`);
    return res.arrayBuffer();
  }, ground);
  group.add(terrain.group);

  const draw = (chunks: ReturnType<typeof buildRoadChunks>, m: MeshStandardMaterial) => {
    for (const c of chunks) {
      const mesh = new Mesh(toGeometry(c), m);
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  };
  draw(addRoadColliders(map, world), asphalt);
  draw(buildLines(map), paint);
  group.add(buildBridges(map, world, concrete));

  const sea = new Mesh(new PlaneGeometry(40000, 40000).rotateX(-Math.PI / 2), water);
  sea.position.y = map.info.sea;
  group.add(sea);

  const bridge = (name: string) => map.info.bridges.find((b) => b.name.startsWith(name))!;
  const highest = (() => { let s = 0; for (let i = 0; i < map.count; i++) if (map.roadAt(i).position.y > map.roadAt(s).position.y) s = i; return s; })();
  const places = [
    { name: 'South end', spawn: laneSpawn(map, 60, true) },
    { name: 'Little Sur River Bridge', spawn: laneSpawn(map, bridge('Little').from - 60, true) },
    { name: 'Hurricane Point', spawn: laneSpawn(map, highest, true) },
    { name: 'Bixby Creek Bridge', spawn: laneSpawn(map, bridge('Bixby').from - 90, true) },
    { name: 'Rocky Creek Bridge', spawn: laneSpawn(map, bridge('Rocky').from - 90, true) },
    { name: 'North end, facing south', spawn: laneSpawn(map, map.count - 60, false) },
  ];

  return {
    group, places,
    credit: map.info.credit,
    start: places[0].spawn,
    recover(car) {
      const p = car.body.translation();
      const { s } = map.nearestRoad(p.x, p.z);
      // Keep going whichever way the car was pointing.
      const q = car.body.rotation();
      const facing = new Vector3(0, 0, -1).applyQuaternion(q as never);
      return laneSpawn(map, Math.min(Math.max(s, 20), map.count - 20), facing.dot(map.roadAt(s).forward) >= 0);
    },
    lost: (car) => car.body.translation().y < map.info.sea + 0.3,
    surface: (handle) => (terrain.isTerrain(handle) ? DIRT : ROAD),
    ready: (at) => terrain.ready(at),
    step() {},
    update: (at) => terrain.update(at),
    reset() {},
  };
}
