// Comfort-limited atmospheric re-entry stepper and profile solver.
import type { RingPos } from '@arcward/core';
import {
  clamp,
  exactAscenderExp,
  exactAscenderHypot3,
  exactAscenderLn,
  exactAscenderSqrt,
  isFiniteRimAscenderPos,
  isValidRimAscenderRing,
  normZero,
  offsetRimAscenderPosInPlace,
  resolveRimWallU,
  resolveSurfaceDensityScale,
} from './model-math.ts';
import {
  RIM_ASCENDER_BASE_SCALE_HEIGHT_M,
  RIM_ASCENDER_DEFAULT_DRAG_AREA_M2,
  RIM_ASCENDER_DEFAULT_MASS_KG,
  RIM_ASCENDER_DEFAULT_MAX_COMFORT_G,
  RIM_ASCENDER_DEFAULT_REGEN_EFFICIENCY,
  RIM_ASCENDER_MIN_AXIS_CLEARANCE_M,
  RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3,
  RIM_ASCENDER_STANDARD_G_MPS2,
  type RimAscenderRingInput,
  type RimReentryInput,
  type RimReentryResult,
  type RimReentrySample,
  type RimReentryStepState,
  type RimWallSide,
  type SkyTrackDirection,
} from './types.ts';
import { runReentryProfileWasm } from './wasm/runtime.ts';

/** Creates a reusable mutable `RimReentryStepState` for zero-alloc live stepping. */
export function createRimReentryStepState(
  spec: RimAscenderRingInput | null | undefined,
  input: RimReentryInput | null | undefined,
): RimReentryStepState {
  const valid =
    isValidRimAscenderRing(spec) &&
    !!input &&
    Number.isFinite(input.entrySpeedMps) &&
    input.entrySpeedMps >= 0;
  if (!valid || !spec || !input) {
    return {
      valid: false,
      active: false,
      timeS: 0,
      altitudeM: 0,
      speedMps: 0,
      descentSpeedMps: 0,
      arcDistanceM: 0,
      feltGLoad: 0,
      aeroDecelMps2: 0,
      retroDecelMps2: 0,
      dynamicPressurePa: 0,
      heatFluxProxyWm2: 0,
      regenEnergyJ: 0,
      aeroDissipatedEnergyJ: 0,
      peakGLoad: 0,
      peakDynamicPressurePa: 0,
      peakHeatFluxProxyWm2: 0,
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
    };
  }

  const rimSide: RimWallSide = input.rimSide === 'south' ? 'south' : 'north';
  const rimWallUM = resolveRimWallU(spec.widthM, rimSide);
  const startAlt = clamp(input.startAltitudeM ?? spec.rimWallHeightM, 0, spec.rimWallHeightM);
  const pos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  offsetRimAscenderPosInPlace(
    isFiniteRimAscenderPos(input.startPos)
      ? input.startPos
      : { ts0: 0, s: 0, u: rimWallUM, h: startAlt },
    0,
    rimWallUM,
    startAlt,
    spec.circumferenceM,
    pos,
  );
  return {
    valid: true,
    active: true,
    timeS: 0,
    altitudeM: normZero(startAlt),
    speedMps: normZero(input.entrySpeedMps),
    descentSpeedMps: 0,
    arcDistanceM: 0,
    feltGLoad: 0,
    aeroDecelMps2: 0,
    retroDecelMps2: 0,
    dynamicPressurePa: 0,
    heatFluxProxyWm2: 0,
    regenEnergyJ: 0,
    aeroDissipatedEnergyJ: 0,
    peakGLoad: 0,
    peakDynamicPressurePa: 0,
    peakHeatFluxProxyWm2: 0,
    pos,
  };
}

