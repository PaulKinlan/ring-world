// Deterministic ringworld thermal field engine: terminator penumbra surfing, builder spire
// uplifts, rim-cascade mist plumes, and waterfall rebound updrafts
// (docs/tasks/sim-ring-thermals.md, Refs #173). Zero per-tick heap allocations.
import {
  deltaPosS,
  type Feature,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import {
  createLightSample,
  dayFractionAt,
  dayLengthS,
  duskDurationS,
  lightAtInto,
} from '@arcward/light';
import { featuresNear, type RingContext } from '@arcward/worldgen';
import {
  airDensityAt,
  craftAirThicknessM,
  ringOmegaRadS,
  rotatingFrameAccel,
  safeGravityG,
} from '../craft/physics.ts';
import { EARTH_SCALE_HEIGHT_M } from '../craft/tuning.ts';
import { isFiniteRingPos, STANDARD_GRAVITY_MPS2 } from '../player/capsule.ts';
import { DEFAULT_THERMAL_TUNING } from './tuning.ts';
import type {
  TerminatorPhase,
  ThermalColumn,
  ThermalSample,
  ThermalSourceKind,
  ThermalTuning,
} from './types.ts';
import {
  appendRimCascadesWasm,
  evalThermalColumnsWasm,
  markThermalColumnsUpdated,
} from './wasm/index.ts';

const lightNow = createLightSample();
const lightPrev = createLightSample();
const lightNext = createLightSample();
const rotScratch = { aS: 0, aU: 0, aH: 0 };
const cascadeSeenCells = new Set<number>();
const wasmColsScratch = { spireLift: 0, cascadeOnlyLift: 0, waterfallLift: 0 };
const wrappedThermalPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function hasValidLightConfig(light: RingSpec['light'] | undefined): boolean {
  if (!light) return false;
  if (light.kind === 'squares') return light.plates != null;
  if (light.kind === 'orbital') return light.orbit != null;
  if (light.kind === 'artificial') return light.artificial != null;
  return false;
}

function writeWrappedPos(pos: Readonly<RingPos>, circumferenceM: number, out: RingPos): RingPos {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  let ts0 = Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  let s = Number.isFinite(pos.s) ? pos.s : 0;
  if (s < 0 || s >= TILE_BASE_M) {
    const carry = Math.floor(s / TILE_BASE_M);
    s = floorMod(s, TILE_BASE_M);
    if (Number.isFinite(carry) && Number.isFinite(tilesPerRing) && tilesPerRing > 0) {
      ts0 = floorMod(ts0 + carry, tilesPerRing);
    }
  }
  out.ts0 = Number.isFinite(ts0) ? ts0 : 0;
  out.s = Number.isFinite(s) ? s : 0;
  out.u = Number.isFinite(pos.u) ? pos.u : 0;
  out.h = Number.isFinite(pos.h) ? pos.h : 0;
  return out;
}

const SOURCE_ACTIVE_THRESHOLD_MPS = 0.15;
const TERMINATOR_PENUMBRA_EPS = 1e-4;
const TERMINATOR_RATE_EPS = 1e-4;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0) || !Number.isFinite(x)) return 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function isValidRingGeom(spec: RingSpec): boolean {
  return (
    !!spec &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0
  );
}

function wrapTileAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const rawAbsS = wrappedTs0 * TILE_BASE_M + pos.s;
  return Number.isFinite(rawAbsS) ? floorMod(rawAbsS, circumferenceM) : 0;
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function fnv1a32(seed: number, value: number): number {
  let h = (seed ^ (value & 0xff)) >>> 0;
  h = Math.imul(h, 0x01000193) >>> 0;
  h = (h ^ ((value >>> 8) & 0xff)) >>> 0;
  h = Math.imul(h, 0x01000193) >>> 0;
  h = (h ^ ((value >>> 16) & 0xff)) >>> 0;
  h = Math.imul(h, 0x01000193) >>> 0;
  h = (h ^ ((value >>> 24) & 0xff)) >>> 0;
  return Math.imul(h, 0x01000193) >>> 0;
}

function splitMix32Step(state: number): number {
  return (state + 0x9e3779b9) >>> 0;
}

function splitMix32Unit(state: number): number {
  let z = state >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return ((z ^ (z >>> 16)) >>> 0) / 4294967296;
}

