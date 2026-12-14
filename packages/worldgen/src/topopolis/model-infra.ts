// Infrastructure thermal loop, axial lamp/baffle duty cycle, quad-river impeller
// homeostasis, counter-flowing inter-segment advection, and autonomous habitat governor
// for topopolis habitats (design 74).
// Pure deterministic arithmetic via @arcward/detmath (zero banned Math.* / ** / Date.now).
import { clamp, dcos, dsin, lerp, smoothstep } from '@arcward/detmath';
import {
  TOPOPOLIS_MAX_SEGMENTS,
  TOPOPOLIS_RIVER_LANES,
  type TopopolisControlOverrides,
  type TopopolisGovernorState,
  type TopopolisScenarioId,
  type TopopolisSegmentState,
} from './types.ts';

const TWO_PI = 2 * Math.PI;
const STEFAN_FACTOR_SCALE = 1.65e-8;
const SPACE_SINK_TEMP_K = 62;
const ADVECTION_SCRATCH_TRACER = new Float64Array(TOPOPOLIS_MAX_SEGMENTS);
const ADVECTION_SCRATCH_DO = new Float64Array(TOPOPOLIS_MAX_SEGMENTS);
const ADVECTION_SCRATCH_CLARITY = new Float64Array(TOPOPOLIS_MAX_SEGMENTS);

export interface ScenarioMultipliers {
  readonly impeller: number;
  readonly lamp: number;
  readonly radiator: number;
  readonly strictness: number;
  readonly traceMetal: number;
  readonly dispersalBoost: number;
}

/** Resolves effective multipliers combining manual controls with the active fault/policy scenario. */
export function resolveScenarioMultipliers(
  controls: TopopolisControlOverrides,
): ScenarioMultipliers {
  const sc: TopopolisScenarioId = controls.activeScenario;
  let impeller = controls.impellerPowerScale;
  let lamp = controls.lampDutyScale;
  let radiator = controls.radiatorEfficiencyScale;
  let strictness = controls.governorStrictness;
  let traceMetal = controls.traceMetalSupplyScale;
  let dispersalBoost = 0;

  if (sc === 'impeller-outage') impeller *= 0.24;
  else if (sc === 'lamp-failure') lamp *= 0.34;
  else if (sc === 'radiator-fouling') radiator *= 0.32;
  else if (sc === 'policy-relaxation') strictness *= 0.25;
  else if (sc === 'relocation-surge') {
    strictness = clamp(strictness * 1.25 + 0.15, 0, 1);
    dispersalBoost = 0.65;
  } else if (sc === 'metallurgy-leak') {
    traceMetal *= 1.85;
    strictness *= 0.7;
  }

  return {
    impeller: clamp(impeller, 0.05, 1.5),
    lamp: clamp(lamp, 0.05, 1.5),
    radiator: clamp(radiator, 0.08, 1.5),
    strictness: clamp(strictness, 0.02, 1.0),
    traceMetal: clamp(traceMetal, 0.05, 2.0),
    dispersalBoost,
  };
}

