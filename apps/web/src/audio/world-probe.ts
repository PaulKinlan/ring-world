// Pure, bounded spatial acoustic environment prober for `?flags=audio-soundscape`
// (`#1131`, `#1132`). Samples `@arcward/worldgen` (`createWater`, `heightAt`, `climateInto`,
// `plantCover`, `featuresNear`) on a compact 9-point local stencil to drive stereo-panned
// surf/rivers/waterfalls, living-world foliage & chorus, canyon cliff echo, and wind shelter.
import type { FootstepMaterial } from '@arcward/audio';
import {
  deltaPosS,
  type Feature,
  type MaterialId,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type Water,
  type WaterSample,
} from '@arcward/core';
import type { ClimateSample, MaterialIds, RingContext } from '@arcward/worldgen';

/** Compact 8-point compass stencil: 4 near points (20 m) + 4 mid points (72 m). */
const STENCIL_OFFSETS: readonly (readonly [number, number, number])[] = [
  [20, 0, 20],
  [-20, 0, 20],
  [0, 20, 20],
  [0, -20, 20],
  [72, 0, 72],
  [-72, 0, 72],
  [0, 72, 72],
  [0, -72, 72],
];

const SUBMERGE_DEPTH_M = 2;
const WATER_AUDIBLE_RANGE_M = 115;
const WATERFALL_AUDIBLE_RANGE_M = 180;
const WATERFALL_FEATURE_RADIUS_M = 220;
const CANOPY_MAX_AGL_M = 54;
const SHELTER_MAX_AGL_M = 55;
const DEFAULT_ONEILL_BANDED_PAIRS = 3;

/**
 * Resolves the active alternating land/window pair count for an O'Neill Option B cylinder
 * (matching `@arcward/worldgen` `resolveCylinderBandPairs` bit-for-bit without importing worldgen):
 * - Open rings (`ends !== 'caps'`): `0`.
 * - Even `bands >= 2` (e.g. `bands: 6` = 3L+3W): `bands / 2` pairs (`3`).
 * - Odd `bands >= 3` (legacy pair count, e.g. `bands: 3`): `bands` pairs (`3`), clamped to `1..12`.
 * - `generator === 'oneill-banded-v1'` with omitted/`<= 1` bands: defaults to `3` pairs.
 */
export function resolveOneillOptionBWindowPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_ONEILL_BANDED_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(12, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_ONEILL_BANDED_PAIRS : 0;
}

/**
 * True when normalized circumferential coordinate `sNorm` in `[0, 1)` lies on a transparent
 * structural glass strip (`phase >= 0.5`) of an O'Neill Option B cylinder.
 */
export function isOneillOptionBWindowStrip(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  sNorm: number,
): boolean {
  const pairs = resolveOneillOptionBWindowPairs(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const wrapped = ((sNorm % 1) + 1) % 1;
  const phase = (((wrapped * pairs) % 1) + 1) % 1;
  return phase >= 0.5;
}

function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
}

function clampPan(x: number): number {
  if (!Number.isFinite(x)) return 0;
  if (x <= -1) return -1;
  if (x >= 1) return 1;
  return Object.is(x, -0) ? 0 : x;
}

/** Projects a local ring-frame offset `(ds, du)` onto the camera right axis `(-sin(yaw), cos(yaw))`. */
export function projectDirectionPan(ds: number, du: number, yawRad: number): number {
  if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(yawRad)) return 0;
  const r = Math.hypot(ds, du);
  if (!(r > 1e-4)) return 0;
  return clampPan((-Math.sin(yawRad) * ds + Math.cos(yawRad) * du) / r);
}

/** Maps a `@arcward/worldgen` numeric `MaterialId` to a procedural `FootstepMaterial` (`#1172`). */
export function mapWorldgenMaterialToFootstep(
  matId: MaterialId,
  ids: Readonly<MaterialIds>,
): FootstepMaterial {
  if (matId === ids.water) return 'water';
  if (matId === ids.sand) return 'sand';
  if (matId === ids.rock) return 'rock';
  if (matId === ids.snow) return 'snow';
  if (matId === ids.foundation) return 'foundation';
  return 'grass';
}

