// Sculpted articulated soaring bird silhouette mesh for `SkyFlocksPass` (`?flags=sky-flocks`).
// Normalized local coordinates: +x forward (beak -> tail), +y right wingtip (-0.5..+0.5 = 1.0 m
// unit span scaled by `wingspanM`), +z up. Uses `SmoothMeshBuilder` (`../artifacts/lathe.ts`,
// read-only import) with crease-angle normal welding, strict outward CW winding
// (`dot(cross(B - A, C - A), outward) > 0`, matching `frontFace: 'cw', cullMode: 'back'`),
// continuous `wingMask` [0..1] in `posWing.w`, and plumage `accent` in `normAccent.w`.
import { SmoothMeshBuilder } from '../artifacts/lathe.ts';
import { SKY_BIRD_VERTEX_FLOATS } from './placement.ts';

export interface SkyBirdMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

const TWO_PI = Math.PI * 2;

/** Streamlined aerodynamic fuselage from tail root (`-0.25`) through breast crest to beak (`+0.39`). */
function addSculptedFuselage(mb: SmoothMeshBuilder, verts: number[], inds: number[]): void {
  const stations: readonly {
    readonly x: number;
    readonly ry: number;
    readonly rzTop: number;
    readonly rzBot: number;
    readonly zOff: number;
    readonly accent: number;
  }[] = [
    { x: -0.25, ry: 0.016, rzTop: 0.012, rzBot: 0.01, zOff: 0.006, accent: 0.2 },
    { x: -0.14, ry: 0.038, rzTop: 0.028, rzBot: 0.024, zOff: 0.004, accent: 0.14 },
    { x: -0.02, ry: 0.056, rzTop: 0.044, rzBot: 0.038, zOff: 0.002, accent: 0.1 },
    { x: 0.1, ry: 0.054, rzTop: 0.048, rzBot: 0.04, zOff: 0.004, accent: 0.1 },
    { x: 0.21, ry: 0.038, rzTop: 0.038, rzBot: 0.026, zOff: 0.012, accent: 0.16 },
    { x: 0.29, ry: 0.024, rzTop: 0.028, rzBot: 0.018, zOff: 0.016, accent: 0.22 },
    { x: 0.34, ry: 0.011, rzTop: 0.012, rzBot: 0.009, zOff: 0.012, accent: 0.35 },
  ];
  const radial = 8;
  const rings: number[][] = [];
  for (const st of stations) {
    const ring: number[] = [];
    for (let j = 0; j < radial; j++) {
      const phi = (j / radial) * TWO_PI;
      const cosPhi = Math.cos(phi);
      const sinPhi = Math.sin(phi);
      const y = cosPhi * st.ry;
      const z = st.zOff + (sinPhi >= 0 ? st.rzTop : st.rzBot) * sinPhi;
      const accent = sinPhi >= 0 ? st.accent : st.accent * 0.25;
      ring.push(mb.addVertex(st.x, y, z, 0, accent));
    }
    rings.push(ring);
  }

  const tailApex = mb.addVertex(-0.27, 0, 0.006, 0, 0.22);
  const beakApex = mb.addVertex(0.39, 0, 0.008, 0, 0.42);

  const firstRing = rings[0];
  if (firstRing) {
    for (let j = 0; j < radial; j++) {
      const n = (j + 1) % radial;
      const midPhi = ((j + 0.5) / radial) * TWO_PI;
      mb.addTri(
        tailApex,
        firstRing[n] ?? 0,
        firstRing[j] ?? 0,
        -0.7,
        Math.cos(midPhi),
        Math.sin(midPhi),
      );
    }
  }
  for (let s = 0; s < rings.length - 1; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    if (!r0 || !r1) continue;
    for (let j = 0; j < radial; j++) {
      const n = (j + 1) % radial;
      const midPhi = ((j + 0.5) / radial) * TWO_PI;
      mb.addQuad(
        r0[j] ?? 0,
        r0[n] ?? 0,
        r1[n] ?? 0,
        r1[j] ?? 0,
        0,
        Math.cos(midPhi),
        Math.sin(midPhi),
      );
    }
  }
  const lastRing = rings[rings.length - 1];
  if (lastRing) {
    for (let j = 0; j < radial; j++) {
      const n = (j + 1) % radial;
      const midPhi = ((j + 0.5) / radial) * TWO_PI;
      mb.addTri(
        lastRing[j] ?? 0,
        lastRing[n] ?? 0,
        beakApex,
        0.7,
        Math.cos(midPhi),
        Math.sin(midPhi),
      );
    }
  }
  mb.flush(verts, inds, 65);
}

