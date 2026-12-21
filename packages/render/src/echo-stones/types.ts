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
import {
  addChamferedPrismZ,
  addLatheSurface,
  SmoothMeshBuilder,
  sampleBezierProfile,
} from '../artifacts/lathe.ts';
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

const RADIAL_SIDES = 24;
const FLUTE_SIDES = 12;

/**
 * Generates a sculpted, seam-welded resonance monolith with outward CW winding
 * (`frontFace: 'cw'`, `dot(cross(B - A, C - A), outward) > 0`) and exact 8-float vertices
 * `(x, y, z, accent, nx, ny, nz, rough)` across the four shader material bands:
 * - grounded flared stone plinth (`z = 0.00..0.17 m`, `accent = 0.0`)
 * - 12-flute chamfered monolith shaft (`z = 0.15..0.93 m`, `accent = 0.0`)
 * - turned brass tuning collar + upper ferrule bezel (`z = 0.90..1.09 m` & `1.68..1.72 m`, `accent = 0.55`)
 * - 12-flute beveled crystalline resonator crown (`z = 1.07..1.72 m`, `accent = 1.0`)
 * - sculpted lathed cap finial (`z = 1.705..1.88 m`, `accent = 0.2`)
 *
 * Each material part is flushed independently so `@interpolate(flat, either)` albedo/emissive attributes
 * stay uniform per triangle and smooth normals never bleed across material boundaries.
 */
export function buildEchoStoneMesh(): EchoStoneMeshData {
  const mb = new SmoothMeshBuilder();
  const verts: number[] = [];
  const indices: number[] = [];

  // 1. Grounded flared ogee base plinth (stone, accent = 0.0, rough = 0.86).
  addLatheSurface(mb, {
    sides: RADIAL_SIDES,
    stations: sampleBezierProfile([
      {
        r0: 0.355,
        z0: 0.0,
        r1: 0.355,
        z1: 0.03,
        r2: 0.35,
        z2: 0.045,
        r3: 0.335,
        z3: 0.065,
        steps: 2,
      },
      {
        r0: 0.335,
        z0: 0.065,
        r1: 0.31,
        z1: 0.095,
        r2: 0.298,
        z2: 0.135,
        r3: 0.295,
        z3: 0.17,
        steps: 3,
      },
    ]),
    tagA: 0.0,
    tagB: 0.86,
    capBottom: true,
    capTop: true,
  });
  mb.flush(verts, indices, 55);

  // 2. Fluted, chamfered stone monolith shaft tucked into the plinth seat.
  addChamferedPrismZ(mb, {
    z0: 0.15,
    z1: 0.93,
    rx0: 0.295,
    ry0: 0.295,
    rx1: 0.255,
    ry1: 0.255,
    sides: FLUTE_SIDES,
    fluteDepth: 0.055,
    bevelZ: 0.04,
    bevelFrac: 0.06,
    tagA: 0.0,
    tagB: 0.86,
    capBottom: false,
    capTop: true,
  });
  mb.flush(verts, indices, 50);

  // 3. Turned brass tuning collar with twin beads and a concave central waist.
  addLatheSurface(mb, {
    sides: RADIAL_SIDES,
    stations: sampleBezierProfile([
      {
        r0: 0.24,
        z0: 0.9,
        r1: 0.295,
        z1: 0.905,
        r2: 0.305,
        z2: 0.925,
        r3: 0.305,
        z3: 0.945,
        steps: 2,
      },
      {
        r0: 0.305,
        z0: 0.945,
        r1: 0.272,
        z1: 0.97,
        r2: 0.272,
        z2: 1.02,
        r3: 0.305,
        z3: 1.045,
        steps: 4,
      },
      {
        r0: 0.305,
        z0: 1.045,
        r1: 0.305,
        z1: 1.065,
        r2: 0.29,
        z2: 1.085,
        r3: 0.235,
        z3: 1.09,
        steps: 2,
      },
    ]),
    tagA: 0.55,
    tagB: 0.28,
    capBottom: true,
    capTop: true,
  });
  mb.flush(verts, indices, 60);

  // 4. Beveled 12-flute crystalline resonator crown (accent = 1.0, rough = 0.22).
  addChamferedPrismZ(mb, {
    z0: 1.07,
    z1: 1.72,
    rx0: 0.245,
    ry0: 0.245,
    rx1: 0.185,
    ry1: 0.185,
    sides: FLUTE_SIDES,
    fluteDepth: 0.04,
    bevelZ: 0.045,
    bevelFrac: 0.08,
    tagA: 1.0,
    tagB: 0.22,
    capBottom: false,
    capTop: true,
  });
  mb.flush(verts, indices, 48);

  // 5. Slender turned brass bezel seating the cap finial above the resonator.
  addLatheSurface(mb, {
    sides: RADIAL_SIDES,
    stations: sampleBezierProfile([
      {
        r0: 0.175,
        z0: 1.68,
        r1: 0.2,
        z1: 1.685,
        r2: 0.2,
        z2: 1.715,
        r3: 0.175,
        z3: 1.72,
        steps: 3,
      },
    ]),
    tagA: 0.55,
    tagB: 0.28,
    capBottom: true,
    capTop: true,
  });
  mb.flush(verts, indices, 60);

  // 6. Sculpted lathed cap finial (accent = 0.2, rough = 0.55, crowned at z = 1.88 m).
  addLatheSurface(mb, {
    sides: RADIAL_SIDES,
    stations: sampleBezierProfile([
      {
        r0: 0.19,
        z0: 1.705,
        r1: 0.19,
        z1: 1.73,
        r2: 0.172,
        z2: 1.75,
        r3: 0.15,
        z3: 1.768,
        steps: 2,
      },
      {
        r0: 0.15,
        z0: 1.768,
        r1: 0.115,
        z1: 1.798,
        r2: 0.068,
        z2: 1.848,
        r3: 0.02,
        z3: 1.88,
        steps: 3,
      },
    ]),
    tagA: 0.2,
    tagB: 0.55,
    capBottom: true,
    capTop: true,
  });
  mb.flush(verts, indices, 55);

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices),
    indexCount: indices.length,
  };
}