function seedToU32(seed: RingSpec['seed']): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return (lo ^ Math.imul(hi, 0x9e3779b9)) >>> 0;
  }
  return 0x811c9dc5;
}

function lightPeriodS(spec: RingSpec): number {
  if (spec.light?.kind === 'squares' && spec.light.plates) {
    const p = spec.light.plates.periodS;
    if (Number.isFinite(p) && p > 0) return p;
  }
  const dayS = dayLengthS(spec);
  return Number.isFinite(dayS) && dayS > 0 ? dayS : 0;
}

/** Allocates a fresh mutable `ThermalSample` scratch struct for allocation-free sampling. */
export function createThermalSample(): ThermalSample {
  return {
    liftMps: 0,
    surgeS: 0,
    surgeU: 0,
    terminatorLiftMps: 0,
    spireLiftMps: 0,
    cascadeLiftMps: 0,
    dominantSource: 'none',
    intensity: 0,
    terminatorPhase: 'none',
    airDensity: 0,
    effectiveG: 1,
  };
}

/** Ring-condition attenuation multiplier for builder spires and rim cascades (`02-star-and-day-night.md`). */
export function conditionStrengthFactor(condition: RingSpec['condition']): number {
  switch (condition) {
    case 'pristine':
      return 1.0;
    case 'weathered':
      return 0.85;
    case 'failing':
      return 0.55;
    case 'wrecked':
      return 0.25;
    default:
      return 1.0;
  }
}

/**
 * Evaluates the dawn/dusk terminator thermal updraft/sink and spinward surge at `(absS, u, heightM, timeS)`
 * directly into `out` without heap allocation.
 */
