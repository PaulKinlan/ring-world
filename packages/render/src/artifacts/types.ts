// Types, closed material/scale visual presets, O'Neill Option B glass-strip exclusion,
// zero-alloc camera-relative packer, and procedural CW-wound 3D geometry for M4 Physical Artifacts
// (`?flags=physical-artifacts`, unused order 252 = PASS_ORDER.groundcover + 12, Refs #194).
import {
  absS,
  deltaPosS,
  floorMod,
  PASS_ORDER,
  type Quality,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import { addLatheSurface, SmoothMeshBuilder, sampleBezierProfile } from './lathe.ts';

/** Canonical URL flag gating physical world artifacts (`?flags=physical-artifacts`, #194). */
export const PHYSICAL_ARTIFACTS_FLAG = 'physical-artifacts';

/**
 * Unused pass execution slot inside the opaque-to-sky coalesced band:
 * strictly after `fauna` (`250`) and before `inscriptions` (`255`) & `sceneCopy` (`270`),
 * so bottles, wind chimes, and Builders' relics appear in reflections, atmosphere, TAA & bloom.
 */
export const ARTIFACTS_PASS_ORDER = PASS_ORDER.groundcover + 12; // 252

/** Closed visual artifact kinds (matches `@arcward/sim` `bottle` & `chime` plus Builders' `relic`). */
export const ARTIFACT_VISUAL_KINDS = ['bottle', 'chime', 'relic'] as const;
export type ArtifactVisualKind = (typeof ARTIFACT_VISUAL_KINDS)[number];

/** Closed material timbres matching `@arcward/sim` `CHIME_MATERIALS`. */
export const ARTIFACT_MATERIALS = ['brass', 'glass', 'stone', 'reed'] as const;
export type ArtifactMaterial = (typeof ARTIFACT_MATERIALS)[number];

/** Closed musical scales matching `@arcward/sim` `CHIME_SCALES`. */
export const ARTIFACT_SCALES = ['pentatonic', 'dorian', 'lydian', 'harmonic'] as const;
export type ArtifactScale = (typeof ARTIFACT_SCALES)[number];

/** Maximum nearby physical artifacts drawn in a single instanced GPU call. */
export const MAX_VISIBLE_ARTIFACTS = 64;
/** Maximum draw distance from the camera, metres. */
export const ARTIFACT_DRAW_DISTANCE_M = 240;
/** Fade-out start distance near maximum draw range, metres. */
export const ARTIFACT_FADE_START_M = 200;
/** Hue-preserving HDR luminance cap protecting bloom & WCAG readability. */
export const ARTIFACTS_HDR_CAP = 2.4;

/** Per-vertex float stride: `posPart (vec4)` + `normRough (vec4)`. */
export const ARTIFACT_VERTEX_FLOATS = 8;
export const ARTIFACT_VERTEX_BYTES = ARTIFACT_VERTEX_FLOATS * 4;

/** Per-instance float stride: `5 x vec4<f32> = 20` floats (`80 B`). */
export const ARTIFACT_INSTANCE_FLOATS = 20;
export const ARTIFACT_INSTANCE_BYTES = ARTIFACT_INSTANCE_FLOATS * 4;

/** Option B glass-bay seam safety margin (fraction of band pitch). */
const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

export interface ArtifactRenderItem {
  readonly id?: string;
  readonly kind: ArtifactVisualKind;
  readonly pos: RingPos;
  readonly normal?: readonly [number, number, number];
  /** Material timbre (`brass`, `glass`, `stone`, `reed`; bottles default to `glass`). */
  readonly material?: ArtifactMaterial;
  /** Harmonic scale (`pentatonic`, `dorian`, `lydian`, `harmonic`). */
  readonly scaleMode?: ArtifactScale;
  /** River bottle lifecycle state (`drifting` bobs gently; `beached` rests tilted on shore). */
  readonly state?: 'drifting' | 'beached';
  /** Weathering patina in `[0, 1]` (`0` = newly placed, `1` = weathered verdigris/frosted glass). */
  readonly patina?: number;
  /** Resonant energy / wind excitation in `[0, 1]` (`0` = calm glint, `1` = chiming resonance). */
  readonly resonance?: number;
  /** Visual scale multiplier clamped to `[0.5, 2.5]` (defaults to `1.0`). */
  readonly scale?: number;
  /** Deterministic phase decorrelation seed. */
  readonly seed?: number;
}

export interface ArtifactMaterialVisualPreset {
  readonly index: number;
  readonly baseRgb: readonly [number, number, number];
  readonly glowRgb: readonly [number, number, number];
  readonly metallic: number;
  readonly roughness: number;
}

export const ARTIFACT_MATERIAL_RENDER_SPECS: Record<
  ArtifactMaterial,
  ArtifactMaterialVisualPreset
> = {
  brass: {
    index: 0,
    baseRgb: [0.58, 0.44, 0.2],
    glowRgb: [1.08, 0.82, 0.34],
    metallic: 0.92,
    roughness: 0.24,
  },
  glass: {
    index: 1,
    baseRgb: [0.22, 0.48, 0.5],
    glowRgb: [0.44, 0.94, 1.06],
    metallic: 0.18,
    roughness: 0.12,
  },
  stone: {
    index: 2,
    baseRgb: [0.22, 0.23, 0.26],
    glowRgb: [0.98, 0.62, 0.28],
    metallic: 0.22,
    roughness: 0.56,
  },
  reed: {
    index: 3,
    baseRgb: [0.34, 0.38, 0.22],
    glowRgb: [0.56, 0.96, 0.64],
    metallic: 0.12,
    roughness: 0.48,
  },
};

/** Strictly WCAG 2.2 SC 2.3.1 calm (`< 0.5 Hz << 3 Hz`) harmonic shimmer frequencies in Hz. */
export const ARTIFACT_SCALE_PULSE_HZ: Record<ArtifactScale, number> = {
  pentatonic: 0.32,
  dorian: 0.26,
  lydian: 0.4,
  harmonic: 0.22,
};

export interface ArtifactPackScratch {
  readonly maxInstances: number;
  readonly instanceData: Float32Array;
  readonly distSq: Float32Array;
  readonly indexOrder: Int32Array;
}

export interface ArtifactPackResult {
  visibleCount: number;
  filteredOptionBCount: number;
}

export function createArtifactPackScratch(
  maxInstances = MAX_VISIBLE_ARTIFACTS,
): ArtifactPackScratch {
  const cap = Math.max(1, Math.min(MAX_VISIBLE_ARTIFACTS, Math.floor(maxInstances)));
  return {
    maxInstances: cap,
    instanceData: new Float32Array(cap * ARTIFACT_INSTANCE_FLOATS),
    distSq: new Float32Array(cap),
    indexOrder: new Int32Array(cap),
  };
}

export function createArtifactPackResult(): ArtifactPackResult {
  return { visibleCount: 0, filteredOptionBCount: 0 };
}

/**
 * Returns the Option B `(land + window)` strip-pair count for a closed O'Neill cylinder,
 * normalizing omitted/non-finite `bands` on `ends === 'caps' && generator === 'oneill-banded-v1'`
 * to `3` pairs (`0` for Option A `bands <= 1` or open rings).
 */
export function artifactsOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  if (
    (rawBands === undefined || (typeof rawBands === 'number' && !Number.isFinite(rawBands))) &&
    ring.generator === 'oneill-banded-v1'
  ) {
    return 3;
  }
  return 0;
}

