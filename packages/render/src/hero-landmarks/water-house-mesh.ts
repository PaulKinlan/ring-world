import { buildSiteParts, type SitePart } from '../building/architecture/site.ts';
import { buildAllBuildingMeshes } from '../building/meshes.ts';
import { BUILDING_PART_ID, BUILDING_VERTEX_FLOATS } from '../building/types.ts';
import { buildCondenser } from './ridge.ts';

// #6497: the primary pad's survey normal, in the house's half-turned local
// frame. Bake relative to the resident centre, not the LOD at first arrival.
// The race falls towards +s (681.15 -> 680.59 at u+3.64); lift its bed
// slightly above the irregular lip so the collecting surface stays clear.
function ground(x: number, y: number) {
  return y === -3.64 ? 0.07 * x + 0.04 : (0.081718 * x + 0.033854 * y) / 0.99608;
}

export function buildWaterHouseMesh(completed: boolean) {
  const tower = buildCondenser({
    s: -8,
    u: 7,
    base: -1.8,
    crown: 12,
    horizontalScale: 0.28,
    verticalScale: 12 / 57,
    approach: 0,
    overlook: 0,
  });
  const vertices = Array.from(tower.vertices);
  const indices = Array.from(tower.indices);
  for (let i = 0; i < vertices.length; i += 8) {
    vertices[i] = (vertices[i] as number) - 8;
    vertices[i + 1] = (vertices[i + 1] as number) + 7;
    vertices[i + 2] = (vertices[i + 2] as number) - 1.8;
  }
  const atlas = buildAllBuildingMeshes();
  // Bake the kit's scale, pitch and yaw once, with the door facing +s.
  // Preserve the original CW triangles and inverse-transpose the normals.
  function append(part: SitePart) {
    const range = atlas.ranges[BUILDING_PART_ID[part.kind]];
    if (!range) throw new Error('Missing water house part');
    const end =
      atlas.ranges[range.kindId + 1]?.baseVertex ?? atlas.vertices.length / BUILDING_VERTEX_FLOATS;
    const base = vertices.length / 8;
    const [sx, sy, sz] = part.size;
    const cp = Math.cos(part.pitchRad),
      sp = Math.sin(part.pitchRad);
    const cy = -Math.cos(part.yawRad),
      sn = -Math.sin(part.yawRad);
    const a = atlas.vertices;
    for (let v = range.baseVertex; v < end; v++) {
      const i = v * BUILDING_VERTEX_FLOATS;
      const x = (a[i] as number) * sx,
        y = (a[i + 1] as number) * sy,
        z = (a[i + 2] as number) * sz;
      const nx = (a[i + 4] as number) / sx,
        ny = (a[i + 5] as number) / sy,
        nz = (a[i + 6] as number) / sz;
      const px = x * cp - z * sp,
        pn = nx * cp - nz * sp;
      const inv = 1 / Math.hypot(nx, ny, nz);
      const metal = part.kind === 'alloy-strut' || (a[i + 3] as number) > 0.7;
      vertices.push(
        px * cy - y * sn - part.s,
        px * sn + y * cy - part.u,
        part.h + x * sp + z * cp,
        metal ? 0.64 : 0,
        (pn * cy - ny * sn) * inv,
        (pn * sn + ny * cy) * inv,
        (nx * sp + nz * cp) * inv,
        0,
      );
    }
    for (let i = range.firstIndex; i < range.firstIndex + range.indexCount; i++)
      indices.push(base + (atlas.indices[i] as number));
  }
  const house = buildSiteParts(42, 'water-house', completed ? 'repaired' : 'intact', { ground });
  for (const part of house.items) append(part);

  // One sliding gate across the high end of the collecting race, between
  // two bronze guides. The centre causeway and both door jambs stay clear.
  const inlet = 3.72;
  const bed = ground(inlet, -3.64);
  for (const side of [-1, 1])
    append({
      kind: 'alloy-strut',
      s: inlet,
      u: -3.64 + side * 0.34,
      h: bed + 0.21,
      size: [0.11, 0.5, 1.1],
      yawRad: 0,
      pitchRad: 0,
    });
  append({
    kind: 'timber-beam',
    s: inlet,
    u: -3.64,
    h: bed + (completed ? 0.77 : 0.14),
    size: [0.28, 0.6, 1.95],
    yawRad: Math.PI / 2,
    pitchRad: 0,
  });

  // Second material range: a mineral stain or a cool, low-roughness film.
  // Stay inside the 0.232 m inner rail edges, above the 0.144 m collars
  // and below the 0.33 m rim. No transparency, water target or simulation.
  const surfaceStart = indices.length;
  const first = vertices.length / 8;
  for (let i = 0; i <= 32; i++) {
    const s = -3.55 + i * 0.23;
    const ripple = completed ? Math.sin(i * 1.7) * 0.007 : 0;
    const slope = 0.07 - (completed ? Math.cos(i * 1.7) * 0.052 : 0);
    const width = completed ? 0.21 : 0.14 + 0.035 * Math.sin(i * 1.2);
    for (const sign of [-1, 1])
      vertices.push(
        s,
        3.64 + sign * width,
        ground(-s, -3.64) + (completed ? 0.23 : 0.153) + ripple,
        completed ? 0.51 : 0,
        slope,
        0,
        1,
        0,
      );
    const j = first + i * 2;
    if (i) indices.push(j - 2, j, j + 1, j - 2, j + 1, j - 1);
  }
  return { vertices: new Float32Array(vertices), indices: new Uint32Array(indices), surfaceStart };
}