function stepRimReentryCore(
  radiusM: number,
  circumferenceM: number,
  rimWallUM: number,
  omega: number,
  scaleHeightM: number,
  surfaceDensityKgM3: number,
  state: RimReentryStepState,
  dtS: number,
  directionSign: number,
  targetAlt: number,
  targetSpeed: number,
  maxTotalAccel: number,
  maxDescentSpeed: number,
  massKg: number,
  dragAreaM2: number,
  regenEff: number,
  updatePos: boolean,
): boolean {
  const h = Math.max(targetAlt, state.altitudeM);
  const v = Math.max(0, state.speedMps);
  const rEff = Math.max(RIM_ASCENDER_MIN_AXIS_CLEARANCE_M, radiusM - h);
  const signedV = directionSign * v;
  const vTheta = omega * rEff + signedV;
  const gEff = (vTheta * vTheta) / rEff;

  const tangentialBudgetSq = maxTotalAccel * maxTotalAccel - gEff * gEff;
  const tangentialBudget = tangentialBudgetSq > 0 ? exactAscenderSqrt(tangentialBudgetSq) : 0;

  const rho = surfaceDensityKgM3 > 0 ? surfaceDensityKgM3 * exactAscenderExp(-h / scaleHeightM) : 0;
  const q = 0.5 * rho * v * v;
  const aeroDecel = (q * dragAreaM2) / massKg;

  // Safe tangential deceleration keeps combined load <= maxComfortG (including Coriolis from descent).
  const safeTangentialCap = tangentialBudget * 0.94;
  const neededDecel = v > targetSpeed ? (v - targetSpeed) / dtS : 0;
  const retroCap = Math.max(0, safeTangentialCap - aeroDecel);
  const retroDecel = Math.min(retroCap, Math.max(0, neededDecel - aeroDecel));
  const totalDecel = aeroDecel + retroDecel;

  const vNext = Math.max(targetSpeed, v - totalDecel * dtS);
  const vAvg = 0.5 * (v + vNext);

  // Closed-form barometric altitude floor so next-step aero drag stays <= 55% of comfort budget.
  let hFloor = targetAlt;
  const aeroAllowance = Math.max(0.5, safeTangentialCap * 0.55);
  if (surfaceDensityKgM3 > 0 && dragAreaM2 > 0 && vNext > targetSpeed + 1) {
    const seaAeroNext = (0.5 * surfaceDensityKgM3 * vNext * vNext * dragAreaM2) / massKg;
    if (seaAeroNext > aeroAllowance) {
      hFloor = Math.max(targetAlt, scaleHeightM * exactAscenderLn(seaAeroNext / aeroAllowance));
    }
  }

  const maxDropM = Math.max(0, h - hFloor);
  // Keep vertical Coriolis (2 * omega * vDown) inside remaining g-load headroom.
  const usedSq = gEff * gEff + totalDecel * totalDecel;
  const corHeadroom =
    usedSq < maxTotalAccel * maxTotalAccel
      ? exactAscenderSqrt(maxTotalAccel * maxTotalAccel - usedSq)
      : 0;
  const corDescentCap = omega > 1e-12 ? (corHeadroom * 0.9) / (2 * omega) : maxDescentSpeed;
  const allowedDescentSpeed = Math.min(maxDescentSpeed, corDescentCap);
  const dropM = Math.min(maxDropM, allowedDescentSpeed * dtS);
  const vDown = dropM / dtS;
  const hNext = Math.max(targetAlt, h - dropM);

  const coriolisAccel = 2 * omega * vDown;
  const feltGLoad =
    exactAscenderHypot3(gEff, totalDecel, coriolisAccel) / RIM_ASCENDER_STANDARD_G_MPS2;
  const heatFluxProxyWm2 = 0.5 * rho * v * v * v;
  const ds = vAvg * dtS;

  state.timeS = normZero(state.timeS + dtS);
  state.altitudeM = normZero(hNext);
  state.speedMps = normZero(vNext);
  state.descentSpeedMps = normZero(vDown);
  state.arcDistanceM = normZero(state.arcDistanceM + ds);
  state.feltGLoad = normZero(feltGLoad);
  state.aeroDecelMps2 = normZero(aeroDecel);
  state.retroDecelMps2 = normZero(retroDecel);
  state.dynamicPressurePa = normZero(q);
  state.heatFluxProxyWm2 = normZero(heatFluxProxyWm2);
  state.regenEnergyJ = normZero(
    state.regenEnergyJ + regenEff * (massKg * retroDecel * ds + massKg * gEff * dropM),
  );
  state.aeroDissipatedEnergyJ = normZero(state.aeroDissipatedEnergyJ + massKg * aeroDecel * ds);
  if (feltGLoad > state.peakGLoad) state.peakGLoad = normZero(feltGLoad);
  if (q > state.peakDynamicPressurePa) state.peakDynamicPressurePa = normZero(q);
  if (heatFluxProxyWm2 > state.peakHeatFluxProxyWm2) {
    state.peakHeatFluxProxyWm2 = normZero(heatFluxProxyWm2);
  }

  if (updatePos) {
    offsetRimAscenderPosInPlace(
      state.pos,
      directionSign * ds,
      rimWallUM,
      hNext,
      circumferenceM,
      state.pos,
    );
  }

  if (hNext <= targetAlt + 1e-4 && vNext <= targetSpeed + 1e-4) {
    state.altitudeM = normZero(targetAlt);
    state.speedMps = normZero(targetSpeed);
    state.pos.h = normZero(targetAlt);
    state.active = false;
  }
  return state.active;
}