function isOneillWindowNorm(uNorm: number, pairs: number): boolean {
  return floorMod(floorMod(uNorm, 1) * pairs, 1) >= 0.5;
}

/**
 * Returns `true` when `pos` falls inside an O'Neill Option B transparent window panel
 * (normalizing even `6`, odd `3`, and defaulted omitted/non-finite `bands` on `oneill-banded-v1`
 * to `3L + 3W` with a `1.5%` seam margin) so physical artifacts never float on glass strips.
 */
export function isArtifactInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: RingPos,
): boolean {
  if (!ring || typeof ring !== 'object') return false;
  const pairs = artifactsOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const rawS = absS(pos);
  if (!Number.isFinite(rawS)) return false;
  const uNorm = floorMod(rawS, circ) / circ;
  return (
    isOneillWindowNorm(uNorm, pairs) ||
    isOneillWindowNorm(uNorm - ONEILL_WINDOW_SEAM_MARGIN, pairs) ||
    isOneillWindowNorm(uNorm + ONEILL_WINDOW_SEAM_MARGIN, pairs)
  );
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value <= lo) return lo;
  if (value >= hi) return hi;
  return value;
}

function resolveKindIndex(kind: ArtifactVisualKind | undefined): number {
  if (kind === 'bottle') return 0;
  if (kind === 'relic') return 2;
  return 1; // chime
}

