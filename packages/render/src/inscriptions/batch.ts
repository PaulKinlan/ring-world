// Zero-allocation Float64 culling and packing for multi-glyph builders' inscription OBB decals.
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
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
  const c = Math.max(lo, Math.min(hi, x));
  return c === 0 ? 0 : c;
}

/**
 * Overflow-safe wrapped along-ring arc coordinate `s in [0, circ)` for extreme `ts0`.
 */
export function wrapInscriptionAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circ: number,
): number {
  if (
    !(circ > 0) ||
    !Number.isFinite(circ) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  const tilesPerCirc = circ / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0 && Number.isInteger(tilesPerCirc)) {
    const wrappedTiles = floorMod(pos.ts0, tilesPerCirc);
    const wrapped = floorMod(wrappedTiles * TILE_BASE_M + pos.s, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
  }
  const direct = absS(pos as RingPos);
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
  }
  const reducedTiles = floorMod(pos.ts0, circ);
  const wrapped = floorMod(reducedTiles * TILE_BASE_M + pos.s, circ);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
}

/**
 * Overflow-safe shortest signed along-ring delta `to - from` in `[-circ / 2, circ / 2]`.
 */
export function safeInscriptionDeltaS(
  from: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  to: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circ: number,
): number {
  if (!(circ > 0) || !Number.isFinite(circ)) return Number.NaN;
  const direct = deltaPosS(from as RingPos, to as RingPos, circ);
  if (Number.isFinite(direct)) return direct;
  const a = wrapInscriptionAbsS(from, circ);
  const b = wrapInscriptionAbsS(to, circ);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  let d = b - a;
  const half = circ * 0.5;
  if (d > half) d -= circ;
  else if (d < -half) d += circ;
  return d === 0 ? 0 : d;
}

/**
 * Normalized O'Neill Option B land+window band-pair count for inscription exclusion.
 * Defaults `generator: 'oneill-banded-v1'` (trimmed, case-insensitive) with omitted `bands` to 3
 * while preserving explicit finite `bands` (including `0`).
 */
export function inscriptionOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (!ring || typeof ring !== 'object' || !isCappedCylinder(ring)) return 0;
  const base = windowBandPairCount(ring);
  if (base > 0) return base;
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (gen === 'oneill-banded-v1' && ring.bands === undefined) {
    return 3;
  }
  return 0;
}

const DEFAULT_INLAY: readonly [number, number, number] = [0.88, 0.64, 0.24];
const WINDOW_STRIP_MARGIN = 0.015;

/**
 * True when `pos` (or its `+-halfSpanM` circumferential extent) falls inside an O'Neill Option B
 * recessed glass window strip (normalizes both even `6` and odd `3` band counts -> `3L+3W`,
 * and defaults omitted `bands` on `'oneill-banded-v1'` to `3`).
 */
export function isInscriptionInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Readonly<RingPos>,
  halfSpanM = 0,
): boolean {
  const pairs = inscriptionOneillBandPairCount(ring);
  if (!ring || pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || !(circ > 0)) return false;
  const wrappedS = wrapInscriptionAbsS(pos, circ);
  if (!Number.isFinite(wrappedS)) return false;
  const safeHalfSpan = Number.isFinite(halfSpanM) ? Math.max(0, halfSpanM) : 0;
  const margin = WINDOW_STRIP_MARGIN + safeHalfSpan / circ;
  const sNorm = wrappedS / circ;
  if (floorMod(sNorm * pairs, 1) >= 0.5) return true;
  if (floorMod(floorMod(sNorm + margin, 1) * pairs, 1) >= 0.5) return true;
  if (floorMod(floorMod(sNorm - margin, 1) * pairs, 1) >= 0.5) return true;
  return false;
}

interface BasisScratch {
  tx: number;
  ty: number;
  tz: number;
  bx: number;
  by: number;
  bz: number;
  nx: number;
  ny: number;
  nz: number;
}

const basisScratch: BasisScratch = {
  tx: 0,
  ty: 1,
  tz: 0,
  bx: 0,
  by: 0,
  bz: 1,
  nx: -1,
  ny: 0,
  nz: 0,
};