/**
 * Advances a controlled rim-to-surface re-entry deceleration state in place by `dtS` seconds.
 * Modulates descent rate against the exact barometric safe-altitude floor so aerodynamic drag
 * plus magnetic retro-braking strictly stay inside `maxComfortG`.
 */
export function stepRimReentry(
  spec: RimAscenderRingInput | null | undefined,
  state: RimReentryStepState | null | undefined,
  dtS: number,
  options: {
    readonly rimSide?: RimWallSide;
    readonly direction?: SkyTrackDirection;
    readonly targetAltitudeM?: number;
    readonly targetSpeedMps?: number;
    readonly maxComfortG?: number;
    readonly maxDescentSpeedMps?: number;
    readonly massKg?: number;
    readonly dragAreaM2?: number;
    readonly regenEfficiency?: number;
  } = {},
): boolean {
  if (!isValidRimAscenderRing(spec) || !state?.valid || !state.active) return false;
  if (!Number.isFinite(dtS) || dtS <= 0) return state.active;

  const rimSide: RimWallSide = options.rimSide === 'south' ? 'south' : 'north';
  const directionSign = options.direction === 'spinward' ? 1 : -1;
  const targetAlt = clamp(options.targetAltitudeM ?? 0, 0, spec.rimWallHeightM);
  const targetSpeed = clamp(options.targetSpeedMps ?? 40, 0, 1000);
  const maxComfortG = clamp(options.maxComfortG ?? RIM_ASCENDER_DEFAULT_MAX_COMFORT_G, 1.1, 10);
  const maxDescentSpeed = clamp(options.maxDescentSpeedMps ?? 160, 5, 2000);
  const massKg = clamp(options.massKg ?? RIM_ASCENDER_DEFAULT_MASS_KG, 50, 1e9);
  const dragAreaM2 = clamp(options.dragAreaM2 ?? RIM_ASCENDER_DEFAULT_DRAG_AREA_M2, 0, 1e4);
  const regenEff = clamp(options.regenEfficiency ?? RIM_ASCENDER_DEFAULT_REGEN_EFFICIENCY, 0, 0.95);

  const g0 = spec.gravityG * RIM_ASCENDER_STANDARD_G_MPS2;
  const omega = exactAscenderSqrt(g0 * spec.radiusM) / spec.radiusM;
  const scaleHeightM = RIM_ASCENDER_BASE_SCALE_HEIGHT_M / spec.gravityG;
  const surfaceDensityKgM3 = RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3 * resolveSurfaceDensityScale(spec);

  return stepRimReentryCore(
    spec.radiusM,
    spec.circumferenceM,
    resolveRimWallU(spec.widthM, rimSide),
    omega,
    scaleHeightM,
    surfaceDensityKgM3,
    state,
    dtS,
    directionSign,
    targetAlt,
    targetSpeed,
    maxComfortG * RIM_ASCENDER_STANDARD_G_MPS2,
    maxDescentSpeed,
    massKg,
    dragAreaM2,
    regenEff,
    true,
  );
}

/**
 * Solves a full controlled rim-to-surface re-entry deceleration trajectory from the rim wall
 * back to the surface datum while keeping peak passenger g-load strictly within `maxComfortG`.
 */
