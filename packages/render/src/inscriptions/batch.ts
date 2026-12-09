// Zero-allocation Float64 culling and packing for multi-glyph builders' inscription OBB decals.
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import {
  INSCRIPTION_DRAW_DISTANCE_M,
  INSCRIPTION_INSTANCE_FLOATS,
  type InscriptionRenderItem,
  LORE_CONCEPT_IDS,
  LORE_CONCEPT_INDEX,
  type LoreConceptId,
  MAX_VISIBLE_INSCRIPTIONS,
} from './types.ts';

export interface InscriptionPackScratch {
  readonly maxVisible: number;
  readonly instanceData: Float32Array;
  readonly selIdx: Int32Array;
  readonly selDistSq: Float64Array;
}

export function createInscriptionPackScratch(
  maxVisible = MAX_VISIBLE_INSCRIPTIONS,
): InscriptionPackScratch {
  return {
    maxVisible,
    instanceData: new Float32Array(maxVisible * INSCRIPTION_INSTANCE_FLOATS),
    selIdx: new Int32Array(maxVisible),
    selDistSq: new Float64Array(maxVisible),
  };
}

function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return Math.max(lo, Math.min(hi, x));
}

function normalize3(
  vx: number,
  vy: number,
  vz: number,
  fx: number,
  fy: number,
  fz: number,
): [number, number, number] {
  const len = Math.hypot(vx, vy, vz);
  if (len <= 1e-6) return [fx, fy, fz];
  const inv = 1 / len;
  return [vx * inv, vy * inv, vz * inv];
}

function buildBasis(
  normalIn: readonly [number, number, number] | undefined,
  tangentIn: readonly [number, number, number] | undefined,
): {
  tx: number;
  ty: number;
  tz: number;
  bx: number;
  by: number;
  bz: number;
  nx: number;
  ny: number;
  nz: number;
} {
  const [nx, ny, nz] = normalIn
    ? normalize3(normalIn[0], normalIn[1], normalIn[2], -1, 0, 0)
    : [-1, 0, 0];

  // Pick a clean reading axis orthogonal to normal (preferring +u / horizontal along wall).
  let rtx: number;
  let rty: number;
  let rtz: number;
  if (tangentIn) {
    [rtx, rty, rtz] = tangentIn;
  } else if (Math.abs(nz) > 0.92) {
    // Ground floor slab: read along +s/+u with tangent pointing +s.
    rtx = 1;
    rty = 0;
    rtz = 0;
  } else {
    // Upright monolith wall: horizontal tangent cross([0, 0, 1], normal) -> right-reading axis.
    rtx = -ny;
    rty = nx;
    rtz = 0;
  }

  // Guaranteed unit fallback strictly orthogonal to `normal` if `tangentIn` is collinear or degenerate.
  const fbRawX = Math.abs(ny) > 0.9 ? 1 : 0;
  const fbRawY = Math.abs(ny) > 0.9 ? 0 : 1;
  const fbDot = fbRawX * nx + fbRawY * ny;
  const [ftx, fty, ftz] = normalize3(
    fbRawX - fbDot * nx,
    fbRawY - fbDot * ny,
    -fbDot * nz,
    1,
    0,
    0,
  );

  // Gram-Schmidt orthogonalize tangent against normal.
  const dotTN = rtx * nx + rty * ny + rtz * nz;
  const [tx, ty, tz] = normalize3(
    rtx - dotTN * nx,
    rty - dotTN * ny,
    rtz - dotTN * nz,
    ftx,
    fty,
    ftz,
  );

  // Right-handed bitangent (`+v` up on plaque) = cross(normal, tangent).
  let bx = ny * tz - nz * ty;
  let by = nz * tx - nx * tz;
  let bz = nx * ty - ny * tx;
  [bx, by, bz] = normalize3(bx, by, bz, 0, 0, 1);

  return { tx, ty, tz, bx, by, bz, nx, ny, nz };
}

/**
 * Selects up to `MAX_VISIBLE_INSCRIPTIONS` bands nearest `camPos`, wrapping along `circumferenceM`
 * in Float64 via `deltaPosS`, and packs sorted `96 B` GPU instance records into `scratch`.
 */