function resolveMaterialSpec(
  kind: ArtifactVisualKind,
  material: ArtifactMaterial | undefined,
): ArtifactMaterialVisualPreset {
  if (material && Object.hasOwn(ARTIFACT_MATERIAL_RENDER_SPECS, material)) {
    return ARTIFACT_MATERIAL_RENDER_SPECS[material];
  }
  if (kind === 'bottle') return ARTIFACT_MATERIAL_RENDER_SPECS.glass;
  if (kind === 'relic') return ARTIFACT_MATERIAL_RENDER_SPECS.brass;
  return ARTIFACT_MATERIAL_RENDER_SPECS.brass;
}

function resolvePulseHz(scaleMode: ArtifactScale | undefined): number {
  if (scaleMode && Object.hasOwn(ARTIFACT_SCALE_PULSE_HZ, scaleMode)) {
    return ARTIFACT_SCALE_PULSE_HZ[scaleMode];
  }
  return ARTIFACT_SCALE_PULSE_HZ.pentatonic;
}

/**
 * Zero-allocation camera-relative packer for physical artifacts:
 * - wraps seam `s` via `deltaPosS`
 * - filters out O'Neill Option B transparent glass panels when `ring` is supplied
 * - culls beyond `maxDistM` and keeps the nearest `scratch.maxInstances` items
 */