export function evaluateTerminatorThermal(
  spec: RingSpec,
  absS: number,
  u: number,
  heightM: number,
  aglM: number,
  timeS: number,
  repairedMask = 0,
  out: ThermalSample = createThermalSample(),
  tuning: Readonly<ThermalTuning> = DEFAULT_THERMAL_TUNING,
): ThermalSample {
  out.terminatorLiftMps = 0;
  out.surgeS = 0;
  out.surgeU = 0;
  out.terminatorPhase = 'none';

  if (!isValidRingGeom(spec)) {
    out.airDensity = 0;
    return out;
  }

  const safeH = Number.isFinite(heightM) ? heightM : 0;
  const rho = airDensityAt(spec, safeH);
  const topM = craftAirThicknessM(spec);
  out.airDensity = rho;

  if (
    !(rho > 0) ||
    !(topM > 0) ||
    safeH >= topM ||
    !hasValidLightConfig(spec.light) ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(timeS)
  ) {
    return out;
  }

  const mask = Number.isFinite(repairedMask) ? repairedMask >>> 0 : 0;
  let schemeScale = 1.0;
  let isDegradedArtificial = false;
  if (spec.light?.kind === 'artificial' && spec.light.artificial) {
    const cond = Number.isFinite(spec.light.artificial.condition)
      ? clamp01(spec.light.artificial.condition)
      : 0;
    schemeScale = mask !== 0 ? Math.max(cond, 1.0) : cond;
    if (schemeScale <= 0) return out;
    isDegradedArtificial = cond < 0.999;
  }

  const rawDuskS = duskDurationS(spec);
  const validDusk = Number.isFinite(rawDuskS) && rawDuskS > 0;
  const dtProbe = validDusk ? clamp(rawDuskS * 0.05, 1, 60) : 5;
  const safeDuskS = validDusk ? rawDuskS : 100;

  // Reduce time modulo the lighting period so huge timestamps (e.g. 1e15 s) stay accurate across +/-dtProbe.
  const periodS = lightPeriodS(spec);
  const tWrapped = periodS > 0 ? floorMod(timeS, periodS) : timeS;
  const wrappedAbsS = floorMod(absS, spec.circumferenceM);

  // Degraded artificial rings flicker at noon/midnight on brownout segments; gate cleanly to dawn/dusk windows.
  if (spec.light?.kind === 'artificial' && spec.light.artificial) {
    const frac = dayFractionAt(spec, wrappedAbsS, tWrapped);
    const inDawnOrDusk = (frac > 0.15 && frac < 0.4) || (frac > 0.6 && frac < 0.85);
    if (!inDawnOrDusk) return out;
  }

  lightAtInto(spec, wrappedAbsS, u, tWrapped, lightNow, mask);
  lightAtInto(spec, wrappedAbsS, u, tWrapped - dtProbe, lightPrev, mask);
  lightAtInto(spec, wrappedAbsS, u, tWrapped + dtProbe, lightNext, mask);

  const sunNow = clamp01(lightNow.sunVisible);
  const sunPrev = clamp01(lightPrev.sunVisible);
  const sunNext = clamp01(lightNext.sunVisible);
  const penumbra = 4 * sunNow * (1 - sunNow);
  const dsunDt = (sunNext - sunPrev) / (2 * dtProbe);
  let rate = dsunDt * safeDuskS;

  if (isDegradedArtificial) {
    // Reject dead-rail ember glow (<= 0.08) and 1.25 Hz flicker reversals across +/-0.45*duskDurationS.
    const dtMacro = periodS > 0 ? Math.min(safeDuskS * 0.45, periodS * 0.2) : safeDuskS * 0.45;
    lightAtInto(spec, wrappedAbsS, u, tWrapped - dtMacro, lightPrev, mask);
    lightAtInto(spec, wrappedAbsS, u, tWrapped + dtMacro, lightNext, mask);
    const macroDelta = clamp01(lightNext.sunVisible) - clamp01(lightPrev.sunVisible);
    if (Math.abs(macroDelta) <= 0.15) return out;
    rate = macroDelta;
  }

  if (penumbra <= TERMINATOR_PENUMBRA_EPS || Math.abs(rate) <= TERMINATOR_RATE_EPS) {
    return out;
  }

  const scaleH = EARTH_SCALE_HEIGHT_M / Math.max(0.1, safeGravityG(spec));
  const ceilingM = Math.min(
    topM,
    clamp(
      scaleH * tuning.terminatorCeilingScaleH,
      tuning.terminatorMinCeilingM,
      tuning.terminatorMaxCeilingM,
    ),
  );
  if (safeH >= ceilingM) return out;

  const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 0;
  const lowRamp = 0.35 + 0.65 * smoothstep(0, 60, safeAgl);
  const topTaper = 1 - smoothstep(ceilingM * 0.75, ceilingM, safeH);
  const altFactor = lowRamp * topTaper;
  if (!(altFactor > 0)) return out;

  const rhoFactor = Math.min(1.5, rho);
  const strength = penumbra * rhoFactor * altFactor * schemeScale;
  if (!(strength > 0)) return out;

  if (rate > 0) {
    out.terminatorPhase = 'dawn';
    const dawnMax = finiteOr(
      tuning.terminatorMaxDawnLiftMps,
      DEFAULT_THERMAL_TUNING.terminatorMaxDawnLiftMps,
    );
    const maxSurge = finiteOr(
      tuning.terminatorMaxSurgeMps,
      DEFAULT_THERMAL_TUNING.terminatorMaxSurgeMps,
    );
    const lift = dawnMax * strength;
    const surge = Math.min(maxSurge, maxSurge * strength);
    out.terminatorLiftMps = Number.isFinite(lift) ? lift : 0;
    out.surgeS = Number.isFinite(surge) ? surge : 0;
    out.surgeU = 0;
  } else {
    out.terminatorPhase = 'dusk';
    const duskMax = finiteOr(
      tuning.terminatorMaxDuskSinkMps,
      DEFAULT_THERMAL_TUNING.terminatorMaxDuskSinkMps,
    );
    const sink = duskMax * strength;
    out.terminatorLiftMps = Number.isFinite(sink) ? sink : 0;
    out.surgeS = 0;
    out.surgeU = 0;
  }
  return out;
}

/**
 * Collects deterministic Builder Spire, Waterfall Mist, and Rim-Cascade Mist thermal columns
 * within `queryRadiusM` of `pos` into `out` (reusing `out` to avoid wrapper array churn).
 */