/**
 * One sculpted cambered swept airfoil wing (rounded leading edge, cambered upper foil,
 * under-camber belly, and crisp trailing edge) with continuous `wingMask` [0.05..1.0].
 */
function addSculptedWing(
  mb: SmoothMeshBuilder,
  verts: number[],
  inds: number[],
  side: -1 | 1,
): void {
  const stations: readonly {
    readonly y: number;
    readonly leadX: number;
    readonly trailX: number;
    readonly z: number;
    readonly thick: number;
    readonly mask: number;
    readonly accent: number;
  }[] = [
    {
      y: side * 0.036,
      leadX: 0.145,
      trailX: -0.105,
      z: 0.012,
      thick: 0.018,
      mask: 0.05,
      accent: 0.14,
    },
    {
      y: side * 0.155,
      leadX: 0.125,
      trailX: -0.11,
      z: 0.024,
      thick: 0.015,
      mask: 0.28,
      accent: 0.22,
    },
    {
      y: side * 0.285,
      leadX: 0.08,
      trailX: -0.115,
      z: 0.032,
      thick: 0.011,
      mask: 0.56,
      accent: 0.48,
    },
    {
      y: side * 0.405,
      leadX: 0.015,
      trailX: -0.118,
      z: 0.026,
      thick: 0.007,
      mask: 0.8,
      accent: 0.78,
    },
  ];

  // 6-point closed airfoil section: leading nose -> upper front -> upper rear -> trailing edge -> lower rear -> lower front.
  const secCount = 6;
  const rings: number[][] = [];
  const secHints: readonly (readonly [number, number])[] = [
    [0.55, 0.83],
    [0.05, 0.99],
    [-0.45, 0.89],
    [-0.45, -0.89],
    [0.05, -0.99],
    [0.55, -0.83],
  ];

  for (const st of stations) {
    const chord = st.leadX - st.trailX;
    const pts: readonly (readonly [number, number, number])[] = [
      [st.leadX, st.z, st.accent],
      [st.leadX - chord * 0.28, st.z + st.thick * 0.95, st.accent],
      [st.leadX - chord * 0.68, st.z + st.thick * 0.45, st.accent * 1.05],
      [st.trailX, st.z - st.thick * 0.1, st.accent * 0.95],
      [st.leadX - chord * 0.68, st.z - st.thick * 0.22, st.accent * 0.65],
      [st.leadX - chord * 0.28, st.z - st.thick * 0.35, st.accent * 0.65],
    ];
    rings.push(pts.map(([x, z, ac]) => mb.addVertex(x, st.y, z, st.mask, Math.min(1, ac))));
  }

  for (let s = 0; s < rings.length - 1; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    if (!r0 || !r1) continue;
    for (let j = 0; j < secCount; j++) {
      const n = (j + 1) % secCount;
      const [hx, hz] = secHints[j] ?? [0, 1];
      mb.addQuad(r0[j] ?? 0, r0[n] ?? 0, r1[n] ?? 0, r1[j] ?? 0, hx, side * 0.08, hz);
    }
  }

  const tipApex = mb.addVertex(-0.12, side * 0.5, 0.02, 1.0, 0.88);
  const outerRing = rings[rings.length - 1];
  if (outerRing) {
    for (let j = 0; j < secCount; j++) {
      const n = (j + 1) % secCount;
      const [hx, hz] = secHints[j] ?? [0, 1];
      mb.addTri(outerRing[j] ?? 0, outerRing[n] ?? 0, tipApex, hx * 0.85, side * 0.45, hz * 0.85);
    }
  }
  mb.flush(verts, inds, 62);
}

