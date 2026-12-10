// Types, closed timbre/cadence render presets, zero-alloc camera-relative packer, and procedural
// CW-wound monolith geometry for Resonance Echo-Stones (`?flags=echo-stones`, Refs #193).
import {
  absS,
  deltaPosS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating Resonance Echo-Stones rendering (`?flags=echo-stones`). */
export const ECHO_STONES_FLAG = 'echo-stones';

/**
 * Runs after `groundcover` (`240`) and `world-markings` (`245`), strictly before `sceneCopy` (`270`)
 * so monoliths and harmonic pulse rings appear in water reflections, atmosphere, TAA, and bloom.
 */
export const ECHO_STONES_PASS_ORDER = PASS_ORDER.groundcover + 8;

/** Closed resonator timbres matching `@arcward/sim` and `@arcward/audio`. */
export const ECHO_TIMBRES = ['crystal', 'brass', 'basalt', 'reed'] as const;
export type EchoTimbre = (typeof ECHO_TIMBRES)[number];

/** Closed resonant cadence motifs matching `@arcward/sim` and `@arcward/audio`. */
export const ECHO_CADENCES = [
  'beacon',
  'welcome',
  'warning',
  'wonder',
  'farewell',
  'mystery',
] as const;
export type EchoCadence = (typeof ECHO_CADENCES)[number];

/** Maximum nearby Echo-Stones drawn in a single frame. */
export const MAX_VISIBLE_ECHO_STONES = 48;
/** Maximum draw distance from the camera, metres. */
export const ECHO_STONE_DRAW_DISTANCE_M = 160;
/** Fade start distance near maximum draw range, metres. */
export const ECHO_STONE_FADE_START_M = 136;

/** Hue-preserving HDR luminance ceiling for Echo-Stone monoliths & harmonic pulse rings. */
export const ECHO_STONES_HDR_CAP = 2.4;

const ONEILL_WINDOW_STRIP_MARGIN = 0.015;

/**
 * Overflow-safe along-ring arc coordinate wrapped into `[0, circ)` using `TILE_BASE_M` modular
 * arithmetic so extreme tile indices (`ts0 = 5 * 2 ** 1018`) stay exact without `absS` overflow.
 */
export function wrapEchoStoneAbsS(pos: Readonly<Pick<RingPos, 'ts0' | 's'>>, circ: number): number {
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
 * Falls back to modular wrapped difference when `deltaPosS` overflows at extreme tile indices.
 */
export function safeEchoStoneDeltaS(
  from: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  to: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circ: number,
): number {
  if (!(circ > 0) || !Number.isFinite(circ)) return Number.NaN;
  const direct = deltaPosS(from as RingPos, to as RingPos, circ);
  if (Number.isFinite(direct)) return direct;
  const a = wrapEchoStoneAbsS(from, circ);
  const b = wrapEchoStoneAbsS(to, circ);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  let d = b - a;
  const half = circ * 0.5;
  if (d > half) d -= circ;
  else if (d < -half) d += circ;
  return d;
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, `bands: 3`, or defaulted
 * trimmed lowercase `'oneill-banded-v1'` with omitted `bands`; `0` for Open Rings and Option A).
 */
export function echoStoneOneillBandPairCount(ring: Readonly<RingSpec> | null | undefined): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const direct = windowBandPairCount(ring);
  if (direct > 0) return direct;
  const normalizedGen =
    typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (ring.bands === undefined && normalizedGen === 'oneill-banded-v1') return 3;
  return 0;
}

/**
 * Returns `true` when `pos` falls inside (or within a 1.5% seam margin of) a translucent glass
 * Window Strip on an O'Neill Option B cylinder (normalizing even `6`, odd `3`, and defaulted
 * `'oneill-banded-v1'` bands). Always `false` on open Ringworlds and Option A solid cylinders.
 */
export function isEchoStoneInOneillWindow(
  ring: Readonly<RingSpec> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  const pairs = echoStoneOneillBandPairCount(ring);
  if (pairs <= 0 || !ring || !pos) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;
  const wrappedS = wrapEchoStoneAbsS(pos, circM);
  if (!Number.isFinite(wrappedS)) return false;
  const sNorm = wrappedS / circM;
  const phase = floorMod(sNorm * pairs, 1);
  const marginPhase = ONEILL_WINDOW_STRIP_MARGIN * pairs;
  return phase >= 0.5 - marginPhase || phase < marginPhase || phase > 1 - marginPhase;
}

/** Per-vertex float stride: `posAccent (vec4)` + `normRough (vec4)`. */
export const ECHO_STONE_VERTEX_FLOATS = 8;
export const ECHO_STONE_VERTEX_BYTES = ECHO_STONE_VERTEX_FLOATS * 4;

/** Per-instance float stride: 5 x `vec4<f32>` = 20 floats (80 bytes). */
export const ECHO_STONE_INSTANCE_FLOATS = 20;
export const ECHO_STONE_INSTANCE_BYTES = ECHO_STONE_INSTANCE_FLOATS * 4;

export interface EchoStoneRenderItem {
  readonly pos: RingPos;
  readonly normal?: readonly [number, number, number];
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  /** Weathering patina in `[0, 1]` (`0` = newly placed, `1` = weathered bronze/lichen). */
  readonly patina?: number;
  /** Activation intensity in `[0, 1]` (`0` = subtle proximity shimmer, `1` = active resonance). */
  readonly activation?: number;
  /** Visual scale multiplier clamped to `[0.5, 2.0]` (defaults to `1.0`). */
  readonly scale?: number;
  /** Deterministic seed for subtle phase decorrelation across neighboring stones. */
  readonly seed?: number;
}

export interface EchoTimbreVisualPreset {
  readonly index: number;
  readonly baseRgb: readonly [number, number, number];
  readonly glowRgb: readonly [number, number, number];
}

export const ECHO_TIMBRE_RENDER_SPECS: Record<EchoTimbre, EchoTimbreVisualPreset> = {
  crystal: {
    index: 0,
    baseRgb: [0.24, 0.28, 0.34],
    glowRgb: [0.38, 0.86, 1.05],
  },
  brass: {
    index: 1,
    baseRgb: [0.34, 0.26, 0.16],
    glowRgb: [1.05, 0.78, 0.3],
  },
  basalt: {
    index: 2,
    baseRgb: [0.12, 0.125, 0.14],
    glowRgb: [1.02, 0.54, 0.22],
  },
  reed: {
    index: 3,
    baseRgb: [0.22, 0.28, 0.24],
    glowRgb: [0.42, 0.96, 0.68],
  },
};

/** Slow WCAG-safe (`< 1 Hz`) cadence pulse frequencies in Hz. */
export const ECHO_CADENCE_PULSE_HZ: Record<EchoCadence, number> = {
  beacon: 0.45,
  welcome: 0.55,
  warning: 0.85,
  wonder: 0.38,
  farewell: 0.32,
  mystery: 0.62,
};

export interface EchoStonePackScratch {
  readonly instanceData: Float32Array;
  readonly selIdx: Int32Array;
  readonly selDistSq: Float64Array;
}

export function createEchoStonePackScratch(
  maxVisible = MAX_VISIBLE_ECHO_STONES,
): EchoStonePackScratch {
  const cap =
    Number.isFinite(maxVisible) && maxVisible >= 1
      ? Math.floor(maxVisible)
      : MAX_VISIBLE_ECHO_STONES;
  return {
    instanceData: new Float32Array(cap * ECHO_STONE_INSTANCE_FLOATS),
    selIdx: new Int32Array(cap),
    selDistSq: new Float64Array(cap),
  };
}

function clamp01(v: number | undefined, fallback = 0): number {
  if (v === undefined || !Number.isFinite(v)) return fallback;
  return Math.max(0, Math.min(1, v));
}

function isValidRingPos(pos: Readonly<RingPos>): boolean {
  return (
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Selects up to `maxVisible` Echo-Stones nearest the camera within `maxDistM` using Float64
 * ring-wrapped `deltaPosS` and packs GPU instance data into `outFloats` with zero allocations.
 */
export function packVisibleEchoStonesInto(
  items: readonly EchoStoneRenderItem[],
  camPos: Readonly<RingPos>,
  circumferenceM: number,
  outFloats: Float32Array,
  selIdx: Int32Array,
  selDistSq: Float64Array,
  maxDistM = ECHO_STONE_DRAW_DISTANCE_M,
  maxVisible = MAX_VISIBLE_ECHO_STONES,
  ring?: Readonly<RingSpec> | null,
): number {
  if (
    items.length === 0 ||
    !Number.isFinite(maxVisible) ||
    maxVisible <= 0 ||
    !Number.isFinite(maxDistM) ||
    maxDistM <= 0
  ) {
    return 0;
  }
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (!isValidRingPos(camPos)) return 0;

  const cap = Math.min(
    Math.floor(maxVisible),
    selIdx.length,
    selDistSq.length,
    Math.floor(outFloats.length / ECHO_STONE_INSTANCE_FLOATS),
  );
  if (cap <= 0) return 0;

  const maxDistSq = maxDistM * maxDistM;
  let count = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item?.pos || !isValidRingPos(item.pos)) continue;
    if (ring && isEchoStoneInOneillWindow(ring, item.pos)) continue;

    const ds = safeEchoStoneDeltaS(camPos, item.pos, circumferenceM);
    const du = item.pos.u - camPos.u;
    const dh = item.pos.h - camPos.h;
    const distSq = ds * ds + du * du + dh * dh;
    if (!Number.isFinite(distSq) || distSq > maxDistSq) continue;

    if (count < cap) {
      selIdx[count] = i;
      selDistSq[count] = distSq;
      count++;
      continue;
    }

    let worst = 0;
    let worstDist = selDistSq[0] ?? 0;
    for (let j = 1; j < cap; j++) {
      const d = selDistSq[j] ?? 0;
      if (d > worstDist) {
        worstDist = d;
        worst = j;
      }
    }
    if (distSq < worstDist) {
      selIdx[worst] = i;
      selDistSq[worst] = distSq;
    }
  }

  let packed = 0;
  for (let k = 0; k < count; k++) {
    const item = items[selIdx[k] ?? 0];
    if (!item) continue;

    let nx = 0;
    let ny = 0;
    let nz = 1;
    if (item.normal) {
      const [rx, ry, rz] = item.normal;
      if (Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(rz)) {
        const len = Math.hypot(rx, ry, rz);
        if (len > 1e-6) {
          nx = rx / len;
          ny = ry / len;
          nz = rz / len;
        }
      }
    }

    const ds = safeEchoStoneDeltaS(camPos, item.pos, circumferenceM);
    const du = item.pos.u - camPos.u;
    const distM = Math.sqrt(Math.max(0, selDistSq[k] ?? 0));
    const scale =
      item.scale !== undefined && Number.isFinite(item.scale)
        ? Math.max(0.5, Math.min(2.0, item.scale))
        : 1.0;
    const patina = clamp01(item.patina, 0);
    const activation = clamp01(item.activation, 0.25);

    const preset = Object.hasOwn(ECHO_TIMBRE_RENDER_SPECS, item.timbre)
      ? ECHO_TIMBRE_RENDER_SPECS[item.timbre]
      : ECHO_TIMBRE_RENDER_SPECS.crystal;
    const pulseHz = Object.hasOwn(ECHO_CADENCE_PULSE_HZ, item.cadence)
      ? ECHO_CADENCE_PULSE_HZ[item.cadence]
      : ECHO_CADENCE_PULSE_HZ.beacon;
    const rawSeed = item.seed !== undefined && Number.isFinite(item.seed) ? item.seed : k * 0.37;
    const rawPhase = (((rawSeed * 0.61803398875) % 1) + 1) % 1;
    const seedPhase = Number.isFinite(rawPhase) ? rawPhase : 0;
    const pulseRadiusM = (1.6 + activation * 2.2) * scale;

    const base = packed * ECHO_STONE_INSTANCE_FLOATS;
    // relOriginScale: ds, du, absH, scale
    outFloats[base + 0] = ds;
    outFloats[base + 1] = du;
    outFloats[base + 2] = item.pos.h;
    outFloats[base + 3] = scale;
    // upAndPatina
    outFloats[base + 4] = nx;
    outFloats[base + 5] = ny;
    outFloats[base + 6] = nz;
    outFloats[base + 7] = patina;
    // baseColorDist
    outFloats[base + 8] = preset.baseRgb[0];
    outFloats[base + 9] = preset.baseRgb[1];
    outFloats[base + 10] = preset.baseRgb[2];
    outFloats[base + 11] = distM;
    // glowColorAct
    outFloats[base + 12] = preset.glowRgb[0];
    outFloats[base + 13] = preset.glowRgb[1];
    outFloats[base + 14] = preset.glowRgb[2];
    outFloats[base + 15] = activation;
    // pulseMeta
    outFloats[base + 16] = preset.index;
    outFloats[base + 17] = pulseHz;
    outFloats[base + 18] = seedPhase;
    outFloats[base + 19] = pulseRadiusM;

    packed++;
  }

  return packed;
}

export interface EchoStoneMeshData {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly indexCount: number;
}

function pushFaceQuad(
  verts: number[],
  indices: number[],
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  p2: readonly [number, number, number],
  p3: readonly [number, number, number],
  accent: number,
  rough: number,
): void {
  // Compute flat outward normal via cross(p2 - p0, p1 - p0) pointing away from local origin-XY.
  const ax = p1[0] - p0[0];
  const ay = p1[1] - p0[1];
  const az = p1[2] - p0[2];
  const bx = p2[0] - p0[0];
  const by = p2[1] - p0[1];
  const bz = p2[2] - p0[2];
  let nx = by * az - bz * ay;
  let ny = bz * ax - bx * az;
  let nz = bx * ay - by * ax;
  const mx = (p0[0] + p1[0] + p2[0] + p3[0]) * 0.25;
  const my = (p0[1] + p1[1] + p2[1] + p3[1]) * 0.25;
  const mz = (p0[2] + p1[2] + p2[2] + p3[2]) * 0.25 - 0.85;
  let swapped = false;
  if (nx * mx + ny * my + nz * mz < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
    swapped = true;
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;

  const baseIdx = verts.length / ECHO_STONE_VERTEX_FLOATS;
  const corners = [p0, p1, p2, p3];
  for (let c = 0; c < corners.length; c++) {
    const p = corners[c] as readonly [number, number, number];
    verts.push(p[0], p[1], p[2], accent, nx, ny, nz, rough);
  }
  if (!swapped) {
    indices.push(baseIdx, baseIdx + 1, baseIdx + 2, baseIdx, baseIdx + 2, baseIdx + 3);
  } else {
    indices.push(baseIdx, baseIdx + 3, baseIdx + 2, baseIdx, baseIdx + 2, baseIdx + 1);
  }
}

/**
 * Generates a faceted 6-sided resonance monolith with outward CW winding (`frontFace: 'cw'`):
 * - stone plinth shaft (`z = 0.00..0.92 m`, `accent = 0.0`)
 * - brass tuning collar (`z = 0.92..1.08 m`, `accent = 0.55`)
 * - crystalline resonator crown (`z = 1.08..1.72 m`, `accent = 1.0`)
 * - bevelled cap pyramid (`z = 1.72..1.88 m`, `accent = 0.2`)
 */
export function buildEchoStoneMesh(): EchoStoneMeshData {
  const verts: number[] = [];
  const indices: number[] = [];
  const sides = 6;

  const rings: ReadonlyArray<
    readonly [zBot: number, rBot: number, zTop: number, rTop: number, accent: number, rough: number]
  > = [
    [0.0, 0.34, 0.92, 0.27, 0.0, 0.86],
    [0.92, 0.29, 1.08, 0.29, 0.55, 0.28],
    [1.08, 0.25, 1.7, 0.19, 1.0, 0.22],
    [1.7, 0.19, 1.88, 0.04, 0.2, 0.55],
  ];

  for (let b = 0; b < rings.length; b++) {
    const band = rings[b];
    if (!band) continue;
    const [z0, r0, z1, r1, accent, rough] = band;
    for (let s = 0; s < sides; s++) {
      const a0 = (s / sides) * Math.PI * 2;
      const a1 = ((s + 1) / sides) * Math.PI * 2;
      const p0: [number, number, number] = [Math.cos(a0) * r0, Math.sin(a0) * r0, z0];
      const p1: [number, number, number] = [Math.cos(a1) * r0, Math.sin(a1) * r0, z0];
      const p2: [number, number, number] = [Math.cos(a1) * r1, Math.sin(a1) * r1, z1];
      const p3: [number, number, number] = [Math.cos(a0) * r1, Math.sin(a0) * r1, z1];
      pushFaceQuad(verts, indices, p0, p1, p2, p3, accent, rough);
    }
  }

  // Top cap polygon.
  const capZ = 1.88;
  const capR = 0.04;
  const capCenterIdx = verts.length / ECHO_STONE_VERTEX_FLOATS;
  verts.push(0, 0, capZ, 0.2, 0, 0, 1, 0.55);
  for (let s = 0; s < sides; s++) {
    const a = (s / sides) * Math.PI * 2;
    verts.push(Math.cos(a) * capR, Math.sin(a) * capR, capZ, 0.2, 0, 0, 1, 0.55);
  }
  for (let s = 0; s < sides; s++) {
    const v1 = capCenterIdx + 1 + s;
    const v2 = capCenterIdx + 1 + ((s + 1) % sides);
    // Outward +Z normal for frontFace='cw': cross(p2 - p0, p1 - p0) has +Z.
    indices.push(capCenterIdx, v2, v1);
  }

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices),
    indexCount: indices.length,
  };
}