export function collectThermalColumns(
  spec: RingSpec,
  ctx: RingContext | null,
  pos: RingPos,
  queryRadiusM: number,
  out: ThermalColumn[] = [],
  tuning: Readonly<ThermalTuning> = DEFAULT_THERMAL_TUNING,
  featuresOverride?: readonly Feature[] | null,
): ThermalColumn[] {
  out.length = 0;
  if (
    !isValidRingGeom(spec) ||
    !isFiniteRingPos(pos) ||
    !Number.isFinite(queryRadiusM) ||
    queryRadiusM <= 0
  ) {
    return out;
  }

  const C = spec.circumferenceM;
  const W = spec.widthM;
  const halfW = W * 0.5;
  const topM = craftAirThicknessM(spec);
  const condScale = conditionStrengthFactor(spec.condition);

  // 1. Notable-feature columns: Builder Spires ('peak'/'ridge') and Waterfall Mist ('waterfall').
  const features = featuresOverride ?? (ctx ? featuresNear(ctx, pos, queryRadiusM) : null);
  if (features) {
    const scoreSpan = Math.max(1e-6, 1 - tuning.spireMinScore);
    for (let i = 0; i < features.length; i++) {
      const f = features[i];
      if (!f || !isFiniteRingPos(f.pos) || !Number.isFinite(f.score) || !Number.isFinite(f.sizeM)) {
        continue;
      }
      if ((f.kind === 'peak' || f.kind === 'ridge') && f.score >= tuning.spireMinScore) {
        const t = clamp01((f.score - tuning.spireMinScore) / scoreSpan);
        const radiusM = clamp(
          tuning.spireMinRadiusM + t * (tuning.spireMaxRadiusM - tuning.spireMinRadiusM),
          tuning.spireMinRadiusM,
          tuning.spireMaxRadiusM,
        );
        const rawHeight =
          tuning.spireMinHeightM + t * (tuning.spireMaxHeightM - tuning.spireMinHeightM);
        const heightM = topM > 0 ? Math.min(topM, rawHeight) : rawHeight;
        const peakLiftMps =
          tuning.spireMinLiftMps + t * (tuning.spireMaxLiftMps - tuning.spireMinLiftMps);
        out.push({
          id: `spire:${f.kind}:${f.id}`,
          kind: 'spire',
          pos: { ts0: f.pos.ts0, s: f.pos.s, u: f.pos.u, h: f.pos.h },
          radiusM,
          heightM,
          peakLiftMps,
          conditionScale: condScale,
        });
      } else if (f.kind === 'waterfall') {
        const radiusM = clamp(
          Math.max(0, f.sizeM) * tuning.waterfallRadiusScale,
          tuning.waterfallMinRadiusM,
          tuning.waterfallMaxRadiusM,
        );
        const heightM =
          topM > 0 ? Math.min(topM, tuning.waterfallHeightM) : tuning.waterfallHeightM;
        const peakLiftMps = tuning.waterfallPeakLiftMps * (0.7 + 0.3 * clamp01(f.score));
        out.push({
          id: `waterfall:${f.id}`,
          kind: 'waterfall',
          pos: { ts0: f.pos.ts0, s: f.pos.s, u: f.pos.u, h: f.pos.h },
          radiusM,
          heightM,
          peakLiftMps,
          conditionScale: 1.0,
        });
      }
    }
  }

  // 2. Periodic deterministic Rim-Cascade Mist plumes along the +/-widthM/2 rim walls.
  const oceanFrac = Number.isFinite(spec.oceanFraction) ? spec.oceanFraction : 0;
  const rimBandM = Math.min(tuning.rimCascadeBandM, W * tuning.rimCascadeMaxBandWidthFraction);
  if (
    oceanFrac >= tuning.rimCascadeMinOceanFraction &&
    rimBandM > 0 &&
    Number.isFinite(tuning.rimCascadeSpacingM) &&
    tuning.rimCascadeSpacingM > 0
  ) {
    const oceanScale =
      0.35 + 0.65 * clamp01((oceanFrac - tuning.rimCascadeMinOceanFraction) / 0.28);
    const cellCount = Math.max(1, Math.round(C / tuning.rimCascadeSpacingM));
    const cellM = C / cellCount;
    const posAbsS = wrapTileAbsS(pos, C);
    const safePos = writeWrappedPos(pos, C, wrappedThermalPos);
    const centerCell = Math.floor(posAbsS / cellM);
    const maxRadius = tuning.rimCascadeRadiusM * 1.2;
    const searchReachM = queryRadiusM + maxRadius;
    const spanCells = Math.min(Math.floor(cellCount / 2), Math.ceil(searchReachM / cellM) + 1);
    const baseSeed = seedToU32(spec.seed);

    if (
      !appendRimCascadesWasm(
        out,
        baseSeed,
        centerCell,
        spanCells,
        cellCount,
        cellM,
        C,
        halfW,
        rimBandM,
        safePos,
        queryRadiusM,
        topM,
        oceanScale,
        condScale,
        tuning,
      )
    ) {
      for (const side of [-1, 1] as const) {
        const beltInnerU = halfW - rimBandM;
        const distToBelt = side > 0 ? beltInnerU - safePos.u : safePos.u + beltInnerU;
        if (distToBelt > searchReachM) continue;

        cascadeSeenCells.clear();
        const sideTag = side > 0 ? 0x504c5553 : 0x4d494e53;
        for (let dc = -spanCells; dc <= spanCells; dc++) {
          const cellIdx = floorMod(centerCell + dc, cellCount);
          if (cascadeSeenCells.has(cellIdx)) continue;
          cascadeSeenCells.add(cellIdx);

          let rng = fnv1a32(fnv1a32(baseSeed, sideTag), cellIdx);
          rng = splitMix32Step(rng);
          const r0 = splitMix32Unit(rng);
          rng = splitMix32Step(rng);
          const r1 = splitMix32Unit(rng);
          rng = splitMix32Step(rng);
          const r2 = splitMix32Unit(rng);
          rng = splitMix32Step(rng);
          const r3 = splitMix32Unit(rng);

          const sAbs = floorMod((cellIdx + 0.15 + 0.7 * r0) * cellM, C);
          const ts0 = Math.floor(sAbs / TILE_BASE_M);
          const s = sAbs - ts0 * TILE_BASE_M;
          const inset = Math.min(halfW * 0.9, (0.2 + 0.55 * r1) * rimBandM);
          const colPos: RingPos = {
            ts0,
            s,
            u: side * (halfW - inset),
            h: 0,
          };
          const radiusM = tuning.rimCascadeRadiusM * (0.8 + 0.4 * r2);
          const ds = deltaPosS(safePos, colPos, C);
          const du = colPos.u - safePos.u;
          const limit = queryRadiusM + radiusM * 2;
          if (ds * ds + du * du > limit * limit) continue;

          const rawH = tuning.rimCascadeMaxHeightM * (0.7 + 0.3 * r3);
          const heightM = topM > 0 ? Math.min(topM, rawH) : rawH;
          out.push({
            id: `cascade:${side > 0 ? 'p' : 'n'}:${cellIdx}`,
            kind: 'cascade',
            pos: colPos,
            radiusM,
            heightM,
            peakLiftMps: tuning.rimCascadePeakLiftMps * oceanScale,
            conditionScale: condScale,
          });
        }
      }
    }
  }

  markThermalColumnsUpdated(out);
  return out;
}

