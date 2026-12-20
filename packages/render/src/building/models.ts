import { BUILDING_VERTEX_FLOATS, type BuildingMeshBuffers } from './types.ts';

// Centre, half extents, taper, accent mask and roughness. Both geometry backends
// consume the same authored solids. Each prism emits 24 vertices and 36 indices.
type Prism = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
function block(
  x: number,
  y: number,
  z: number,
  hx: number,
  hy: number,
  hz: number,
  accent = 0.12,
  tx = 1,
  ty = 1,
): Prism {
  return [x, y, z, hx, hy, hz, tx, ty, accent, 0.84 - 0.46 * accent];
}
function pair(make: (sign: number) => Prism): Prism[] {
  return [make(-1), make(1)];
}
function boards(z: number, hz: number) {
  return Array.from({ length: 8 }, (_, i) =>
    block(0, (i - 3.5) * 0.25, z, 1, 0.124, hz, 0.08 + (i % 3) * 0.055, 1, 0.97),
  );
}
function jambs(height: number) {
  return pair((x) => block(0.86 * x, 0, height / 2, 0.14, 0.16, height / 2, 0.2));
}
function corners(x: number, y: number, z: number, w: number, h: number) {
  return [-1, 1].flatMap((i) => pair((j) => block(i * x, j * y, z, w, w, h, 0.46, 0.86, 0.86)));
}
export const PART_PRISMS: readonly (readonly Prism[])[] = [
  // 0: timber-beam
  [
    [0, 0, 0.14, 1.05, 0.14, 0.14, 0.94, 0.88, 0.08, 0.78],
    [-0.82, 0, 0.14, 0.1, 0.16, 0.16, 1.0, 1.0, 0.82, 0.42],
    [0.82, 0, 0.14, 0.1, 0.16, 0.16, 1.0, 1.0, 0.82, 0.42],
  ],
  // 1: stone-wall
  [
    [0, 0, 0.14, 1.02, 0.28, 0.14, 0.96, 0.9, 0.15, 0.88],
    [0, 0, 1.24, 0.98, 0.21, 0.96, 0.98, 0.94, 0.05, 0.84],
    [0, 0, 1.56, 1.0, 0.23, 0.07, 1.0, 1.0, 0.72, 0.65],
    [0, 0, 2.3, 1.04, 0.26, 0.1, 0.94, 0.88, 0.45, 0.72],
  ],
  // 2: roof-slate
  [
    [0, 0, 0.08, 1.1, 1.1, 0.08, 0.96, 0.96, 0.1, 0.74],
    [0, -0.32, 0.22, 1.08, 0.48, 0.07, 0.95, 0.86, 0.35, 0.68],
    [0, 0.32, 0.22, 1.08, 0.48, 0.07, 0.95, 0.86, 0.35, 0.68],
    [0, 0, 0.35, 1.12, 0.16, 0.07, 0.92, 0.72, 0.78, 0.52],
  ],
  // 3: alloy-strut
  [
    [-0.88, 0, 0.06, 0.22, 0.24, 0.06, 0.85, 0.85, 0.75, 0.34],
    [0.88, 0, 0.06, 0.22, 0.24, 0.06, 0.85, 0.85, 0.75, 0.34],
    [0, 0, 0.55, 0.96, 0.09, 0.45, 0.84, 0.78, 0.9, 0.28],
  ],
  // 4: shelter-beacon
  [
    [0, 0, 0.14, 0.36, 0.36, 0.14, 0.86, 0.86, 0.2, 0.82],
    [0, 0, 0.78, 0.15, 0.15, 0.34, 0.82, 0.82, 1.0, 0.22],
    [-0.22, -0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42],
    [0.22, -0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42],
    [0.22, 0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42],
    [-0.22, 0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42],
    [0, 0, 1.32, 0.3, 0.3, 0.1, 0.72, 0.72, 0.5, 0.52],
  ],
  // floor: tongue-and-groove boards with inset end bands
  [...boards(0.09, 0.09), ...pair((x) => block(x * 0.88, 0, 0.178, 0.028, 0.99, 0.005, 0.8))],
  // stair: solid risers, projecting contrasting nosings
  Array.from({ length: 8 }, (_, i) => {
    const z = ((i + 1) * 1.5) / 8;
    const y = -0.875 + i * 0.25;
    return [
      block(0, y, z / 2, 0.96, 0.124, z / 2),
      block(0, y - 0.099, z - 0.02, 1, 0.03, 0.022, 0.79),
    ];
  }).flat(),
  // door-frame
  [
    ...jambs(2.16),
    block(0, 0, 2.28, 1, 0.18, 0.12, 0.5, 0.9),
    ...pair((x) => block(x * 0.84, 0, 0.17, 0.16, 0.18, 0.17, 0.72, 0.83)),
  ],
  // window-wall: recessed sill, mullion and transom
  [
    block(0, 0, 0.42, 1, 0.18, 0.42),
    block(0, 0, 0.9, 1, 0.2, 0.06, 0.72),
    ...pair((x) => block(x * 0.86, 0, 1.52, 0.14, 0.18, 0.56)),
    block(0, 0, 1.52, 0.035, 0.07, 0.56, 0.84),
    block(0, 0, 1.8, 0.72, 0.07, 0.03, 0.84),
    block(0, 0, 2.24, 1, 0.19, 0.16, 0.36, 0.94),
  ],
  // arch: nine radial voussoirs and a contrasting keystone (see finishMesh)
  [
    ...jambs(1.4),
    ...Array.from({ length: 9 }, (_, i) =>
      block(
        0,
        0,
        0,
        0.72 * Math.tan(Math.PI / 18),
        i === 4 ? 0.225 : 0.18,
        0.14,
        i === 4 ? 0.84 : 0.22,
        1 / 0.72,
      ),
    ),
  ],
  // post
  [
    block(0, 0, 1.2, 0.135, 0.135, 1.2, 0.16, 0.76),
    ...pair((x) => block(0, 0, 1.2 + x * 1.08, 0.18, 0.18, 0.12, 0.75, 0.93)),
  ],
  // fence
  [
    ...pair((z) => block(0, 0.06, 0.55 + z * 0.29, 1, 0.06, 0.06, 0.55)),
    ...Array.from({ length: 6 }, (_, i) =>
      block((i - 2.5) / 3, -0.058, 0.6, 0.102, 0.06, 0.6, 0.14, 0.78),
    ),
  ],
  // railing
  [
    ...pair((x) => block(x * 0.93, 0, 0.5, 0.042, 0.052, 0.5, 0.54)),
    block(0, 0, 0.95, 1, 0.09, 0.05, 0.77),
    ...pair((z) => block(0, 0, 0.47 + z * 0.16, 0.93, 0.025, 0.02, 0.28)),
  ],
  // bridge-deck
  [
    ...boards(0.26, 0.06),
    ...pair((x) => block(x * 0.78, 0, 0.1, 0.12, 1, 0.1, 0.56)),
    ...pair((x) => block(x * 0.96, 0, 0.203, 0.04, 1, 0.12, 0.8)),
  ],
  // lamp: flared plinth, slim stem, luminous core and vented hood
  [
    block(0, 0, 0.12, 0.25, 0.25, 0.12, 0.25, 0.58),
    block(0, 0, 0.69, 0.085, 0.085, 0.48, 0.38, 0.66),
    block(0, 0, 1.18, 0.2, 0.2, 0.06, 0.74),
    block(0, 0, 1.405, 0.14, 0.14, 0.17, 1, 0.89),
    ...pair((x) => block(x * 0.17, 0, 1.405, 0.021, 0.04, 0.17, 0.56)),
    block(0, 0, 1.63, 0.25, 0.25, 0.06, 0.73, 0.6),
    block(0, 0, 1.745, 0.09, 0.09, 0.055, 0.6, 0.6),
  ],
  // roof-ridge
  [block(0, 0, 0.14, 1, 0.3, 0.14, 0.24, 1, 0.27), block(0, 0, 0.32, 1, 0.095, 0.04, 0.74, 1, 0.8)],
  // ramp: shear the entire assembly, including the edge runners
  [
    block(0, 0, 0.07, 0.925, 1, 0.07),
    ...pair((x) => block(x * 0.96, 0, 0.085, 0.04, 1, 0.085, 0.72)),
  ],
  // column
  [
    block(0, 0, 0.15, 0.35, 0.35, 0.15, 0.4, 0.74),
    block(0, 0, 1.5, 0.235, 0.235, 1.2, 0.21, 0.86),
    ...pair((x) => block(x * 0.21, 0, 1.5, 0.035, 0.26, 1.2, 0.64, 0.86)),
    block(0, 0, 2.79, 0.24, 0.24, 0.09, 0.4, 1.39),
    block(0, 0, 2.94, 0.35, 0.35, 0.06, 0.75),
  ],
  // platform
  [
    ...corners(0.84, 0.84, 0.65, 0.11, 0.65),
    ...pair((x) => block(0, x * 0.84, 1.28, 1, 0.13, 0.09, 0.65)),
    ...boards(1.435, 0.065),
  ],
  // canopy: tensioned, two-tier shade on narrow stanchions
  [
    ...corners(0.88, 0.88, 1, 0.052, 1),
    block(0, 0, 2.04, 1, 1, 0.05, 0.73, 0.95),
    block(0, 0, 2.215, 0.95, 0.95, 0.125, 0.2, 0.42),
    block(0, 0, 2.37, 0.42, 0.42, 0.03, 0.68, 0.95),
  ],
];