export function packVisibleArtifactsInto(
  items: readonly ArtifactRenderItem[],
  viewPos: RingPos,
  ringCircumferenceM: number,
  scratch: ArtifactPackScratch,
  maxDistM = ARTIFACT_DRAW_DISTANCE_M,
  ring?: RingSpec | null,
  outResult?: ArtifactPackResult,
): number {
  const result = outResult ?? null;
  if (result) {
    result.visibleCount = 0;
    result.filteredOptionBCount = 0;
  }
  if (!Array.isArray(items) || items.length === 0) return 0;

  const limitM = Number.isFinite(maxDistM) && maxDistM > 1 ? maxDistM : ARTIFACT_DRAW_DISTANCE_M;
  const maxDistSq = limitM * limitM;
  const cap = scratch.maxInstances;
  const distSqArr = scratch.distSq;
  const idxArr = scratch.indexOrder;
  const checkWindow = artifactsOneillBandPairCount(ring) > 0;
  const circ =
    Number.isFinite(ringCircumferenceM) && ringCircumferenceM > 0 ? ringCircumferenceM : 1;

  let count = 0;
  let worstSlot = 0;
  let worstDistSq = -1;
  let filteredOptionB = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item?.pos) continue;
    if (
      !Number.isFinite(item.pos.s) ||
      !Number.isFinite(item.pos.u) ||
      !Number.isFinite(item.pos.h)
    ) {
      continue;
    }
    if (checkWindow && isArtifactInOneillWindow(ring, item.pos)) {
      filteredOptionB++;
      continue;
    }

    const ds = deltaPosS(viewPos, item.pos, circ);
    const du = item.pos.u - viewPos.u;
    const dh = item.pos.h - viewPos.h;
    const d2 = ds * ds + du * du + dh * dh;
    if (!Number.isFinite(d2) || d2 > maxDistSq) continue;

    if (count < cap) {
      distSqArr[count] = d2;
      idxArr[count] = i;
      if (d2 > worstDistSq) {
        worstDistSq = d2;
        worstSlot = count;
      }
      count++;
    } else if (d2 < worstDistSq) {
      distSqArr[worstSlot] = d2;
      idxArr[worstSlot] = i;
      worstDistSq = distSqArr[0] ?? -1;
      worstSlot = 0;
      for (let k = 1; k < cap; k++) {
        const kd = distSqArr[k] ?? -1;
        if (kd > worstDistSq) {
          worstDistSq = kd;
          worstSlot = k;
        }
      }
    }
  }

  // Deterministic insertion sort by ascending distance so draw order is stable frame-to-frame.
  for (let i = 1; i < count; i++) {
    const keyD = distSqArr[i] ?? 0;
    const keyIdx = idxArr[i] ?? 0;
    let j = i - 1;
    while (j >= 0 && (distSqArr[j] ?? 0) > keyD) {
      distSqArr[j + 1] = distSqArr[j] ?? 0;
      idxArr[j + 1] = idxArr[j] ?? 0;
      j--;
    }
    distSqArr[j + 1] = keyD;
    idxArr[j + 1] = keyIdx;
  }

  const out = scratch.instanceData;
  for (let slot = 0; slot < count; slot++) {
    const item = items[idxArr[slot] ?? 0];
    if (!item) continue;

    const ds = deltaPosS(viewPos, item.pos, circ);
    const du = item.pos.u - viewPos.u;
    const scale = clampFinite(item.scale, 0.5, 2.5, 1.0);
    const kindIdx = resolveKindIndex(item.kind);
    const mat = resolveMaterialSpec(item.kind, item.material);
    const pulseHz = resolvePulseHz(item.scaleMode);
    const patina = clampFinite(item.patina, 0, 1, 0.15);
    const resonance = clampFinite(item.resonance, 0, 1, item.kind === 'relic' ? 0.8 : 0.45);
    const seed = clampFinite(item.seed, 0, 1024, (slot * 0.6180339887) % 1);
    const driftingFlag = item.kind === 'bottle' && item.state === 'beached' ? 0.0 : 1.0;

    let nx = 0;
    let ny = 0;
    let nz = 1;
    if (item.normal && item.normal.length >= 3) {
      const rx = item.normal[0];
      const ry = item.normal[1];
      const rz = item.normal[2];
      const len = Math.hypot(rx, ry, rz);
      if (Number.isFinite(len) && len > 1e-5) {
        nx = rx / len;
        ny = ry / len;
        nz = rz / len;
      }
    }

    const base = slot * ARTIFACT_INSTANCE_FLOATS;
    // vec4 0: relPosScale = (ds, du, absH, scale)
    out[base] = ds;
    out[base + 1] = du;
    out[base + 2] = item.pos.h;
    out[base + 3] = scale;
    // vec4 1: normalKind = (nx, ny, nz, kindIdx)
    out[base + 4] = nx;
    out[base + 5] = ny;
    out[base + 6] = nz;
    out[base + 7] = kindIdx;
    // vec4 2: baseRgbPatina = (r, g, b, patina)
    out[base + 8] = mat.baseRgb[0];
    out[base + 9] = mat.baseRgb[1];
    out[base + 10] = mat.baseRgb[2];
    out[base + 11] = patina;
    // vec4 3: glowRgbResonance = (gr, gg, gb, resonance)
    out[base + 12] = mat.glowRgb[0];
    out[base + 13] = mat.glowRgb[1];
    out[base + 14] = mat.glowRgb[2];
    out[base + 15] = resonance;
    // vec4 4: animMeta = (pulseHz, seed, metallic, driftingFlag)
    out[base + 16] = pulseHz;
    out[base + 17] = seed;
    out[base + 18] = mat.metallic;
    out[base + 19] = driftingFlag;
  }

  if (result) {
    result.visibleCount = count;
    result.filteredOptionBCount = filteredOptionB;
  }
  return count;
}

export interface ArtifactMeshData {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly vertexCount: number;
  readonly indexCount: number;
}