/** Updates one segment's alternating axial lamp, double-shell thermal radiator, and quad-river lanes. */
export function stepSegmentInfrastructure(
  seg: TopopolisSegmentState,
  controls: TopopolisControlOverrides,
  simHours: number,
  dtDays: number,
): void {
  const mult = resolveScenarioMultipliers(controls);
  const alpha = clamp(dtDays * 0.22, 0.02, 0.45);

  // Alternating axial illumination & R/3 baffle cycle per segment.
  const phaseRad = ((simHours / 24 + seg.segmentIndex * 0.5) % 1) * TWO_PI;
  const lampWave = 0.5 + 0.5 * dsin(phaseRad);
  seg.isDayPhase = lampWave >= 0.48;
  const baffleCycle = clamp(0.18 + 0.44 * (1 - lampWave) + 0.12 * (1 - mult.lamp), 0.1, 0.88);
  seg.baffleOcclusion = baffleCycle;
  seg.lampOutput = clamp(lampWave * mult.lamp * (1 - 0.18 * seg.borealFactor), 0.02, 1.4);
  seg.irradiance = clamp(seg.lampOutput * (1 - 0.52 * baffleCycle), 0.04, 1.25);

  // Double-shell heat balance: inner heat load vs thermoelectric conversion & outer Stefan-Boltzmann T^4 radiator.
  const spaceSinkT2 = SPACE_SINK_TEMP_K * SPACE_SINK_TEMP_K;
  const spaceSinkT4 = spaceSinkT2 * spaceSinkT2;
  const outerT2 = seg.outerShellTempK * seg.outerShellTempK;
  const outerT4 = outerT2 * outerT2;
  const radiatedMW = STEFAN_FACTOR_SCALE * mult.radiator * Math.max(0, outerT4 - spaceSinkT4);
  seg.radiatorRejectionMW = radiatedMW;

  const metabolicMW =
    24 + seg.amphibious.cohortCount * 0.8 + seg.lampOutput * 76 * (1 - 0.22 * seg.borealFactor);
  const thermalDelta = Math.max(0, seg.tempC + 273.15 - seg.outerShellTempK);
  seg.thermoelectricMW = clamp(thermalDelta * 1.45 * mult.radiator, 1.5, 42);

  const shellEquilibriumK = clamp(
    228 + metabolicMW * 0.65 + (1 - mult.radiator) * 58 - seg.borealFactor * 14,
    185,
    375,
  );
  seg.outerShellTempK = clamp(lerp(seg.outerShellTempK, shellEquilibriumK, alpha), 170, 390);

  const coolingSink = clamp(radiatedMW * 0.14 * mult.radiator, 2, 48);
  const targetTempC = clamp(
    24.5 -
      17.5 * seg.borealFactor +
      (seg.lampOutput - 0.5) * 9.5 +
      (1 - mult.radiator) * 11 -
      coolingSink * 0.22,
    -12,
    42,
  );
  seg.tempC = clamp(lerp(seg.tempC, targetTempC, alpha * 0.85), -14, 44);

  // Cold-end boreal ice growth when habitat cools below freezing threshold.
  const iceTarget = clamp(smoothstep(6, -5, seg.tempC) * (0.45 + 0.55 * seg.borealFactor), 0, 0.92);
  seg.borealIceFraction = clamp(lerp(seg.borealIceFraction, iceTarget, alpha * 0.55), 0, 0.95);

  // Quad-river benthic impeller hydrology & homeostasis per lane.
  const floraClean = seg.clades.benthicFlora * 0.5 + seg.clades.riverShoals * 0.3;
  let flowSum = 0;
  let doSum = 0;
  let claritySum = 0;
  for (let k = 0; k < TOPOPOLIS_RIVER_LANES; k++) {
    const lane = seg.lanes[k];
    if (!lane) continue;
    const lanePhase = 0.94 + 0.06 * dcos(k * 1.57 + seg.segmentIndex * 0.7);
    lane.impellerOutput = clamp(mult.impeller * lanePhase, 0.04, 1.5);
    const targetFlow = clamp(
      lane.impellerOutput * 1.85 * (1 - 0.35 * seg.borealIceFraction),
      0.12,
      3.2,
    );
    lane.flowSpeedMS = lerp(lane.flowSpeedMS, targetFlow, alpha);

    const targetFiltration = clamp(
      0.32 + 0.48 * floraClean * (0.4 + 0.6 * lane.impellerOutput),
      0.08,
      1.0,
    );
    lane.bioFiltration = lerp(lane.bioFiltration, targetFiltration, alpha);

    const targetDO = clamp(
      0.34 + 0.46 * lane.impellerOutput + 0.22 * floraClean - 0.12 * smoothstep(22, 36, seg.tempC),
      0.08,
      1.0,
    );
    lane.dissolvedOxygen = lerp(lane.dissolvedOxygen, targetDO, alpha);

    const targetSediment = clamp(
      0.52 - 0.26 * lane.bioFiltration - 0.22 * lane.impellerOutput,
      0.05,
      0.92,
    );
    lane.sedimentLoad = lerp(lane.sedimentLoad, targetSediment, alpha);
    lane.clarity = clamp(1 - 0.78 * lane.sedimentLoad + 0.18 * lane.bioFiltration, 0.08, 0.99);

    flowSum += lane.flowSpeedMS;
    doSum += lane.dissolvedOxygen;
    claritySum += lane.clarity;
  }

  seg.meanFlowSpeedMS = flowSum / TOPOPOLIS_RIVER_LANES;
  seg.meanDissolvedOxygen = doSum / TOPOPOLIS_RIVER_LANES;
  seg.meanClarity = claritySum / TOPOPOLIS_RIVER_LANES;
}

/**
 * Advects lane tracers and water quality cyclically along the four alternating rivers:
 * lanes 0 & 2 advance foreward (`+1` segment); lanes 1 & 3 advance aftward (`-1` segment).
 */
export function advectRiverLanesAcrossSegments(
  segments: TopopolisSegmentState[],
  dtDays: number,
): void {
  const n = segments.length;
  if (n <= 1) return;

  for (let laneIdx = 0; laneIdx < TOPOPOLIS_RIVER_LANES; laneIdx++) {
    const dir = laneIdx % 2 === 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const lane = segments[i]?.lanes[laneIdx];
      ADVECTION_SCRATCH_TRACER[i] = lane ? lane.tracerConc : 0;
      ADVECTION_SCRATCH_DO[i] = lane ? lane.dissolvedOxygen : 0.5;
      ADVECTION_SCRATCH_CLARITY[i] = lane ? lane.clarity : 0.5;
    }

    for (let i = 0; i < n; i++) {
      const dst = segments[i]?.lanes[laneIdx];
      if (!dst) continue;
      const upstreamIdx = (i - dir + n) % n;
      const upstreamLane = segments[upstreamIdx]?.lanes[laneIdx];
      const mix = clamp((upstreamLane ? upstreamLane.flowSpeedMS : 1) * dtDays * 0.14, 0.01, 0.42);
      dst.tracerConc = clamp(
        lerp(ADVECTION_SCRATCH_TRACER[i] ?? 0, ADVECTION_SCRATCH_TRACER[upstreamIdx] ?? 0, mix),
        0,
        1,
      );
      dst.dissolvedOxygen = clamp(
        lerp(ADVECTION_SCRATCH_DO[i] ?? 0.5, ADVECTION_SCRATCH_DO[upstreamIdx] ?? 0.5, mix * 0.35),
        0.05,
        1.0,
      );
      dst.clarity = clamp(
        lerp(
          ADVECTION_SCRATCH_CLARITY[i] ?? 0.5,
          ADVECTION_SCRATCH_CLARITY[upstreamIdx] ?? 0.5,
          mix * 0.35,
        ),
        0.05,
        0.99,
      );
    }
  }
}

