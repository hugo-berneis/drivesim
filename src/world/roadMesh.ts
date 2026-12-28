import { BufferAttribute, BufferGeometry } from 'three';
import type { MapData } from './mapData';

const CHUNK = 128;

/** Side offset and height for each column of the road's cross-section, left to right. */
function columns(half: number, bridge: boolean): [number, number][] {
  // Off bridges the verge dips below the terrain, so there is never a gap at the edge.
  const outer: [number, number][] = bridge ? [[half + 0.3, 0], [half + 0.7, 0]] : [[half + 1, -0.03], [half + 2.2, -0.8]];
  return [[-outer[1][0], outer[1][1]], [-outer[0][0], outer[0][1]], [-half, 0], [0, 0], [half, 0], [outer[0][0], outer[0][1]], [outer[1][0], outer[1][1]]];
}

export interface RoadChunk { vertices: Float32Array; indices: Uint32Array }

/** The drivable surface in pieces of 128 m. The same triangles are drawn and driven on. */
export function buildRoadChunks(map: MapData): RoadChunk[] {
  const chunks: RoadChunk[] = [];
  for (let start = 0; start < map.count - 1; start += CHUNK) {
    const end = Math.min(start + CHUNK, map.count - 1);
    chunks.push(strip(start, end, (s) => {
      const b = map.bridgeAt(s);
      return columns(map.roadAt(s).half, !!b && s > b.from + 2 && s < b.to - 2);
    }, map));
  }
  return chunks;
}

function strip(start: number, end: number, section: (s: number) => [number, number][], map: MapData): RoadChunk {
  const rows = end - start + 1, cols = section(start).length;
  const vertices = new Float32Array(rows * cols * 3);
  for (let r = 0; r < rows; r++) {
    section(start + r).forEach(([side, up], c) => map.surfacePoint(start + r, side, up).toArray(vertices, (r * cols + c) * 3));
  }
  const indices = new Uint32Array((rows - 1) * (cols - 1) * 6);
  let k = 0;
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
    const a = r * cols + c, b = a + cols; // b is one step forward
    indices.set([a, a + 1, b, a + 1, b + 1, b], k);
    k += 6;
  }
  return { vertices, indices };
}

/** Painted lines: solid edges and a double center line, joined into one mesh per 128 m. */
export function buildLines(map: MapData): RoadChunk[] {
  const lines: [(half: number) => number, number][] = [[(h) => 0.7 - h, 0.12], [(h) => h - 0.7, 0.12], [() => -0.13, 0.1], [() => 0.13, 0.1]];
  const out: RoadChunk[] = [];
  for (let start = 0; start < map.count - 1; start += CHUNK) {
    const end = Math.min(start + CHUNK, map.count - 1);
    out.push(join(lines.map(([offset, width]) =>
      strip(start, end, (s) => { const o = offset(map.roadAt(s).half); return [[o - width / 2, 0.012], [o + width / 2, 0.012]]; }, map))));
  }
  return out;
}

function join(parts: RoadChunk[]): RoadChunk {
  const vertices = new Float32Array(parts.reduce((n, p) => n + p.vertices.length, 0));
  const indices = new Uint32Array(parts.reduce((n, p) => n + p.indices.length, 0));
  let v = 0, i = 0;
  for (const p of parts) {
    vertices.set(p.vertices, v);
    indices.set(p.indices.map((k) => k + v / 3), i);
    v += p.vertices.length;
    i += p.indices.length;
  }
  return { vertices, indices };
}

export function toGeometry({ vertices, indices }: RoadChunk) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(vertices, 3));
  g.setIndex(new BufferAttribute(indices, 1));
  g.computeVertexNormals();
  return g;
}