/** Injectable worldgen query seam (real `@arcward/worldgen` in production, fakes in unit tests). */
export interface AcousticWorldQueries {
  readonly heightAt: (ts0: number, s: number, u: number) => number;
  readonly waterAt: (ts0: number, s: number, u: number) => WaterSample;
  readonly climateAt: (sNorm: number, uNorm: number, groundM: number) => ClimateSample;
  readonly plantCover: (ts0: number, s: number, u: number) => number;
  readonly featuresNear?: (pos: RingPos, radiusM: number) => readonly Feature[];
  readonly materialAt?: (ts0: number, s: number, u: number) => FootstepMaterial;
}

/** Spatial acoustic field sample returned by `probeWorldAcoustics`. */
export interface WorldAcousticProbe {
  readonly groundH: number;
  readonly submerged: number;
  readonly waterProximity: number;
  readonly waterFlow: number;
  readonly waterPan: number;
  readonly waterfallProximity: number;
  readonly waterfallPan: number;
  readonly shelter: number;
  readonly cliffEcho: number;
  readonly foliageRustle: number;
  readonly biomeChorus: number;
  readonly wetness: number;
  readonly surfaceMaterial: FootstepMaterial;
}

export interface WorldgenAcousticModule {
  readonly ringContext: (spec: RingSpec) => RingContext;
  readonly createWater: (ctx: RingContext) => Water;
  readonly heightAt: (ctx: RingContext, ts0: number, s: number, u: number) => number;
  readonly materialAt?: (ctx: RingContext, ts0: number, s: number, u: number) => MaterialId;
  readonly createClimateSample: () => ClimateSample;
  readonly climateInto: (
    ctx: RingContext,
    sNorm: number,
    uNorm: number,
    out: ClimateSample,
    groundM?: number,
  ) => ClimateSample;
  readonly plantCover: (ctx: RingContext, ts0: number, s: number, u: number) => number;
  readonly featuresNear: (ctx: RingContext, pos: RingPos, radiusM: number) => readonly Feature[];
}

/** Wraps a cached `@arcward/worldgen` `RingContext` and `Water` service into `AcousticWorldQueries`. */
export function createWorldgenAcousticQueries(
  worldgen: WorldgenAcousticModule,
  spec: RingSpec,
  existingCtx?: RingContext,
): AcousticWorldQueries {
  const ctx = existingCtx && existingCtx.spec === spec ? existingCtx : worldgen.ringContext(spec);
  const water = worldgen.createWater(ctx);
  const climateScratch = worldgen.createClimateSample();
  return {
    heightAt: (ts0, s, u) => worldgen.heightAt(ctx, ts0, s, u),
    waterAt: (ts0, s, u) => water.waterAt(ts0, s, u),
    climateAt: (sNorm, uNorm, groundM) =>
      worldgen.climateInto(ctx, sNorm, uNorm, climateScratch, groundM),
    plantCover: (ts0, s, u) => worldgen.plantCover(ctx, ts0, s, u),
    featuresNear: (pos, radiusM) => worldgen.featuresNear(ctx, pos, radiusM),
    ...(worldgen.materialAt
      ? {
          materialAt: (ts0: number, s: number, u: number) =>
            mapWorldgenMaterialToFootstep(
              (worldgen.materialAt as NonNullable<WorldgenAcousticModule['materialAt']>)(
                ctx,
                ts0,
                s,
                u,
              ),
              ctx.materialIds,
            ),
        }
      : {}),
  };
}

function safeHeight(
  queries: AcousticWorldQueries,
  ts0: number,
  s: number,
  u: number,
  fallback: number,
): number {
  try {
    const h = queries.heightAt(ts0, s, u);
    return Number.isFinite(h) ? h : fallback;
  } catch {
    return fallback;
  }
}

const DRY_WATER: Readonly<WaterSample> = {
  kind: 'none',
  surfaceM: Number.NaN,
  depthM: 0,
  flowS: 0,
  flowU: 0,
};

export function safeSNorm(ts0: number, s: number, circM: number): number {
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const n = (((raw / circM) % 1) + 1) % 1;
    return n >= 1 || !Number.isFinite(n) ? 0 : n;
  }
  const tiles = circM / TILE_BASE_M;
  const wrappedTs0 = ((ts0 % tiles) + tiles) % tiles;
  const wrappedS = ((s % circM) + circM) % circM;
  const n = ((((wrappedTs0 * TILE_BASE_M + wrappedS) / circM) % 1) + 1) % 1;
  return n >= 1 || !Number.isFinite(n) ? 0 : n;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeWater(queries: AcousticWorldQueries, ts0: number, s: number, u: number): WaterSample {
  try {
    const w = queries.waterAt(ts0, s, u);
    return w && typeof w === 'object' && !Array.isArray(w) ? w : DRY_WATER;
  } catch {
    return DRY_WATER;
  }
}