/** Bake affine changes into the static vertex buffer once, not per instance. */
export function finishMesh(mesh: BuildingMeshBuffers): BuildingMeshBuffers {
  const v = mesh.vertices;
  for (const range of mesh.ranges) {
    if (range.kind !== 'arch' && range.kind !== 'ramp') continue;
    const start = range.baseVertex * BUILDING_VERTEX_FLOATS;
    for (let p = 0; p < range.indexCount / 36; p++) {
      if (range.kind === 'arch' && p < 2) continue;
      const angle = ((p - 6) * Math.PI) / 9;
      const c = Math.cos(angle),
        s = Math.sin(angle);
      for (let j = 0; j < 24; j++) {
        const i = start + (24 * p + j) * BUILDING_VERTEX_FLOATS;
        const x = v[i] ?? 0,
          y = v[i + 1] ?? 0,
          z = v[i + 2] ?? 0;
        const nx = v[i + 4] ?? 0,
          ny = v[i + 5] ?? 0,
          nz = v[i + 6] ?? 0;
        if (range.kind === 'arch') {
          v[i] = c * x + s * (z + 0.86);
          v[i + 2] = 1.4 - s * x + c * (z + 0.86);
          v[i + 4] = c * nx + s * nz;
          v[i + 6] = c * nz - s * nx;
        } else {
          const slope = 0.665;
          v[i + 2] = z + slope * (y + 1);
          // Inverse transpose of the shear, renormalized.
          const dy = ny - slope * nz;
          const l = Math.hypot(nx, dy, nz);
          v[i + 4] = nx / l;
          v[i + 5] = dy / l;
          v[i + 6] = nz / l;
        }
      }
    }
  }
  return mesh;
}