export interface ArtifactLodSlice {
  readonly indexOffset: number;
  readonly indexCount: number;
}

export interface ArtifactLodBuffers {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly low: ArtifactLodSlice;
  readonly high: ArtifactLodSlice;
}

/**
 * Builds a single welded, CW-wound 3D procedural artifact mesh with 3 semantic parts in `posPart.w`:
 * - `0`: smooth Bezier-lathed curved body / bottle hull / relic plinth (`z in [0, 1.18]`)
 * - `1`: 4 turned cylindrical resonant chime tubes / astrolabe crown spires (`z in [0.64, 1.98]`)
 * - `2`: turned alloy waist ring + curved collar lip & domed finial (`z in [0.90, 1.48]`)
 * High tier preserves `36` radial body/collar sides (`24`-side chimes, `5,208` tris);
 * Low tier uses `16` radial sides (`8`-side chimes, `~1.1k` tris) for mobile/low GPU budgets (#6298).
 * Vertex shader morphs proportions cleanly per `kindIdx` (`0=bottle`, `1=chime`, `2=relic`).
 */
export function buildArtifactMesh(quality: Quality = 'high'): ArtifactMeshData {
  const isHigh = quality === 'high';
  const radialSides = isHigh ? 36 : 16;
  const tubeSides = isHigh ? 24 : 8;
  const bodySteps: readonly [number, number, number, number] = isHigh ? [4, 6, 6, 5] : [2, 4, 4, 3];
  const ringSteps = isHigh ? 5 : 3;
  const tubeSteps = isHigh ? 4 : 2;

  const mb = new SmoothMeshBuilder();
  const verts: number[] = [];
  const indices: number[] = [];

  // Part 0: Smooth cubic-Bezier lathed belly -> shoulder -> tapered neck silhouette.
  const bodyStations = sampleBezierProfile([
    // Crisp seated foot ring + lower bevel chamfer (hard crease at base step).
    {
      r0: 0.34,
      z0: 0.0,
      r1: 0.39,
      z1: 0.02,
      r2: 0.43,
      z2: 0.05,
      r3: 0.44,
      z3: 0.1,
      steps: bodySteps[0],
    },
    // Rounded belly swelling cleanly through waist.
    {
      r0: 0.44,
      z0: 0.1,
      r1: 0.46,
      z1: 0.24,
      r2: 0.45,
      z2: 0.42,
      r3: 0.39,
      z3: 0.58,
      steps: bodySteps[1],
    },
    // Graceful S-curve bottle/relic shoulder sweeping inward to slender neck.
    {
      r0: 0.39,
      z0: 0.58,
      r1: 0.31,
      z1: 0.74,
      r2: 0.2,
      z2: 0.86,
      r3: 0.18,
      z3: 1.0,
      steps: bodySteps[2],
    },
    // Gentle outward neck flare up to collar seat.
    {
      r0: 0.18,
      z0: 1.0,
      r1: 0.175,
      z1: 1.07,
      r2: 0.19,
      z2: 1.13,
      r3: 0.22,
      z3: 1.18,
      steps: bodySteps[3],
    },
  ]);
  addLatheSurface(mb, {
    sides: radialSides,
    stations: bodyStations,
    tagA: 0,
    tagB: 0.32,
    capBottom: true,
    capTop: true,
  });
  mb.flush(verts, indices, 58);

  // Part 2: Turned alloy waist ring & curved collar lip / domed crown cap.
  const waistRingStations = sampleBezierProfile([
    {
      r0: 0.23,
      z0: 0.91,
      r1: 0.28,
      z1: 0.915,
      r2: 0.28,
      z2: 0.965,
      r3: 0.23,
      z3: 0.97,
      steps: ringSteps,
    },
  ]);
  addLatheSurface(mb, {
    sides: radialSides,
    stations: waistRingStations,
    tagA: 2,
    tagB: 0.16,
    capBottom: true,
    capTop: true,
  });
  const collarStations = sampleBezierProfile([
    // Lower collar lip overhang (crisp underside crease).
    {
      r0: 0.2,
      z0: 1.15,
      r1: 0.28,
      z1: 1.155,
      r2: 0.32,
      z2: 1.19,
      r3: 0.315,
      z3: 1.24,
      steps: ringSteps,
    },
    // Turned brass/cork collar barrel & flared crown rim.
    {
      r0: 0.315,
      z0: 1.24,
      r1: 0.31,
      z1: 1.31,
      r2: 0.335,
      z2: 1.37,
      r3: 0.295,
      z3: 1.42,
      steps: ringSteps,
      creaseEnd: true,
    },
    // Rounded seal dome closing cleanly to zenith (`z = 1.48`).
    {
      r0: 0.295,
      z0: 1.42,
      r1: 0.24,
      z1: 1.465,
      r2: 0.12,
      z2: 1.48,
      r3: 0.0,
      z3: 1.48,
      steps: ringSteps,
    },
  ]);
  addLatheSurface(mb, {
    sides: radialSides,
    stations: collarStations,
    tagA: 2,
    tagB: 0.16,
    capBottom: true,
    capTop: false,
  });
  mb.flush(verts, indices, 58);

  // Part 1: Four suspended turned cylindrical chime rods / harmonic crown spires.
  const tubeOffsets: readonly (readonly [number, number, number])[] = [
    [0.24, 0.0, 0.72],
    [-0.24, 0.0, 0.84],
    [0.0, 0.24, 0.64],
    [0.0, -0.24, 0.92],
  ];
  for (let t = 0; t < tubeOffsets.length; t++) {
    const entry = tubeOffsets[t];
    if (!entry) continue;
    const [tx, ty, zBot] = entry;
    const zTop = 1.98 - t * 0.08;
    const tubeStations = sampleBezierProfile([
      // Rounded acoustic bottom finial.
      {
        r0: 0.0,
        z0: zBot,
        r1: 0.036,
        z1: zBot + 0.005,
        r2: 0.056,
        z2: zBot + 0.025,
        r3: 0.056,
        z3: zBot + 0.06,
        steps: tubeSteps,
      },
      // Smooth slightly tapered rod shaft.
      {
        r0: 0.056,
        z0: zBot + 0.06,
        r1: 0.054,
        z1: (zBot + zTop) * 0.5,
        r2: 0.048,
        z2: zTop - 0.12,
        r3: 0.045,
        z3: zTop - 0.04,
        steps: tubeSteps,
      },
      // Turned bead cap closing at zenith.
      {
        r0: 0.045,
        z0: zTop - 0.04,
        r1: 0.052,
        z1: zTop - 0.02,
        r2: 0.034,
        z2: zTop,
        r3: 0.0,
        z3: zTop,
        steps: tubeSteps,
      },
    ]);
    addLatheSurface(mb, {
      cx: tx,
      cy: ty,
      sides: tubeSides,
      stations: tubeStations,
      tagA: 1,
      tagB: 0.18,
      capBottom: false,
      capTop: false,
    });
  }
  mb.flush(verts, indices, 58);

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices),
    vertexCount: verts.length / ARTIFACT_VERTEX_FLOATS,
    indexCount: indices.length,
  };
}

/** Packs both `low` (16-side) and `high` (36-side) artifact LODs into one shared GPU buffer pair. */
export function buildArtifactLodBuffers(): ArtifactLodBuffers {
  const low = buildArtifactMesh('low');
  const high = buildArtifactMesh('high');
  const vertices = new Float32Array(low.vertices.length + high.vertices.length);
  vertices.set(low.vertices, 0);
  vertices.set(high.vertices, low.vertices.length);

  const indices = new Uint16Array(low.indices.length + high.indices.length);
  indices.set(low.indices, 0);
  const vertBase = low.vertexCount;
  const highStart = low.indices.length;
  for (let i = 0; i < high.indices.length; i++) {
    indices[highStart + i] = (high.indices[i] as number) + vertBase;
  }

  return {
    vertices,
    indices,
    low: { indexOffset: 0, indexCount: low.indexCount },
    high: { indexOffset: highStart, indexCount: high.indexCount },
  };
}