/**
 * Samples local water bodies, waterfalls, terrain relief/canyons, and living biome climate
 * around `pos` to produce physically grounded spatial parameters for `SoundscapeVoice`.
 */
export function probeWorldAcoustics(
  spec: RingSpec,
  pos: RingPos,
  yawRad: number,
  queries: AcousticWorldQueries,
): WorldAcousticProbe {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !queries ||
    typeof queries !== 'object' ||
    Array.isArray(queries)
  ) {
    return {
      groundH: 0,
      submerged: 0,
      waterProximity: 0,
      waterFlow: 0.25,
      waterPan: 0,
      waterfallProximity: 0,
      waterfallPan: 0,
      shelter: 0,
      cliffEcho: 0,
      foliageRustle: 0,
      biomeChorus: 0,
      wetness: 0,
      surfaceMaterial: 'grass',
    };
  }
  const h = Number.isFinite(pos.h) ? pos.h : 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const u = Number.isFinite(pos.u) ? pos.u : 0;
  const safePos: RingPos = { ts0, s, u, h };
  const halfW = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 1e6;

  const groundH = safeHeight(queries, ts0, s, u, h);
  const agl = Math.max(0, h - groundH);
  const centerWater = safeWater(queries, ts0, s, u);
  const centerWet = centerWater.kind !== 'none' && Number.isFinite(centerWater.surfaceM);

  // True submersion works for oceans, inland lakes, and elevated rivers at any altitude.
  const submerged =
    centerWet && h < centerWater.surfaceM
      ? clamp01((centerWater.surfaceM - h) / SUBMERGE_DEPTH_M)
      : 0;

  let waterProx = submerged;
  let waterDirS = 0;
  let waterDirU = 0;
  let waterDirWeight = 0;
  let waterFlowWeighted = 0;
  let waterFlowWeight = 0;

  let wfProx = 0;
  let wfDirS = 0;
  let wfDirU = 0;
  let wfDirWeight = 0;

  if (centerWet) {
    const vertDist = Math.abs(h - centerWater.surfaceM);
    const prox = clamp01(1 - vertDist / 28);
    if (prox > waterProx) waterProx = prox;
    const flowS = Number.isFinite(centerWater.flowS) ? centerWater.flowS : 0;
    const flowU = Number.isFinite(centerWater.flowU) ? centerWater.flowU : 0;
    const flowSpeed = Math.hypot(flowS, flowU);
    const baseFlow =
      centerWater.kind === 'river' || centerWater.kind === 'stream'
        ? clamp01(0.32 + flowSpeed * 0.22)
        : centerWater.kind === 'sea'
          ? 0.34
          : 0.18;
    waterFlowWeighted += baseFlow * (prox + 0.1);
    waterFlowWeight += prox + 0.1;
  }

  let riseSum = 0;
  let maxRise = 0;
  let steepDirs = 0;
  let dryNeighbors = 0;
  let seaNeighbors = 0;

  for (let i = 0; i < STENCIL_OFFSETS.length; i++) {
    const off = STENCIL_OFFSETS[i];
    if (!off) continue;
    const ds = off[0];
    const du = off[1];
    const horizDist = off[2];
    const nextU = Math.max(-halfW, Math.min(halfW, u + du));
    const sampleH = safeHeight(queries, ts0, s + ds, nextU, groundH);
    const sampleW = safeWater(queries, ts0, s + ds, nextU);

    // Terrain shelter and canyon/cliff wall geometry.
    const rise = Math.max(0, sampleH - h);
    riseSum += rise;
    if (rise > maxRise) maxRise = rise;
    if (rise / horizDist > 0.35) steepDirs++;

    const isWet = sampleW.kind !== 'none' && Number.isFinite(sampleW.surfaceM);
    if (!isWet) {
      dryNeighbors++;
      continue;
    }
    if (sampleW.kind === 'sea') seaNeighbors++;

    const dist3 = Math.hypot(ds, du, h - sampleW.surfaceM);
    const rawProx = clamp01(1 - dist3 / WATER_AUDIBLE_RANGE_M);
    const prox = rawProx * rawProx;
    if (prox > 0) {
      if (prox > waterProx) waterProx = prox;
      waterDirS += (ds / horizDist) * prox;
      waterDirU += (du / horizDist) * prox;
      waterDirWeight += prox;

      const flowS = Number.isFinite(sampleW.flowS) ? sampleW.flowS : 0;
      const flowU = Number.isFinite(sampleW.flowU) ? sampleW.flowU : 0;
      const flowSpeed = Math.hypot(flowS, flowU);
      const isShoreBoundary = !centerWet && sampleW.kind === 'sea';
      const sampleFlow =
        sampleW.kind === 'river' || sampleW.kind === 'stream'
          ? clamp01(0.32 + flowSpeed * 0.24)
          : isShoreBoundary
            ? 0.48
            : sampleW.kind === 'sea'
              ? 0.32
              : 0.2;
      waterFlowWeighted += sampleFlow * prox;
      waterFlowWeight += prox;
    }

    // Detect steep flowing cascades / waterfalls directly from water surface drop & flow velocity.
    const isFlowing = sampleW.kind === 'river' || sampleW.kind === 'stream';
    if (isFlowing) {
      const flowS = Number.isFinite(sampleW.flowS) ? sampleW.flowS : 0;
      const flowU = Number.isFinite(sampleW.flowU) ? sampleW.flowU : 0;
      const flowSpeed = Math.hypot(flowS, flowU);
      const surfDrop = centerWet ? Math.abs(sampleW.surfaceM - centerWater.surfaceM) : 0;
      const bedDrop = Math.abs(sampleH - groundH);
      const cascadeScore =
        surfDrop >= 3.5
          ? clamp01((surfDrop - 3) / 14)
          : flowSpeed >= 2.0 && bedDrop >= 6
            ? clamp01((flowSpeed - 1.8) / 2.6) * clamp01((bedDrop - 5) / 15)
            : 0;
      if (cascadeScore > 0) {
        const wDist = clamp01(1 - dist3 / WATERFALL_AUDIBLE_RANGE_M);
        const wProx = wDist * wDist * cascadeScore;
        if (wProx > wfProx) wfProx = wProx;
        wfDirS += (ds / horizDist) * wProx;
        wfDirU += (du / horizDist) * wProx;
        wfDirWeight += wProx;
      }
    }
  }

  // Also check notable waterfall & rim-cascade features within 220 m for long-range roaring stereo.
  if (queries.featuresNear && agl < WATERFALL_FEATURE_RADIUS_M) {
    try {
      const nearby = queries.featuresNear(safePos, WATERFALL_FEATURE_RADIUS_M);
      if (Array.isArray(nearby)) {
        const circM =
          Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 0;
        for (const feat of nearby) {
          if (feat?.kind !== 'waterfall' || !isFinitePos(feat.pos)) continue;
          const dS =
            circM > 0
              ? deltaPosS(safePos, feat.pos, circM)
              : (feat.pos.ts0 - ts0) * TILE_BASE_M + (feat.pos.s - s);
          const dU = feat.pos.u - u;
          const dH = feat.pos.h - h;
          const dist3 = Math.hypot(dS, dU, dH);
          if (!Number.isFinite(dist3) || dist3 >= WATERFALL_FEATURE_RADIUS_M) continue;
          const t = clamp01(1 - dist3 / WATERFALL_FEATURE_RADIUS_M);
          const fProx = t * t;
          if (fProx > wfProx) wfProx = fProx;
          const horiz = Math.hypot(dS, dU);
          if (horiz > 1) {
            wfDirS += (dS / horiz) * fProx;
            wfDirU += (dU / horiz) * fProx;
            wfDirWeight += fProx;
          }
        }
      }
    } catch {
      // Feature queries are additive; fall back to stencil-only waterfall detection cleanly.
    }
  }

  // Coastal surf boost right at a land-sea boundary (standing on beach/headland next to sea).
  if (!centerWet && seaNeighbors > 0 && dryNeighbors > 0 && waterProx > 0) {
    waterProx = Math.min(1, waterProx * 1.15);
  }

  const waterFlow = waterFlowWeight > 0 ? clamp01(waterFlowWeighted / waterFlowWeight) : 0.25;
  const waterPan = waterDirWeight > 1e-4 ? projectDirectionPan(waterDirS, waterDirU, yawRad) : 0;
  const waterfallPan = wfDirWeight > 1e-4 ? projectDirectionPan(wfDirS, wfDirU, yawRad) : 0;

  // Terrain shelter (valleys/bowls) & open-air canyon/cliff slapback, fading smoothly with altitude.
  const reliefFade = clamp01(1 - Math.max(0, agl - 12) / SHELTER_MAX_AGL_M);
  const meanRise = riseSum / STENCIL_OFFSETS.length;
  const shelter = clamp01((meanRise - 4) / 28) * reliefFade;
  const cliffEcho =
    clamp01(((maxRise - 12) / 36) * (0.45 + 0.55 * clamp01(steepDirs / 4))) * reliefFade;

  // Living-world biome canopy rustle & insect/bird chorus from climate + plantCover.
  let wetness = clamp01(spec.oceanFraction ?? 0);
  let foliageRustle = 0;
  let biomeChorus = 0;

  const circM =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const sNorm = safeSNorm(ts0, s, circM);
  const uNorm = Math.max(-1, Math.min(1, u / halfW));
  const onOptionBWindow = isOneillOptionBWindowStrip(spec, sNorm);

  let tempC = 14;
  try {
    const clim = queries.climateAt(sNorm, uNorm, groundH);
    if (clim && typeof clim === 'object') {
      if (Number.isFinite(clim.wetness)) wetness = clamp01(clim.wetness);
      if (Number.isFinite(clim.tempC)) tempC = clim.tempC;
    }
  } catch {
    // Keep ring-level wetness fallback cleanly.
  }

  const canopyFade = clamp01(1 - Math.max(0, agl - 6) / CANOPY_MAX_AGL_M);
  // Transparent O'Neill Option B structural glass strips carry no vegetation or insect/bird chorus.
  if (!onOptionBWindow && canopyFade > 0 && submerged < 0.5 && !centerWet) {
    let cover = 0;
    try {
      const c = queries.plantCover(ts0, s, u);
      if (Number.isFinite(c)) cover = clamp01(c);
    } catch {
      cover = 0;
    }
    foliageRustle = clamp01(cover * (0.55 + 0.45 * wetness)) * canopyFade;
    const warmth = clamp01((tempC - 2) / 20);
    biomeChorus = clamp01(cover * wetness * warmth * 1.45) * canopyFade;
  }

  // Surface footstep material: O'Neill Option B structural glass strips carry no standing water,
  // coastal surf, waterfalls, canyon walls, or foliage — footsteps resolve to resonant `'foundation'`
  // near ground; otherwise shallow wading water overrides ground, and materialAt runs only when near
  // ground (AGL <= 4 m) to keep high-altitude flight probes zero-overhead (#1172).
  let surfaceMaterial: FootstepMaterial = 'grass';
  const hasStandingWater =
    !onOptionBWindow &&
    centerWet &&
    (centerWater.surfaceM > groundH + 0.02 || centerWater.depthM > 0.02);
  if (onOptionBWindow) {
    surfaceMaterial = agl <= 4 ? 'foundation' : 'grass';
  } else if (hasStandingWater && agl <= 2.6 && h <= centerWater.surfaceM + 2.6) {
    surfaceMaterial = 'water';
  } else if (agl <= 4 && queries.materialAt) {
    try {
      const mat = queries.materialAt(ts0, s, u);
      if (typeof mat === 'string' && mat.length > 0) surfaceMaterial = mat;
    } catch {
      surfaceMaterial = 'grass';
    }
  }

  return {
    groundH,
    submerged: onOptionBWindow ? 0 : submerged,
    waterProximity: onOptionBWindow ? 0 : clamp01(waterProx),
    waterFlow: onOptionBWindow ? 0.25 : waterFlow,
    waterPan: onOptionBWindow ? 0 : waterPan,
    waterfallProximity: onOptionBWindow ? 0 : clamp01(wfProx),
    waterfallPan: onOptionBWindow ? 0 : waterfallPan,
    shelter: onOptionBWindow ? 0 : shelter,
    cliffEcho: onOptionBWindow ? 0 : cliffEcho,
    foliageRustle,
    biomeChorus,
    wetness,
    surfaceMaterial,
  };
}
