// Types, closed material/scale visual presets, O'Neill Option B glass-strip exclusion,
// zero-alloc camera-relative packer, and procedural CW-wound 3D geometry for M4 Physical Artifacts
// (`?flags=physical-artifacts`, unused order 252 = PASS_ORDER.groundcover + 12, Refs #194).
import { absS, deltaPosS, floorMod, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';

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

export {
  type ArtifactLodBuffers,
  type ArtifactLodSlice,
  type ArtifactMeshData,
  buildArtifactLodBuffers,
  buildArtifactMesh,
} from './mesh.ts';
