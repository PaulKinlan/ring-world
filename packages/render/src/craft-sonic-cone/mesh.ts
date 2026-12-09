// Pure deterministic 3D geometry generator for CraftSonicConePass:
// concentric Prandtl-Glauert Mach vapor cones + 3 biconic afterburner shock-diamond rings
// (`?flags=craft-sonic-cone`, Refs #736). Zero Math.random, zero GPU dependencies.

/** Vertex layout stride in float32 elements (`aGeom: vec4f` + `aAttrs: vec4f`). */
export const SONIC_CONE_VERTEX_FLOATS = 8;
/** Vertex layout stride in bytes (`32 B`, strictly 16-byte aligned). */
export const SONIC_CONE_VERTEX_BYTES = SONIC_CONE_VERTEX_FLOATS * 4;

/** Circumferential segments on outer & inner Mach vapor cones. */
export const SONIC_CONE_RADIAL_SEGMENTS = 36;
/** Axial subdivisions on outer Prandtl-Glauert vapor cone. */
export const SONIC_CONE_OUTER_AXIAL_STEPS = 8;
/** Axial subdivisions on inner condensation core cone. */
export const SONIC_CONE_INNER_AXIAL_STEPS = 5;
/** Number of cascading afterburner shock-diamond rings behind the exhaust nozzle. */
export const SONIC_CONE_SHOCK_RING_COUNT = 3;
/** Circumferential segments on each afterburner shock-diamond ring. */
export const SONIC_CONE_RING_RADIAL_SEGMENTS = 24;

export interface SonicConeMeshData {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly triangleCount: number;
}

const TWO_PI = Math.PI * 2;

const SHOCK_RING_CONFIGS: readonly {
  readonly centerAxial: number;
  readonly halfLen: number;
  readonly peakRadius: number;
}[] = [
  { centerAxial: -0.24, halfLen: 0.085, peakRadius: 1.0 },
  { centerAxial: -0.49, halfLen: 0.075, peakRadius: 0.78 },
  { centerAxial: -0.74, halfLen: 0.065, peakRadius: 0.56 },
];

/**
 * Builds the closed, indexed 3D Mach vapor cone + afterburner shock-diamond mesh.
 *
 * Per-vertex layout (`8 x f32` = `32 B`):
 * - `[0..3] aGeom`: `(axialPos, cosTheta, sinTheta, radialProfile)`
 * - `[4..7] aAttrs`: `(phiRad, vAxial, partId, subIdx)`
 *   where `partId`: `0` = outer vapor cone, `1` = inner condensation core, `2` = shock diamond.
 */