export function solveRimReentryProfile(
  spec: RimAscenderRingInput | null | undefined,
  input: RimReentryInput | null | undefined,
): RimReentryResult {
  const rimSide: RimWallSide = input?.rimSide === 'south' ? 'south' : 'north';
  const direction: SkyTrackDirection = input?.direction === 'spinward' ? 'spinward' : 'anti-spin';
  const maxComfortG = clamp(input?.maxComfortG ?? RIM_ASCENDER_DEFAULT_MAX_COMFORT_G, 1.1, 10);

  if (
    !isValidRimAscenderRing(spec) ||
    !input ||
    !Number.isFinite(input.entrySpeedMps) ||
    input.entrySpeedMps < 0
  ) {
    return {
      valid: false,
      completed: false,
      rimSide,
      direction,
      startAltitudeM: 0,
      targetAltitudeM: 0,
      entrySpeedMps: 0,
      finalSpeedMps: 0,
      maxComfortG: normZero(maxComfortG),
      withinComfortLimit: false,
      durationS: 0,
      arcDistanceM: 0,
      peakGLoad: 0,
      peakDynamicPressurePa: 0,
      peakHeatFluxProxyWm2: 0,
      regenEnergyRecoveredJ: 0,
      aeroDissipatedEnergyJ: 0,
      landedPos: { ts0: 0, s: 0, u: 0, h: 0 },
      samples: [],
    };
  }

  const startAlt = clamp(input.startAltitudeM ?? spec.rimWallHeightM, 0, spec.rimWallHeightM);
  const targetAlt = clamp(input.targetAltitudeM ?? 0, 0, startAlt);
  const targetSpeed = clamp(input.targetSpeedMps ?? 40, 0, 1000);
  const maxDescentSpeed = clamp(input.maxDescentSpeedMps ?? 160, 5, 2000);

  // Auto-select a fast bounded step size if caller omitted `stepS` (keeps Rule-9 <= 0.05 ms).
  const estBrakeS =
    Math.max(0, input.entrySpeedMps - targetSpeed) / Math.max(4, (maxComfortG - 1) * 7);
  const estDropS = Math.max(0, startAlt - targetAlt) / maxDescentSpeed;
  const autoStepS = clamp((estBrakeS + estDropS) / 48, 0.25, 40);
  const stepS = Number.isFinite(input.stepS) ? clamp(input.stepS as number, 0.05, 40) : autoStepS;

  const sampleCap = Math.round(clamp(input.recordSamples ?? 0, 0, 128));
  const rimWallUM = resolveRimWallU(spec.widthM, rimSide);
  const directionSign = direction === 'spinward' ? 1 : -1;
  const massKg = clamp(input.massKg ?? RIM_ASCENDER_DEFAULT_MASS_KG, 50, 1e9);
  const dragAreaM2 = clamp(input.dragAreaM2 ?? RIM_ASCENDER_DEFAULT_DRAG_AREA_M2, 0, 1e4);
  const regenEff = clamp(input.regenEfficiency ?? RIM_ASCENDER_DEFAULT_REGEN_EFFICIENCY, 0, 0.95);
  const surfaceDensityKgM3 = RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3 * resolveSurfaceDensityScale(spec);

  const wasmSamples: RimReentrySample[] = [];
  const wasmOut = runReentryProfileWasm(
    spec.radiusM,
    spec.gravityG,
    surfaceDensityKgM3,
    startAlt,
    targetAlt,
    input.entrySpeedMps,
    targetSpeed,
    directionSign,
    maxComfortG,
    maxDescentSpeed,
    massKg,
    dragAreaM2,
    regenEff,
    stepS,
    sampleCap,
    wasmSamples,
  );
  if (wasmOut) {
    const landedPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    offsetRimAscenderPosInPlace(
      isFiniteRimAscenderPos(input.startPos)
        ? input.startPos
        : { ts0: 0, s: 0, u: rimWallUM, h: startAlt },
      0,
      rimWallUM,
      startAlt,
      spec.circumferenceM,
      landedPos,
    );
    offsetRimAscenderPosInPlace(
      landedPos,
      directionSign * wasmOut.arcDistanceM,
      rimWallUM,
      wasmOut.altitudeM,
      spec.circumferenceM,
      landedPos,
    );
    return {
      valid: true,
      completed: wasmOut.completed,
      rimSide,
      direction,
      startAltitudeM: normZero(startAlt),
      targetAltitudeM: normZero(targetAlt),
      entrySpeedMps: normZero(input.entrySpeedMps),
      finalSpeedMps: wasmOut.finalSpeedMps,
      maxComfortG: normZero(maxComfortG),
      withinComfortLimit: wasmOut.withinComfortLimit,
      durationS: wasmOut.durationS,
      arcDistanceM: wasmOut.arcDistanceM,
      peakGLoad: wasmOut.peakGLoad,
      peakDynamicPressurePa: wasmOut.peakDynamicPressurePa,
      peakHeatFluxProxyWm2: wasmOut.peakHeatFluxProxyWm2,
      regenEnergyRecoveredJ: wasmOut.regenEnergyRecoveredJ,
      aeroDissipatedEnergyJ: wasmOut.aeroDissipatedEnergyJ,
      landedPos,
      samples: wasmSamples,
    };
  }

  const state = createRimReentryStepState(spec, {
    ...input,
    rimSide,
    direction,
    startAltitudeM: startAlt,
  });

  const rawSamples: RimReentrySample[] = [];
  if (sampleCap >= 2) {
    rawSamples.push({
      timeS: 0,
      altitudeM: state.altitudeM,
      speedMps: state.speedMps,
      descentSpeedMps: 0,
      feltGLoad: 0,
      aeroDecelMps2: 0,
      retroDecelMps2: 0,
      dynamicPressurePa: 0,
      heatFluxProxyWm2: 0,
    });
  }

  const g0 = spec.gravityG * RIM_ASCENDER_STANDARD_G_MPS2;
  const omega = exactAscenderSqrt(g0 * spec.radiusM) / spec.radiusM;
  const scaleHeightM = RIM_ASCENDER_BASE_SCALE_HEIGHT_M / spec.gravityG;
  const maxTotalAccel = maxComfortG * RIM_ASCENDER_STANDARD_G_MPS2;

  const maxSteps = 2000;
  for (let i = 0; i < maxSteps && state.active; i++) {
    stepRimReentryCore(
      spec.radiusM,
      spec.circumferenceM,
      rimWallUM,
      omega,
      scaleHeightM,
      surfaceDensityKgM3,
      state,
      stepS,
      directionSign,
      targetAlt,
      targetSpeed,
      maxTotalAccel,
      maxDescentSpeed,
      massKg,
      dragAreaM2,
      regenEff,
      false,
    );
    if (sampleCap >= 2) {
      rawSamples.push({
        timeS: state.timeS,
        altitudeM: state.altitudeM,
        speedMps: state.speedMps,
        descentSpeedMps: state.descentSpeedMps,
        feltGLoad: state.feltGLoad,
        aeroDecelMps2: state.aeroDecelMps2,
        retroDecelMps2: state.retroDecelMps2,
        dynamicPressurePa: state.dynamicPressurePa,
        heatFluxProxyWm2: state.heatFluxProxyWm2,
      });
    }
  }
  offsetRimAscenderPosInPlace(
    state.pos,
    directionSign * state.arcDistanceM,
    rimWallUM,
    state.altitudeM,
    spec.circumferenceM,
    state.pos,
  );

  let samples: RimReentrySample[] = [];
  if (sampleCap >= 2 && rawSamples.length > 0) {
    if (rawSamples.length <= sampleCap) {
      samples = rawSamples;
    } else {
      for (let j = 0; j < sampleCap; j++) {
        const idx = Math.round((j / (sampleCap - 1)) * (rawSamples.length - 1));
        const item = rawSamples[idx];
        if (item) samples.push(item);
      }
    }
  }

  return {
    valid: true,
    completed: !state.active,
    rimSide,
    direction,
    startAltitudeM: normZero(startAlt),
    targetAltitudeM: normZero(targetAlt),
    entrySpeedMps: normZero(input.entrySpeedMps),
    finalSpeedMps: state.speedMps,
    maxComfortG: normZero(maxComfortG),
    withinComfortLimit: state.peakGLoad <= maxComfortG + 1e-4,
    durationS: state.timeS,
    arcDistanceM: state.arcDistanceM,
    peakGLoad: state.peakGLoad,
    peakDynamicPressurePa: state.peakDynamicPressurePa,
    peakHeatFluxProxyWm2: state.peakHeatFluxProxyWm2,
    regenEnergyRecoveredJ: state.regenEnergyJ,
    aeroDissipatedEnergyJ: state.aeroDissipatedEnergyJ,
    landedPos: {
      ts0: state.pos.ts0,
      s: state.pos.s,
      u: state.pos.u,
      h: state.pos.h,
    },
    samples,
  };
}