function buildBasisInto(
  normalIn: readonly [number, number, number] | undefined,
  tangentIn: readonly [number, number, number] | undefined,
  out: BasisScratch,
): void {
  let nx = -1;
  let ny = 0;
  let nz = 0;
  if (normalIn) {
    const nLen = Math.hypot(normalIn[0], normalIn[1], normalIn[2]);
    if (Number.isFinite(nLen) && nLen > 1e-6) {
      const inv = 1 / nLen;
      nx = normalIn[0] * inv;
      ny = normalIn[1] * inv;
      nz = normalIn[2] * inv;
    }
  }

  // Pick a clean reading axis orthogonal to normal (preferring +u / horizontal along wall).
  let rtx: number;
  let rty: number;
  let rtz: number;
  if (tangentIn) {
    rtx = tangentIn[0];
    rty = tangentIn[1];
    rtz = tangentIn[2];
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
  let ftx = fbRawX - fbDot * nx;
  let fty = fbRawY - fbDot * ny;
  let ftz = -fbDot * nz;
  const fbLen = Math.hypot(ftx, fty, ftz);
  if (Number.isFinite(fbLen) && fbLen > 1e-6) {
    const inv = 1 / fbLen;
    ftx *= inv;
    fty *= inv;
    ftz *= inv;
  } else {
    ftx = 1;
    fty = 0;
    ftz = 0;
  }

  // Gram-Schmidt orthogonalize tangent against normal.
  const dotTN = rtx * nx + rty * ny + rtz * nz;
  let tx = rtx - dotTN * nx;
  let ty = rty - dotTN * ny;
  let tz = rtz - dotTN * nz;
  const tLen = Math.hypot(tx, ty, tz);
  if (Number.isFinite(tLen) && tLen > 1e-6) {
    const inv = 1 / tLen;
    tx *= inv;
    ty *= inv;
    tz *= inv;
  } else {
    tx = ftx;
    ty = fty;
    tz = ftz;
  }

  // Right-handed bitangent (`+v` up on plaque) = cross(normal, tangent).
  let bx = ny * tz - nz * ty;
  let by = nz * tx - nx * tz;
  let bz = nx * ty - ny * tx;
  const bLen = Math.hypot(bx, by, bz);
  if (Number.isFinite(bLen) && bLen > 1e-6) {
    const inv = 1 / bLen;
    bx *= inv;
    by *= inv;
    bz *= inv;
  } else {
    bx = 0;
    by = 0;
    bz = 1;
  }

  out.tx = tx;
  out.ty = ty;
  out.tz = tz;
  out.bx = bx;
  out.by = by;
  out.bz = bz;
  out.nx = nx;
  out.ny = ny;
  out.nz = nz;
}

export interface InscriptionFrustum {
  fx: number;
  fy: number;
  fz: number;
  rx: number;
  ry: number;
  ux: number;
  uy: number;
  uz: number;
  tanHalfX: number;
  tanHalfY: number;
  secHalfX: number;
  secHalfY: number;
}

export function createInscriptionFrustum(): InscriptionFrustum {
  return {
    fx: 1,
    fy: 0,
    fz: 0,
    rx: 0,
    ry: 1,
    ux: 0,
    uy: 0,
    uz: 1,
    tanHalfX: 1,
    tanHalfY: 1,
    secHalfX: Math.SQRT2,
    secHalfY: Math.SQRT2,
  };
}

/**
 * Updates `out` with left-handed Arcward camera frustum planes matching `frame/camera.ts:viewProjection`,
 * adding a tiny 0.02 tan-padding for TAA sub-pixel jitter safety.
 */
export function updateInscriptionFrustum(
  yaw: number,
  pitch: number,
  fovRad: number,
  aspect: number,
  out: InscriptionFrustum,
): InscriptionFrustum {
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const safeFov =
    Number.isFinite(fovRad) && fovRad > 0 && fovRad < Math.PI
      ? Math.min(Math.PI - 0.01, Math.max(0.01, fovRad))
      : 1.2;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);

  out.fx = cp * cy;
  out.fy = cp * sy;
  out.fz = sp;
  out.rx = -sy;
  out.ry = cy;
  out.ux = -sp * cy;
  out.uy = -sp * sy;
  out.uz = cp;

  const tanHalfY = Math.tan(safeFov * 0.5) + 0.02;
  const tanHalfX = tanHalfY * safeAspect + 0.02;
  out.tanHalfY = tanHalfY;
  out.tanHalfX = tanHalfX;
  out.secHalfY = Math.hypot(1, tanHalfY);
  out.secHalfX = Math.hypot(1, tanHalfX);
  return out;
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
  ring?: RingSpec | null,
  frustum?: InscriptionFrustum | null,
): number {
  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    !Number.isFinite(maxDistM) ||
    !(maxDistM > 0) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return 0;
  }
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

  const checkOneillWindow = Boolean(ring && inscriptionOneillBandPairCount(ring) > 0);
  const useFrustum = Boolean(frustum);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item?.pos || !Array.isArray(item.concepts) || item.concepts.length === 0) continue;
    const ds = safeInscriptionDeltaS(camPos, item.pos, circumferenceM);
    const du = item.pos.u - camPos.u;
    const dh = item.pos.h - camPos.h;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) continue;

    const dSq = ds * ds + du * du + dh * dh;
    if (!(dSq <= maxDistSq)) continue;

    const glyphCount = Math.min(4, item.concepts.length);
    const glyphSizeM = clamp(item.glyphSizeM ?? 0.75, 0.3, 3.5);
    if (useFrustum && frustum) {
      const halfHeightM = glyphSizeM * 0.5;
      const halfWidthM = halfHeightM * glyphCount;
      const halfDepthM = clamp(item.depthHalfM ?? 0.45, 0.12, 2.0);
      const boundR = Math.hypot(halfWidthM, halfHeightM, halfDepthM) + 0.05;
      const fwd = ds * frustum.fx + du * frustum.fy + dh * frustum.fz;
      if (fwd < -boundR) continue;
      const depthPos = Math.max(fwd, 0);
      const side = Math.abs(ds * frustum.rx + du * frustum.ry);
      if (side > depthPos * frustum.tanHalfX + boundR * frustum.secHalfX) continue;
      const vert = Math.abs(ds * frustum.ux + du * frustum.uy + dh * frustum.uz);
      if (vert > depthPos * frustum.tanHalfY + boundR * frustum.secHalfY) continue;
    }

    if (checkOneillWindow) {
      const bandHalfSpan = glyphSizeM * glyphCount * 0.5;
      if (isInscriptionInOneillWindow(ring, item.pos, bandHalfSpan)) continue;
    }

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
    const ds = safeInscriptionDeltaS(camPos, item.pos, circumferenceM);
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
      const slot =
        typeof concept === 'string' && Object.hasOwn(LORE_CONCEPT_INDEX, concept)
          ? LORE_CONCEPT_INDEX[concept as LoreConceptId]
          : 0;
      packedSlots += slot * mult;
      mult *= 32;
      if (typeof concept === 'string' && decodedConcepts.has(concept)) {
        decodedMask |= 1 << g;
      }
    }

    buildBasisInto(item.normal, item.tangent, basisScratch);
    const inlay = item.inlayRgb ?? DEFAULT_INLAY;
    const base = k * INSCRIPTION_INSTANCE_FLOATS;

    // 0: centerHalfWidth (camera-relative center + band half-width m)
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = dh;
    out[base + 3] = halfWidthM;

    // 1: tangentDepth
    out[base + 4] = basisScratch.tx;
    out[base + 5] = basisScratch.ty;
    out[base + 6] = basisScratch.tz;
    out[base + 7] = halfDepthM;

    // 2: bitangentHalfHeight
    out[base + 8] = basisScratch.bx;
    out[base + 9] = basisScratch.by;
    out[base + 10] = basisScratch.bz;
    out[base + 11] = halfHeightM;

    // 3: normalPackedGlyphs (4x5-bit slot indices exactly representable in f32 < 2^20)
    out[base + 12] = basisScratch.nx;
    out[base + 13] = basisScratch.ny;
    out[base + 14] = basisScratch.nz;
    out[base + 15] = packedSlots;

    // 4: glyphMeta
    out[base + 16] = glyphCount;
    out[base + 17] = decodedMask;
    out[base + 18] = weather;
    out[base + 19] = clamp(motionScale, 0, 1);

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
  spreadHalfAngleRad = Math.PI,
): InscriptionRenderItem[] {
  const s32 = Number(BigInt.asUintN(32, ring.seed)) >>> 0;
  let state = (s32 ^ 0x517cc1b7) >>> 0;
  const next = () => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
    return state / 4294967296;
  };

  const safeSpread =
    Number.isFinite(spreadHalfAngleRad) && spreadHalfAngleRad > 0
      ? Math.min(Math.PI, spreadHalfAngleRad)
      : Math.PI;
  const fullCircle = safeSpread >= Math.PI - 1e-4;

  const items: InscriptionRenderItem[] = [];
  const checkWindow = inscriptionOneillBandPairCount(ring) > 0;
  const maxAttempts = Math.max(count, count * 4);
  for (let attempt = 0; attempt < maxAttempts && items.length < count; attempt++) {
    const i = items.length;
    const frac = fullCircle
      ? attempt / Math.max(1, count)
      : (attempt + 0.5) / Math.max(1, count) - 0.5;
    const angle = fullCircle
      ? frac * Math.PI * 2 + next() * 0.25
      : frac * (safeSpread * 2) + (next() - 0.5) * 0.04;
    const dist = 8 + next() * (radiusM - 8);
    const len = 2 + (attempt % 3); // 2..4 concepts
    const glyphSizeM = 0.72 + (attempt % 4) * 0.14;
    const ds = Math.cos(angle) * dist;
    const du = Math.sin(angle) * dist;
    const pos: RingPos = { ts0: center.ts0, s: center.s + ds, u: center.u + du, h: center.h };
    if (checkWindow && isInscriptionInOneillWindow(ring, pos, glyphSizeM * len * 0.5)) {
      continue;
    }
    const concepts: LoreConceptId[] = [];
    for (let g = 0; g < len; g++) {
      const idx = (i * 7 + g * 5 + Math.floor(next() * 11)) % LORE_CONCEPT_IDS.length;
      const c = LORE_CONCEPT_IDS[idx];
      if (c) concepts.push(c);
    }
    items.push({
      siteId: `proc-inscription-${i}`,
      pos,
      concepts,
      normal: [-Math.cos(angle), -Math.sin(angle), 0],
      glyphSizeM,
      weathering: 0.12 + (i % 5) * 0.15,
    });
  }
  return items;
}