export function buildSonicConeMesh(): SonicConeMeshData {
  const outerCols = SONIC_CONE_RADIAL_SEGMENTS + 1;
  const outerRows = SONIC_CONE_OUTER_AXIAL_STEPS + 1;
  const innerCols = SONIC_CONE_RADIAL_SEGMENTS + 1;
  const innerRows = SONIC_CONE_INNER_AXIAL_STEPS + 1;
  const ringCols = SONIC_CONE_RING_RADIAL_SEGMENTS + 1;
  const ringRows = 4; // leading pinch -> front bevel -> hot ridge -> aft pinch

  const vertexCount =
    outerCols * outerRows +
    innerCols * innerRows +
    SONIC_CONE_SHOCK_RING_COUNT * ringCols * ringRows;

  const indexCount =
    SONIC_CONE_RADIAL_SEGMENTS * SONIC_CONE_OUTER_AXIAL_STEPS * 6 +
    SONIC_CONE_RADIAL_SEGMENTS * SONIC_CONE_INNER_AXIAL_STEPS * 6 +
    SONIC_CONE_SHOCK_RING_COUNT * SONIC_CONE_RING_RADIAL_SEGMENTS * (ringRows - 1) * 6;

  const vertices = new Float32Array(vertexCount * SONIC_CONE_VERTEX_FLOATS);
  const indices = new Uint16Array(indexCount);

  let vCursor = 0;
  let iCursor = 0;

  const pushVertex = (
    axialPos: number,
    cosT: number,
    sinT: number,
    radialProfile: number,
    phiRad: number,
    vAxial: number,
    partId: number,
    subIdx: number,
  ): void => {
    const o = vCursor * SONIC_CONE_VERTEX_FLOATS;
    vertices[o] = axialPos;
    vertices[o + 1] = cosT;
    vertices[o + 2] = sinT;
    vertices[o + 3] = radialProfile;
    vertices[o + 4] = phiRad;
    vertices[o + 5] = vAxial;
    vertices[o + 6] = partId;
    vertices[o + 7] = subIdx;
    vCursor++;
  };

  const emitGridIndices = (baseVertex: number, radialSegs: number, axialSteps: number): void => {
    const stride = radialSegs + 1;
    for (let r = 0; r < axialSteps; r++) {
      const row0 = baseVertex + r * stride;
      const row1 = row0 + stride;
      for (let c = 0; c < radialSegs; c++) {
        const a = row0 + c;
        const b = a + 1;
        const d = row1 + c;
        const e = d + 1;
        indices[iCursor++] = a;
        indices[iCursor++] = d;
        indices[iCursor++] = b;
        indices[iCursor++] = b;
        indices[iCursor++] = d;
        indices[iCursor++] = e;
      }
    }
  };

  // Part 0: Outer Prandtl-Glauert Mach vapor condensation cone.
  const outerBase = vCursor;
  for (let r = 0; r < outerRows; r++) {
    const v = r / SONIC_CONE_OUTER_AXIAL_STEPS;
    const axialPos = -v;
    // Blunt condensation collar curving into a swept Mach cone skirt.
    const radialProfile = 0.06 + 0.94 * (0.3 * v + 0.7 * Math.sqrt(v));
    for (let c = 0; c < outerCols; c++) {
      const closed = c === SONIC_CONE_RADIAL_SEGMENTS;
      const phi = closed ? TWO_PI : (c / SONIC_CONE_RADIAL_SEGMENTS) * TWO_PI;
      const cosT = closed ? 1 : Math.cos(phi);
      const sinT = closed ? 0 : Math.sin(phi);
      pushVertex(axialPos, cosT, sinT, radialProfile, phi, v, 0, 0);
    }
  }
  emitGridIndices(outerBase, SONIC_CONE_RADIAL_SEGMENTS, SONIC_CONE_OUTER_AXIAL_STEPS);

  // Part 1: Inner high-density condensation core cone (nested volumetric collar).
  const innerBase = vCursor;
  for (let r = 0; r < innerRows; r++) {
    const v = r / SONIC_CONE_INNER_AXIAL_STEPS;
    const axialPos = -0.06 - 0.64 * v;
    const radialProfile = 0.04 + 0.6 * (0.35 * v + 0.65 * Math.sqrt(v));
    for (let c = 0; c < innerCols; c++) {
      const closed = c === SONIC_CONE_RADIAL_SEGMENTS;
      const phi = closed ? TWO_PI : (c / SONIC_CONE_RADIAL_SEGMENTS) * TWO_PI;
      const cosT = closed ? 1 : Math.cos(phi);
      const sinT = closed ? 0 : Math.sin(phi);
      pushVertex(axialPos, cosT, sinT, radialProfile, phi, v, 1, 0);
    }
  }
  emitGridIndices(innerBase, SONIC_CONE_RADIAL_SEGMENTS, SONIC_CONE_INNER_AXIAL_STEPS);

  // Part 2: 3 cascading biconic afterburner shock-diamond rings along the exhaust axis.
  const ringV: readonly number[] = [0.0, 0.36, 0.64, 1.0];
  const ringProfile: readonly number[] = [0.14, 1.0, 0.88, 0.12];
  for (let s = 0; s < SONIC_CONE_SHOCK_RING_COUNT; s++) {
    const cfg = SHOCK_RING_CONFIGS[s];
    if (!cfg) continue;
    const ringBase = vCursor;
    for (let r = 0; r < ringRows; r++) {
      const v = ringV[r] ?? 0;
      const axialPos = cfg.centerAxial + (0.5 - v) * (2 * cfg.halfLen);
      const radialProfile = cfg.peakRadius * (ringProfile[r] ?? 0);
      for (let c = 0; c < ringCols; c++) {
        const closed = c === SONIC_CONE_RING_RADIAL_SEGMENTS;
        const phi = closed ? TWO_PI : (c / SONIC_CONE_RING_RADIAL_SEGMENTS) * TWO_PI;
        const cosT = closed ? 1 : Math.cos(phi);
        const sinT = closed ? 0 : Math.sin(phi);
        pushVertex(axialPos, cosT, sinT, radialProfile, phi, v, 2, s);
      }
    }
    emitGridIndices(ringBase, SONIC_CONE_RING_RADIAL_SEGMENTS, ringRows - 1);
  }

  return {
    vertices,
    indices,
    vertexCount: vCursor,
    indexCount: iCursor,
    triangleCount: iCursor / 3,
  };
}