/** Advances the autonomous habitat governor's surveillance, pre-steam tech cap, coinage, and dispersals. */
export function stepHabitatGovernor(
  gov: TopopolisGovernorState,
  segments: readonly TopopolisSegmentState[],
  controls: TopopolisControlOverrides,
  dtDays: number,
): void {
  const n = Math.max(1, segments.length);
  const mult = resolveScenarioMultipliers(controls);
  let meanToolAptitude = 0;
  let meanOvercrowd = 0;
  let infraFault = 0;
  for (let i = 0; i < n; i++) {
    const seg = segments[i];
    if (!seg) continue;
    meanToolAptitude += seg.amphibious.toolUseAptitude;
    meanOvercrowd += seg.amphibious.overcrowdingPressure;
    infraFault += Math.max(0, 0.65 - seg.meanDissolvedOxygen) + Math.max(0, seg.tempC - 28) * 0.05;
  }
  meanToolAptitude /= n;
  meanOvercrowd /= n;
  infraFault = clamp(infraFault / n, 0, 1);

  const alpha = clamp(dtDays * 0.12, 0.01, 0.35);
  const survTarget = clamp(
    0.42 + 0.54 * mult.strictness - 0.18 * gov.dissidentTechnicians,
    0.15,
    0.99,
  );
  gov.surveillanceCoverage = clamp(lerp(gov.surveillanceCoverage, survTarget, alpha), 0.1, 0.99);

  const metalTarget = clamp(0.28 * mult.traceMetal - 0.08 * mult.strictness, 0.04, 0.95);
  gov.traceMetalReserve = clamp(lerp(gov.traceMetalReserve, metalTarget, alpha), 0.04, 0.98);
  gov.coinageCirculation = clamp(
    lerp(gov.coinageCirculation, 0.45 + 0.4 * (1 - gov.traceMetalReserve), alpha),
    0.1,
    0.98,
  );

  const leakFactor = controls.activeScenario === 'metallurgy-leak' ? 0.32 : 0;
  const policyRelaxFactor = controls.activeScenario === 'policy-relaxation' ? 0.28 : 0;
  const techPressure = clamp(
    meanToolAptitude * 0.65 +
      gov.traceMetalReserve * 0.3 +
      leakFactor +
      policyRelaxFactor -
      gov.surveillanceCoverage * 0.35 * mult.strictness,
    0.05,
    0.95,
  );
  const techCap = clamp(0.48 + (1 - mult.strictness) * 0.34 + leakFactor * 0.6, 0.35, 0.96);
  gov.preSteamTechIndex = clamp(
    lerp(gov.preSteamTechIndex, Math.min(techCap, techPressure), alpha * 0.6),
    0.05,
    0.96,
  );

  // Relocation dispersals activate cleanly on overcrowding, tech creep, or relocation-surge.
  const triggerDispersal =
    mult.dispersalBoost +
    smoothstep(0.32, 0.85, meanOvercrowd) * 0.45 +
    smoothstep(0.44, 0.72, gov.preSteamTechIndex) * mult.strictness * 0.4;
  gov.activeDispersalPulse = clamp(
    lerp(gov.activeDispersalPulse, clamp(triggerDispersal, 0, 1), alpha * 1.4),
    0,
    1,
  );
  if (gov.activeDispersalPulse > 0.35 && dtDays > 0) {
    gov.relocationEvents += Math.max(1, Math.round(gov.activeDispersalPulse * 2));
  }

  const enforcementTarget = clamp(
    0.18 + 0.52 * mult.strictness + 0.35 * gov.activeDispersalPulse,
    0.05,
    1.0,
  );
  gov.enforcementAuxiliaries = clamp(
    lerp(gov.enforcementAuxiliaries, enforcementTarget, alpha),
    0.05,
    1.0,
  );

  const dissidentTarget = clamp(
    0.06 +
      0.28 * mult.strictness +
      0.25 * infraFault +
      0.16 * gov.activeDispersalPulse -
      (1 - mult.strictness) * 0.08,
    0.02,
    0.85,
  );
  gov.dissidentTechnicians = clamp(
    lerp(gov.dissidentTechnicians, dissidentTarget, alpha * 0.5),
    0.02,
    0.9,
  );
  gov.interventionPressure = clamp(
    0.45 * gov.enforcementAuxiliaries +
      0.35 * gov.activeDispersalPulse +
      0.2 * gov.dissidentTechnicians,
    0,
    1,
  );
}