/** Sculpted forked soaring tail fan (`x = -0.21..-0.40`). */
function addSculptedTail(mb: SmoothMeshBuilder, verts: number[], inds: number[]): void {
  const cols = 5;
  const rootPts: readonly (readonly [number, number])[] = [
    [-0.21, -0.024],
    [-0.215, -0.012],
    [-0.22, 0.0],
    [-0.215, 0.012],
    [-0.21, 0.024],
  ];
  const tipPts: readonly (readonly [number, number])[] = [
    [-0.4, -0.115],
    [-0.375, -0.055],
    [-0.345, 0.0],
    [-0.375, 0.055],
    [-0.4, 0.115],
  ];

  // Closed slender wedge ribbon across root -> mid -> tip.
  const midTop: number[] = [];
  const midBot: number[] = [];
  const rootTop: number[] = [];
  const rootBot: number[] = [];
  const tipEdge: number[] = [];

  for (let c = 0; c < cols; c++) {
    const [rx, ry] = rootPts[c] ?? [-0.21, 0];
    const [tx, ty] = tipPts[c] ?? [-0.36, 0];
    const mx = (rx + tx) * 0.5;
    const my = (ry + ty) * 0.5;
    rootTop.push(mb.addVertex(rx, ry, 0.012, 0, 0.42));
    rootBot.push(mb.addVertex(rx, ry, -0.002, 0, 0.3));
    midTop.push(mb.addVertex(mx, my, 0.014, 0, 0.52));
    midBot.push(mb.addVertex(mx, my, 0.002, 0, 0.38));
    tipEdge.push(mb.addVertex(tx, ty, 0.008, 0, 0.62));
  }

  for (let c = 0; c < cols - 1; c++) {
    mb.addQuad(rootTop[c] ?? 0, midTop[c] ?? 0, midTop[c + 1] ?? 0, rootTop[c + 1] ?? 0, 0, 0, 1);
    mb.addQuad(midTop[c] ?? 0, tipEdge[c] ?? 0, tipEdge[c + 1] ?? 0, midTop[c + 1] ?? 0, 0, 0, 1);
    mb.addQuad(rootBot[c] ?? 0, rootBot[c + 1] ?? 0, midBot[c + 1] ?? 0, midBot[c] ?? 0, 0, 0, -1);
    mb.addQuad(midBot[c] ?? 0, midBot[c + 1] ?? 0, tipEdge[c + 1] ?? 0, tipEdge[c] ?? 0, 0, 0, -1);
  }
  mb.flush(verts, inds, 55);
}

/**
 * Builds one sculpted articulated thermal glider silhouette using `SmoothMeshBuilder`
 * (aerodynamic teardrop fuselage, cambered swept airfoil wings with smooth `wingMask` [0..1],
 * and fanned forked soaring tail; `<= 32 KiB` static VRAM incl. `SKY_FLOCK_MAX_BIRDS` instances).
 */
export function buildSkyBirdMesh(): SkyBirdMesh {
  const mb = new SmoothMeshBuilder();
  const verts: number[] = [];
  const inds: number[] = [];

  addSculptedFuselage(mb, verts, inds);
  addSculptedWing(mb, verts, inds, -1);
  addSculptedWing(mb, verts, inds, 1);
  addSculptedTail(mb, verts, inds);

  const vertices = new Float32Array(new ArrayBuffer(verts.length * 4));
  vertices.set(verts);
  const indices = new Uint32Array(new ArrayBuffer(inds.length * 4));
  indices.set(inds);
  void SKY_BIRD_VERTEX_FLOATS;
  return { vertices, indices };
}