export function packVisibleInscriptionsInto(
  items: readonly InscriptionRenderItem[],
  camPos: Readonly<RingPos>,
  circumferenceM: number,
  decodedConcepts: ReadonlySet<string>,
  scratch: InscriptionPackScratch,
  motionScale: number,
  maxDistM = INSCRIPTION_DRAW_DISTANCE_M,
): number {
  if (items.length === 0 || !(maxDistM > 0) || !(circumferenceM > 0)) return 0;
  if (
    !Number.isFinite(camPos.ts0) ||
    !Number.isFinite(camPos.s) ||
    !Number.isFinite(camPos.u) ||
    !Number.isFinite(camPos.h)
  ) {
    return 0;
  }

  const cap = scratch.maxVisible;
  const selIdx = scratch.selIdx;
  const selDistSq = scratch.selDistSq;
  const maxDistSq = maxDistM * maxDistM;

  let count = 0;
  let worstPos = 0;
  let worstDistSq = -1;

  for (let i = 0; i < items.length; i++) {
    const item = items[i] as InscriptionRenderItem;
    if (item.concepts.length === 0) continue;
    const ds = deltaPosS(camPos, item.pos, circumferenceM);
    const du = item.pos.u - camPos.u;
    const dh = item.pos.h - camPos.h;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) continue;

    const dSq = ds * ds + du * du + dh * dh;
    if (dSq > maxDistSq) continue;

    if (count < cap) {
      selIdx[count] = i;
      selDistSq[count] = dSq;
      if (dSq > worstDistSq) {
        worstDistSq = dSq;
        worstPos = count;
      }
      count++;
    } else if (dSq < worstDistSq) {
      selIdx[worstPos] = i;
      selDistSq[worstPos] = dSq;
      worstDistSq = -1;
      for (let k = 0; k < cap; k++) {
        const kd = selDistSq[k] ?? 0;
        if (kd > worstDistSq) {
          worstDistSq = kd;
          worstPos = k;
        }
      }
    }
  }

  if (count === 0) return 0;

  const out = scratch.instanceData;
  for (let k = 0; k < count; k++) {
    const item = items[selIdx[k] as number] as InscriptionRenderItem;
    const ds = deltaPosS(camPos, item.pos, circumferenceM);
    const du = item.pos.u - camPos.u;
    const dh = item.pos.h - camPos.h;

    const glyphCount = Math.min(4, item.concepts.length);
    const glyphSizeM = clamp(item.glyphSizeM ?? 0.75, 0.3, 3.5);
    const halfHeightM = glyphSizeM * 0.5;
    const halfWidthM = glyphSizeM * glyphCount * 0.5;
    const halfDepthM = clamp(item.depthHalfM ?? 0.45, 0.12, 2.0);
    const weather = clamp(item.weathering ?? 0.25, 0, 1);

    let packedSlots = 0;
    let decodedMask = 0;
    let mult = 1;
    for (let g = 0; g < glyphCount; g++) {
      const concept = item.concepts[g];
      const slot = concept ? (LORE_CONCEPT_INDEX[concept] ?? 0) : 0;
      packedSlots += slot * mult;
      mult *= 32;
      if (concept && decodedConcepts.has(concept)) {
        decodedMask |= 1 << g;
      }
    }

    const basis = buildBasis(item.normal, item.tangent);
    const inlay = item.inlayRgb ?? [0.88, 0.64, 0.24];
    const base = k * INSCRIPTION_INSTANCE_FLOATS;

    // 0: centerHalfWidth (camera-relative center + band half-width m)
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = dh;
    out[base + 3] = halfWidthM;

    // 1: tangentDepth
    out[base + 4] = basis.tx;
    out[base + 5] = basis.ty;
    out[base + 6] = basis.tz;
    out[base + 7] = halfDepthM;

    // 2: bitangentHalfHeight
    out[base + 8] = basis.bx;
    out[base + 9] = basis.by;
    out[base + 10] = basis.bz;
    out[base + 11] = halfHeightM;

    // 3: normalPackedGlyphs (4x5-bit slot indices exactly representable in f32 < 2^20)
    out[base + 12] = basis.nx;
    out[base + 13] = basis.ny;
    out[base + 14] = basis.nz;
    out[base + 15] = packedSlots;

    // 4: glyphMeta
    out[base + 16] = glyphCount;
    out[base + 17] = decodedMask;
    out[base + 18] = weather;
    out[base + 19] = motionScale;

    // 5: inlayTone (warm decoded alloy RGB + unused alpha slot)
    out[base + 20] = clamp(inlay[0], 0.05, 1.0);
    out[base + 21] = clamp(inlay[1], 0.05, 1.0);
    out[base + 22] = clamp(inlay[2], 0.05, 1.0);
    out[base + 23] = 1.0;
  }

  return count;
}

/** Deterministic procedural inscription placements near `center` for tests and workbenches. */
export function generateProceduralInscriptions(
  ring: RingSpec,
  center: Readonly<RingPos>,
  count: number,
  radiusM = 110,
): InscriptionRenderItem[] {
  const s32 = Number(BigInt.asUintN(32, ring.seed)) >>> 0;
  let state = (s32 ^ 0x517cc1b7) >>> 0;
  const next = () => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
    return state / 4294967296;
  };

  const items: InscriptionRenderItem[] = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / Math.max(1, count)) * Math.PI * 2 + next() * 0.25;
    const dist = 8 + next() * (radiusM - 8);
    const len = 2 + (i % 3); // 2..4 concepts
    const concepts: LoreConceptId[] = [];
    for (let g = 0; g < len; g++) {
      const idx = (i * 7 + g * 5 + Math.floor(next() * 11)) % LORE_CONCEPT_IDS.length;
      const c = LORE_CONCEPT_IDS[idx];
      if (c) concepts.push(c);
    }
    const ds = Math.cos(angle) * dist;
    const du = Math.sin(angle) * dist;
    items.push({
      siteId: `proc-inscription-${i}`,
      pos: { ts0: center.ts0, s: center.s + ds, u: center.u + du, h: center.h },
      concepts,
      normal: [-Math.cos(angle), -Math.sin(angle), 0],
      glyphSizeM: 0.72 + (i % 4) * 0.14,
      weathering: 0.12 + (i % 5) * 0.15,
    });
  }
  return items;
}
