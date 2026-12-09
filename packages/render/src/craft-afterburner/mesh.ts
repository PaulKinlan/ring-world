// Pure deterministic 3D geometry generator for `CraftAfterburnerPass`
// (`?flags=craft-afterburner`, order 359):
// nested outer plasma sheath cone + incandescent inner core jet + 3 shock-node rings.
// Zero Math.random, zero GPU dependencies.

/** Vertex layout stride in float32 elements (`aGeom: vec4f` + `aAttrs: vec4f`). */
export const AFTERBURNER_VERTEX_FLOATS = 8;
/** Vertex layout stride in bytes (`32 B`, strictly 16-byte aligned). */
export const AFTERBURNER_VERTEX_BYTES = AFTERBURNER_VERTEX_FLOATS * 4;

/** Circumferential segments on outer sheath and inner core plasma cones. */
export const AFTERBURNER_RADIAL_SEGMENTS = 28;
/** Axial subdivisions on outer nested plasma sheath cone. */
export const AFTERBURNER_OUTER_AXIAL_STEPS = 7;
/** Axial subdivisions on inner incandescent core jet cone. */
export const AFTERBURNER_INNER_AXIAL_STEPS = 5;
/** Number of glowing plasma shock-node rings trailing behind each drive nozzle. */
export const AFTERBURNER_SHOCK_NODE_COUNT = 3;
/** Circumferential segments on each shock-node ring. */
export const AFTERBURNER_NODE_RADIAL_SEGMENTS = 20;

export interface AfterburnerMeshData {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly triangleCount: number;
}

const TWO_PI = Math.PI * 2;

const SHOCK_NODE_CONFIGS: readonly {
  readonly centerAxial: number;
  readonly halfLen: number;
  readonly peakRadius: number;
}[] = [
  { centerAxial: -0.22, halfLen: 0.08, peakRadius: 1.0 },
  { centerAxial: -0.47, halfLen: 0.072, peakRadius: 0.78 },
  { centerAxial: -0.72, halfLen: 0.062, peakRadius: 0.56 },
];

/**
 * Builds the closed, indexed 3D volumetric afterburner plume + shock-node ring mesh
 * in normalized nozzle-local coordinates (shared cleanly between `flycycle` center drive
 * and instanced `ship` twin wing-mounted drives).
 *
 * Per-vertex layout (`8 x f32` = `32 B`):
 * - `[0..3] aGeom`: `(axialPos, cosTheta, sinTheta, radialProfile)`
 * - `[4..7] aAttrs`: `(phiRad, vAxial, partId, subIdx)`
 *   where `partId`: `0` = outer plasma sheath, `1` = inner core jet, `2` = shock-node ring.
 */