/**
 * Evaluates the complete ring thermal field (terminator + cached spire/cascade/waterfall columns)
 * directly into `out` with zero heap allocations.
 */
export function evaluateThermalField(
  spec: RingSpec,
  pos: RingPos,
  aglM: number,
  timeS: number,
  columns: readonly ThermalColumn[],
  repairedMask = 0,
  out: ThermalSample = createThermalSample(),
  tuning: Readonly<ThermalTuning> = DEFAULT_THERMAL_TUNING,
): ThermalSample {
  out.liftMps = 0;
  out.surgeS = 0;
  out.surgeU = 0;
  out.terminatorLiftMps = 0;
  out.spireLiftMps = 0;
  out.cascadeLiftMps = 0;
  out.dominantSource = 'none';
  out.intensity = 0;
  out.terminatorPhase = 'none';
  out.airDensity = 0;
  out.effectiveG = safeGravityG(spec);

  if (!isValidRingGeom(spec) || !isFiniteRingPos(pos)) {
    return out;
  }

  const C = spec.circumferenceM;
  const omega = ringOmegaRadS(spec);
  rotatingFrameAccel(spec.radiusM, omega, pos.h, 0, 0, rotScratch);
  out.effectiveG = -rotScratch.aH / STANDARD_GRAVITY_MPS2;

  const rho = airDensityAt(spec, pos.h);
  const topM = craftAirThicknessM(spec);
  out.airDensity = rho;
  if (!(rho > 0) || !(topM > 0) || pos.h >= topM) {
    return out;
  }

  // 1. Terminator thermal contribution (wrap tile index modulo ring tiles ahead of float64 product).
  const absSM = wrapTileAbsS(pos, C);
  evaluateTerminatorThermal(spec, absSM, pos.u, pos.h, aglM, timeS, repairedMask, out, tuning);

  // 2. Columnar thermal contributions (exact float64 deltaPosS across s = 0).
  const rhoFactor = Math.min(1.5, rho);
  let spireLift = 0;
  let cascadeOnlyLift = 0;
  let waterfallLift = 0;

  const safePos = writeWrappedPos(pos, C, wrappedThermalPos);
  const spireAssist = finiteOr(
    tuning.spireEmAssistFloor,
    DEFAULT_THERMAL_TUNING.spireEmAssistFloor,
  );
  if (evalThermalColumnsWasm(columns, safePos, C, rhoFactor, spireAssist, wasmColsScratch)) {
    spireLift = wasmColsScratch.spireLift;
    cascadeOnlyLift = wasmColsScratch.cascadeOnlyLift;
    waterfallLift = wasmColsScratch.waterfallLift;
  } else {
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i] as ThermalColumn;
      if (
        !isFiniteRingPos(col.pos) ||
        !Number.isFinite(col.radiusM) ||
        !(col.radiusM > 0) ||
        !Number.isFinite(col.heightM) ||
        !(col.heightM > 0) ||
        !Number.isFinite(col.peakLiftMps) ||
        !(col.peakLiftMps > 0) ||
        !Number.isFinite(col.conditionScale) ||
        !(col.conditionScale > 0)
      ) {
        continue;
      }

      const zAbove = safePos.h - col.pos.h;
      if (zAbove < -40 || zAbove >= col.heightM) continue;

      const ds = deltaPosS(col.pos, safePos, C);
      const du = safePos.u - col.pos.u;
      const distSq = ds * ds + du * du;
      const maxR2 = 4 * col.radiusM * col.radiusM;
      if (!(distSq < maxR2)) continue;

      const uR = 1 - distSq / maxR2;
      const radial = uR * uR * uR;
      const bottomRamp = smoothstep(-40, 20, zAbove);
      const topTaper = 1 - smoothstep(col.heightM * 0.75, col.heightM, zAbove);
      const vert = bottomRamp * topTaper;
      if (!(vert > 0)) continue;

      const densityScale =
        col.kind === 'spire' ? Math.max(spireAssist * col.conditionScale, rhoFactor) : rhoFactor;
      const contrib = col.peakLiftMps * col.conditionScale * radial * vert * densityScale;

      if (col.kind === 'spire') {
        spireLift += contrib;
      } else if (col.kind === 'cascade') {
        cascadeOnlyLift += contrib;
      } else {
        waterfallLift += contrib;
      }
    }
  }

  out.spireLiftMps = Number.isFinite(spireLift) ? spireLift : 0;
  out.cascadeLiftMps = Number.isFinite(cascadeOnlyLift + waterfallLift)
    ? cascadeOnlyLift + waterfallLift
    : 0;

  const minTotalLift = finiteOr(tuning.minTotalLiftMps, DEFAULT_THERMAL_TUNING.minTotalLiftMps);
  const maxTotalLift = Math.max(
    minTotalLift,
    finiteOr(tuning.maxTotalLiftMps, DEFAULT_THERMAL_TUNING.maxTotalLiftMps),
  );
  const rawTotal = out.terminatorLiftMps + spireLift + cascadeOnlyLift + waterfallLift;
  out.liftMps = Number.isFinite(rawTotal) ? clamp(rawTotal, minTotalLift, maxTotalLift) : 0;

  // Choose dominant source by largest magnitude above calm-air threshold.
  let dominant: ThermalSourceKind = 'none';
  let bestMag = SOURCE_ACTIVE_THRESHOLD_MPS;
  const absTerm = Math.abs(out.terminatorLiftMps);
  if (absTerm >= bestMag) {
    bestMag = absTerm;
    dominant = 'terminator';
  }
  if (spireLift >= bestMag) {
    bestMag = spireLift;
    dominant = 'spire';
  }
  if (cascadeOnlyLift >= bestMag) {
    bestMag = cascadeOnlyLift;
    dominant = 'cascade';
  }
  if (waterfallLift >= bestMag) {
    bestMag = waterfallLift;
    dominant = 'waterfall';
  }
  out.dominantSource = dominant;

  const liftNorm = Math.abs(out.liftMps) / 12.0;
  const surgeNorm =
    tuning.terminatorMaxSurgeMps > 0 ? Math.abs(out.surgeS) / tuning.terminatorMaxSurgeMps : 0;
  out.intensity = clamp01(Math.max(liftNorm, surgeNorm));

  return out;
}

export type { TerminatorPhase };
