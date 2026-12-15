import { floorMod, type RingSpec } from '@arcward/core';
import { addChamferedPrismZ, SmoothMeshBuilder } from '../artifacts/lathe.ts';
import { isOneillWindowStrip } from './placement.ts';

export interface RidgeSite {
  readonly s: number;
  readonly u: number;
  readonly base: number;
  readonly crown: number;
  readonly overlook: number;
  readonly approach: number;
}

// The door faces +s. Survey one candidate only, never the procedural cell grid.
// Coordinates are absolute metres. Keep all queries on the same wrapped surface.
export function surveyRidge(
  ring: RingSpec,
  doorS: number,
  doorU: number,
  height: (s: number, u: number) => number | null,
): RidgeSite | null {
  const c = ring.circumferenceM;
  const u = doorU + 24;
  if (
    ![doorS, doorU, c, ring.widthM].every(Number.isFinite) ||
    c <= 0 ||
    Math.max(Math.abs(doorU) + 6, Math.abs(u) + 12) > ring.widthM / 2
  )
    return null;
  const s = floorMod(doorS - 8, c);
  if (isOneillWindowStrip(ring, s, 32)) return null;
  const sample = (x: number, y: number) => height(floorMod(x, c), y) ?? Number.NaN;
  let low = Infinity,
    high = -Infinity;
  for (let x = -6; x <= 6; x += 2) {
    for (let y = -12; y <= 12; y += 2) {
      const h = sample(s + x, u + y);
      low = Math.min(low, h);
      high = Math.max(high, h);
    }
  }
  if (!(low > 1.8 && high - low <= 8)) return null;
  const crown = high + 57;
  // Reject a blocked line to the shoulders of the fork from either ridge mark.
  function eye(range: number) {
    const cameraS = doorS + range;
    const h = sample(cameraS, doorU) + (range === 1000 ? 12 : 9);
    for (let d = 2; d < range; d += 2) {
      const t = d / (range + 8);
      const ground = sample(cameraS - d, doorU + 24 * t);
      if (!(ground < h + (crown - 19 - h) * t)) return Number.NaN;
    }
    return h;
  }
  const approach = eye(200),
    overlook = eye(1000);
  if (!Number.isFinite(approach) || !Number.isFinite(overlook)) return null;
  return { s, u, base: low - 1, crown, approach, overlook };
}

// One silhouette at all distances. The stone fins flare apart with height.
// Shear after welding, applying the inverse transpose to each surface normal.
export function buildCondenser(site: RidgeSite) {
  const vertices: number[] = [],
    indices: number[] = [];
  const deck = site.crown - site.base - 57;
  const builder = new SmoothMeshBuilder();
  function course(
    y: number,
    z: number,
    top: number,
    rx: number,
    ry: number,
    taper: number,
    metal = false,
  ) {
    addChamferedPrismZ(builder, {
      cy: y,
      z0: z,
      z1: top,
      rx0: rx * Math.SQRT2,
      ry0: ry * Math.SQRT2,
      rx1: rx * taper * Math.SQRT2,
      ry1: ry * taper * Math.SQRT2,
      sides: 4,
      phaseRad: Math.PI / 4,
      tagA: metal ? 0.62 : 0,
      tagB: 0,
    });
  }
  course(0, 0, deck + 1, 5.8, 11.8, 0.92);
  course(0, deck + 1, deck + 2.4, 5.2, 10.9, 0.89);
  for (const z of [12, 29]) {
    course(0, deck + z, deck + z + 0.85, 1.3, 6 + z * 0.12, 1, true);
  }
  builder.flush(vertices, indices, 35);
  for (const sign of [-1, 1]) {
    const fin = new SmoothMeshBuilder();
    const top = sign === 1 ? 57 : 53;
    const start = vertices.length;
    for (const [bottom, upper, width, tip, zone] of [
      [2.4, 8, 4.4, 3.65, 0],
      [8, top - 4, 3.65, 1.65, 0],
      [top - 4, top - 3, 1.85, 1.85, 0.64],
      [top - 3, top, 1.63, 1.32, 0],
    ] as const) {
      addChamferedPrismZ(fin, {
        cy: sign * 5.2,
        z0: deck + bottom,
        z1: deck + upper,
        rx0: width * 1.22,
        ry0: width,
        rx1: tip * 1.22,
        ry1: tip,
        sides: 8,
        phaseRad: Math.PI / 8,
        tagA: zone,
        tagB: 0,
      });
    }
    // Twin bronze collectors run down the outer edge. Recess the inner
    // edge so the gap stays clear even where the shafts are widest.
    for (const face of [-1, 1]) {
      addChamferedPrismZ(fin, {
        cx: face * 1.45,
        cy: sign * 6.8,
        z0: deck + 8,
        z1: deck + top - 2.9,
        rx0: 0.54,
        ry0: 0.58,
        rx1: 0.33,
        ry1: 0.36,
        sides: 6,
        tagA: 0.68,
        tagB: 0,
      });
    }
    for (const z of [12, 29]) {
      const width = 3.65 - (2 * (z - 8)) / (top - 12);
      addChamferedPrismZ(fin, {
        cy: sign * 5.2,
        z0: deck + z - 0.16,
        z1: deck + z + 1,
        rx0: width * 1.33,
        ry0: width * 1.1,
        rx1: width * 1.31,
        ry1: width * 1.08,
        sides: 8,
        phaseRad: Math.PI / 8,
        tagA: 0.56,
        tagB: 0,
      });
    }
    fin.flush(vertices, indices, 35);
    const shear = sign * 0.12;
    for (let i = start; i < vertices.length; i += 8) {
      vertices[i + 1] = (vertices[i + 1] as number) + shear * ((vertices[i + 2] as number) - deck);
      const nx = vertices[i + 4] as number,
        ny = vertices[i + 5] as number,
        nz = (vertices[i + 6] as number) - shear * ny;
      const inv = 1 / Math.hypot(nx, ny, nz);
      vertices[i + 4] = nx * inv;
      vertices[i + 5] = ny * inv;
      vertices[i + 6] = nz * inv;
    }
  }
  return { vertices: new Float32Array(vertices), indices: new Uint32Array(indices) };
}