export function buildAfterburnerMesh(): AfterburnerMeshData {
  const outerCols = AFTERBURNER_RADIAL_SEGMENTS + 1;
  const outerRows = AFTERBURNER_OUTER_AXIAL_STEPS + 1;
  const innerCols = AFTERBURNER_RADIAL_SEGMENTS + 1;
  const innerRows = AFTERBURNER_INNER_AXIAL_STEPS + 1;
  const nodeCols = AFTERBURNER_NODE_RADIAL_SEGMENTS + 1;
  const nodeRows = 4; // leading pinch -> front bevel -> hot ridge -> aft pinch

  const vertexCount =
    outerCols * outerRows +
    innerCols * innerRows +
    AFTERBURNER_SHOCK_NODE_COUNT * nodeCols * nodeRows;

  const indexCount =
    AFTERBURNER_RADIAL_SEGMENTS * AFTERBURNER_OUTER_AXIAL_STEPS * 6 +
    AFTERBURNER_RADIAL_SEGMENTS * AFTERBURNER_INNER_AXIAL_STEPS * 6 +
    AFTERBURNER_SHOCK_NODE_COUNT * AFTERBURNER_NODE_RADIAL_SEGMENTS * (nodeRows - 1) * 6;

  const vertices = new Float32Array(vertexCount * AFTERBURNER_VERTEX_FLOATS);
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
    const o = vCursor * AFTERBURNER_VERTEX_FLOATS;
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

  // Part 0: Outer ion thruster plasma sheath (bell mouth expanding briefly then tapering aft).
  const outerBase = vCursor;
  for (let r = 0; r < outerRows; r++) {
    const v = r / AFTERBURNER_OUTER_AXIAL_STEPS;
    const axialPos = -v;
    const bellSwell = Math.sin(Math.min(1, v * 1.35) * Math.PI) * 0.24;
    const radialProfile = (0.72 + bellSwell) * (1 - 0.86 * v * v) + 0.06;
    for (let c = 0; c < outerCols; c++) {
      const closed = c === AFTERBURNER_RADIAL_SEGMENTS;
      const phi = closed ? TWO_PI : (c / AFTERBURNER_RADIAL_SEGMENTS) * TWO_PI;
      const cosT = closed ? 1 : Math.cos(phi);
      const sinT = closed ? 0 : Math.sin(phi);
      pushVertex(axialPos, cosT, sinT, radialProfile, phi, v, 0, 0);
    }
  }
  emitGridIndices(outerBase, AFTERBURNER_RADIAL_SEGMENTS, AFTERBURNER_OUTER_AXIAL_STEPS);

  // Part 1: Inner incandescent core plasma spear nested inside outer sheath.
  const innerBase = vCursor;
  for (let r = 0; r < innerRows; r++) {
    const v = r / AFTERBURNER_INNER_AXIAL_STEPS;
    const axialPos = -0.02 - 0.72 * v;
    const radialProfile = 0.44 * (1 - 0.88 * v) + 0.03;
    for (let c = 0; c < innerCols; c++) {
      const closed = c === AFTERBURNER_RADIAL_SEGMENTS;
      const phi = closed ? TWO_PI : (c / AFTERBURNER_RADIAL_SEGMENTS) * TWO_PI;
      const cosT = closed ? 1 : Math.cos(phi);
      const sinT = closed ? 0 : Math.sin(phi);
      pushVertex(axialPos, cosT, sinT, radialProfile, phi, v, 1, 0);
    }
  }
  emitGridIndices(innerBase, AFTERBURNER_RADIAL_SEGMENTS, AFTERBURNER_INNER_AXIAL_STEPS);

  // Part 2: 3 cascading biconic shock-node rings trailing along exhaust centerline.
  const nodeV: readonly number[] = [0.0, 0.36, 0.64, 1.0];
  const nodeProfile: readonly number[] = [0.16, 1.0, 0.86, 0.14];
  for (let s = 0; s < AFTERBURNER_SHOCK_NODE_COUNT; s++) {
    const cfg = SHOCK_NODE_CONFIGS[s];
    if (!cfg) continue;
    const nodeBase = vCursor;
    for (let r = 0; r < nodeRows; r++) {
      const v = nodeV[r] ?? 0;
      const axialPos = cfg.centerAxial + (0.5 - v) * (2 * cfg.halfLen);
      const radialProfile = cfg.peakRadius * (nodeProfile[r] ?? 0);
      for (let c = 0; c < nodeCols; c++) {
        const closed = c === AFTERBURNER_NODE_RADIAL_SEGMENTS;
        const phi = closed ? TWO_PI : (c / AFTERBURNER_NODE_RADIAL_SEGMENTS) * TWO_PI;
        const cosT = closed ? 1 : Math.cos(phi);
        const sinT = closed ? 0 : Math.sin(phi);
        pushVertex(axialPos, cosT, sinT, radialProfile, phi, v, 2, s);
      }
    }
    emitGridIndices(nodeBase, AFTERBURNER_NODE_RADIAL_SEGMENTS, nodeRows - 1);
  }

  return {
    vertices,
    indices,
    vertexCount: vCursor,
    indexCount: iCursor,
    triangleCount: iCursor / 3,
  };
}
