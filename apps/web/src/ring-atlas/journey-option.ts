// Evaluates a complete multi-stop Direct or Scenic JourneyOption: ETA range, daylight at arrival,
// weather & forecast horizon checks, wall-clock arrival formatting, and safety classification.
import type { RingPos, RingSpec, WorldAddress } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { formatLocalClock, wallMsFor } from '../upcoming/model.ts';
import {
  buildWaypointShareUrl,
  computeWaypointBearing,
  formatEtaS,
  normZero,
} from '../waypoints/model.ts';
import { resolveJourneyVehicleSpeedMps } from './journey-env.ts';
import { evaluateJourneyLeg, MIN_LEG_SAMPLES } from './journey-legs.ts';
import type {
  JourneyEnvironmentAdapter,
  JourneyForecastStatus,
  JourneyLeg,
  JourneyLightState,
  JourneyOption,
  JourneyPlaceCandidate,
  JourneyPlanInput,
  JourneySafetyStatus,
  JourneyStop,
  JourneyVehicleMode,
  JourneyVerifiedCoverage,
  JourneyWarning,
} from './journey-types.ts';

function classifyLightState(sunVisible: number | undefined): JourneyLightState {
  if (typeof sunVisible !== 'number' || !Number.isFinite(sunVisible)) return 'unknown';
  if (sunVisible >= 0.5) return 'daylight';
  if (sunVisible >= 0.02) return 'twilight';
  return 'night-or-eclipse';
}

function formatEtaRangeText(minS: number | null, maxS: number | null): string {
  if (minS === null || maxS === null || !Number.isFinite(minS) || !Number.isFinite(maxS)) {
    return 'ETA unavailable';
  }
  if (maxS < 0.5) return '0s (at destination)';
  const a = formatEtaS(minS);
  const b = formatEtaS(maxS);
  return a === b ? a : `${a} – ${b}`;
}

function formatWallArrivalText(
  minS: number | null,
  maxS: number | null,
  clock: JourneyPlanInput['clock'],
  fmt: JourneyPlanInput['whenFormat'],
): { readonly text: string; readonly paused: boolean } {
  if (minS === null || maxS === null) return { text: 'Unavailable', paused: false };
  if (!clock || !Number.isFinite(clock.nowGameS) || !Number.isFinite(clock.nowMs)) {
    return { text: 'Unavailable (no ring clock)', paused: false };
  }
  if (!(clock.rate > 0)) {
    return { text: 'Unavailable (simulation paused)', paused: true };
  }
  const wMin = wallMsFor(clock.nowGameS + minS, clock);
  const wMax = wallMsFor(clock.nowGameS + maxS, clock);
  if (wMin === null || wMax === null) return { text: 'Unavailable (clock paused)', paused: true };
  const tMin = formatLocalClock(wMin, clock.nowMs, fmt);
  const tMax = formatLocalClock(wMax, clock.nowMs, fmt);
  return { text: tMin === tMax ? `~${tMin}` : `${tMin} – ${tMax}`, paused: false };
}

function explainAttraction(c: JourneyPlaceCandidate): string {
  const tag =
    c.source === 'bookmark' || c.source === 'pin'
      ? 'Saved spot'
      : c.source === 'watched'
        ? 'Watched site'
        : c.category;
  return c.summary ? `${tag}: ${c.summary}` : `${tag}: ${c.name}`;
}

export interface BuildJourneyOptionParams {
  readonly id: 'direct' | 'scenic';
  readonly title: string;
  readonly stopPlaces: readonly JourneyPlaceCandidate[];
  readonly destination: JourneyPlaceCandidate;
  readonly spec: RingSpec;
  readonly address: WorldAddress;
  readonly originPos: RingPos;
  readonly mode: JourneyVehicleMode | null;
  readonly liveSpeedMps?: number;
  readonly clock: JourneyPlanInput['clock'];
  readonly whenFormat: JourneyPlanInput['whenFormat'];
  readonly env: JourneyEnvironmentAdapter;
  readonly sampleBudget: number;
}

/** Builds a complete evaluated Direct or Scenic option across legs, weather, light, and ETA. */
export function buildJourneyOption(params: BuildJourneyOptionParams): JourneyOption {
  const allStops = [...params.stopPlaces, params.destination];
  const legs: JourneyLeg[] = [];
  const allWarnings: JourneyWarning[] = [];
  let totalTravelledM = 0;
  let totalClimbM = 0;
  let totalSamples = 0;
  let allTerrainAvailable = true;
  let anyUnsampledGap = false;
  let curPos = params.originPos;
  let curName = 'Current position';

  const perLegBudget = Math.max(
    MIN_LEG_SAMPLES,
    Math.floor(params.sampleBudget / Math.max(1, allStops.length)) - 1,
  );
  for (const st of allStops) {
    const res = evaluateJourneyLeg(
      params.spec,
      curName,
      st.name,
      curPos,
      st.pos,
      params.mode,
      perLegBudget,
      params.env,
    );
    legs.push(res.leg);
    allWarnings.push(...res.leg.warnings);
    totalTravelledM += res.leg.travelledM;
    totalClimbM += res.climbGainM;
    totalSamples += res.leg.sampleCount;
    if (!res.terrainAvailable) allTerrainAvailable = false;
    if (res.leg.hasUnsampledGap) anyUnsampledGap = true;
    curPos = st.pos;
    curName = st.name;
  }

  const directBearing = computeWaypointBearing(
    params.spec,
    params.address,
    params.originPos,
    [0, 0],
    {
      id: params.destination.id,
      kind: 'landmark',
      name: params.destination.name,
      category: params.destination.category,
      summary: params.destination.summary,
      pos: params.destination.pos,
      createdAtMs: 0,
    },
  );
  const straightLineM = normZero(directBearing.horizontalM);
  const detourExtraM = normZero(Math.max(0, totalTravelledM - straightLineM));
  const blockedReasons = legs.flatMap((l) => l.blockedReasons);
  const speedMps =
    params.mode !== null ? resolveJourneyVehicleSpeedMps(params.mode, params.liveSpeedMps) : null;
  const noVehicle = params.mode === null || speedMps === null;
  if (noVehicle) {
    allWarnings.push({
      code: 'no_usable_vehicle',
      severity: 'danger',
      locationName: params.destination.name,
      detail: 'No usable vehicle or travel mode available — ETA cannot be estimated.',
    });
  }

  const feasible = !noVehicle && blockedReasons.length === 0;
  let etaMinS: number | null = null;
  let etaMaxS: number | null = null;
  let maxWind = 0;
  let maxPrecip = 0;
  let forecastStatus: JourneyForecastStatus = 'missing';
  const stopsOut: JourneyStop[] = [];
  const departTimeS =
    params.clock && Number.isFinite(params.clock.nowGameS) ? params.clock.nowGameS : null;
  const departLight =
    departTimeS !== null && params.env.sampleLight
      ? classifyLightState(params.env.sampleLight(params.originPos, departTimeS).sunVisible)
      : 'unknown';

  if (feasible && speedMps !== null) {
    const rawMin = totalTravelledM > 0.5 ? normZero(totalTravelledM / speedMps) : 0;
    const climbFactor = 1 + clamp((totalClimbM / Math.max(200, totalTravelledM)) * 1.4, 0, 0.75);
    const sampleFactor = anyUnsampledGap ? 1.18 : 1.05;
    let rawMax = rawMin > 0 ? normZero(rawMin * climbFactor * sampleFactor) : 0;

    if (!params.env.weatherAvailable || departTimeS === null) {
      forecastStatus = 'missing';
      allWarnings.push({
        code: 'forecast_missing',
        severity: 'info',
        locationName: params.destination.name,
        detail: !params.env.weatherAvailable
          ? 'Weather forecast unavailable (weather flag or forecast data inactive).'
          : 'Weather forecast unavailable without active game clock.',
      });
    } else if (rawMax > params.env.forecastHorizonS) {
      forecastStatus = 'beyond-horizon';
      allWarnings.push({
        code: 'beyond_horizon',
        severity: 'caution',
        locationName: params.destination.name,
        detail: `Estimated arrival exceeds ${Math.round(params.env.forecastHorizonS / 3600)} h forecast horizon — future weather unknown.`,
      });
    } else {
      forecastStatus = 'available';
    }

    let cumDist = 0;
    for (let i = 0; i < allStops.length; i++) {
      cumDist += legs[i]?.travelledM ?? 0;
      const frac = totalTravelledM > 0.5 ? cumDist / totalTravelledM : 1;
      const st = allStops[i] as JourneyPlaceCandidate;
      const sMin = normZero(rawMin * frac);
      let wNote = 'Forecast unavailable';
      let stLight: JourneyLightState = 'unknown';

      if (forecastStatus === 'available' && departTimeS !== null && params.env.sampleWeather) {
        const w = params.env.sampleWeather(
          st.pos,
          departTimeS + sMin,
          departTimeS + params.env.forecastHorizonS,
        );
        if (w) {
          if (w.windSpeedMps > maxWind) maxWind = w.windSpeedMps;
          if (w.precipRate > maxPrecip) maxPrecip = w.precipRate;
          if (w.stormDue) {
            const stormAt = formatEtaS(Math.max(0, w.stormDue.startS - departTimeS));
            wNote = `${w.stormDue.kind} storm expected (+${stormAt})`;
            allWarnings.push({
              code: 'storm',
              severity: 'caution',
              locationName: st.name,
              detail: `${w.stormDue.kind} storm forecast near ${st.name} around +${stormAt}.`,
            });
          } else if (w.precipKind !== 'none' && w.precipRate >= 0.3) {
            wNote = `Active ${w.precipKind} (${Math.round(w.precipRate * 100)}%)`;
            allWarnings.push({
              code: 'storm',
              severity: 'caution',
              locationName: st.name,
              detail: `${w.precipKind} squall active near ${st.name}.`,
            });
          } else if (w.visibilityM <= 2_500 || w.windSpeedMps >= 20) {
            wNote = `Gusts ${Math.round(w.windSpeedMps)} m/s · vis ${Math.round(w.visibilityM)} m`;
            allWarnings.push({
              code: 'wind_visibility',
              severity: 'caution',
              locationName: st.name,
              detail: `High crosswind (${Math.round(w.windSpeedMps)} m/s) or low visibility near ${st.name}.`,
            });
          } else {
            wNote = 'Clear within forecast';
          }
        }
      } else if (forecastStatus === 'beyond-horizon') {
        wNote = 'Beyond forecast horizon';
      }

      const weatherDrag = 1 + maxPrecip * 0.25 + clamp(maxWind / Math.max(10, speedMps), 0, 0.4);
      const sMax = normZero(sMin * climbFactor * sampleFactor * weatherDrag);
      if (i === allStops.length - 1) {
        rawMax = normZero(rawMin * climbFactor * sampleFactor * weatherDrag);
      }
      if (departTimeS !== null && params.env.sampleLight) {
        stLight = classifyLightState(
          params.env.sampleLight(st.pos, departTimeS + (sMin + sMax) * 0.5).sunVisible,
        );
      }
      stopsOut.push({
        id: st.id,
        name: st.name,
        category: st.category,
        source: st.source,
        pos: st.pos,
        addressUrl: st.addressUrl,
        attractionReason:
          i < params.stopPlaces.length ? explainAttraction(st) : 'Selected destination',
        arrivalEtaMinS: sMin,
        arrivalEtaMaxS: sMax,
        arrivalLight: stLight,
        weatherNote: wNote,
      });
    }
    etaMinS = rawMin;
    etaMaxS = rawMax;
  } else {
    for (let i = 0; i < allStops.length; i++) {
      const st = allStops[i] as JourneyPlaceCandidate;
      stopsOut.push({
        id: st.id,
        name: st.name,
        category: st.category,
        source: st.source,
        pos: st.pos,
        addressUrl: st.addressUrl,
        attractionReason:
          i < params.stopPlaces.length ? explainAttraction(st) : 'Selected destination',
        arrivalEtaMinS: null,
        arrivalEtaMaxS: null,
        arrivalLight: 'unknown',
        weatherNote: blockedReasons[0] ?? 'Unavailable',
      });
    }
    if (!params.env.weatherAvailable || departTimeS === null) forecastStatus = 'missing';
  }

  const arrivalLight = stopsOut.at(-1)?.arrivalLight ?? 'unknown';
  if (departLight === 'daylight' && arrivalLight === 'twilight') {
    allWarnings.push({
      code: 'dusk_arrival',
      severity: 'caution',
      locationName: params.destination.name,
      detail: `Departs in daylight but reaches ${params.destination.name} around dusk.`,
    });
  } else if (arrivalLight === 'night-or-eclipse') {
    allWarnings.push({
      code: 'night_eclipse',
      severity: 'caution',
      locationName: params.destination.name,
      detail: `Arrives at ${params.destination.name} during darkness or ring eclipse.`,
    });
  }

  const wall = formatWallArrivalText(etaMinS, etaMaxS, params.clock, params.whenFormat);
  if (wall.paused) {
    allWarnings.push({
      code: 'clock_paused',
      severity: 'info',
      locationName: params.destination.name,
      detail: 'Simulation is paused — real-world wall arrival time is unavailable.',
    });
  }

  const verifiedCoverage: JourneyVerifiedCoverage = !allTerrainAvailable
    ? 'unavailable'
    : anyUnsampledGap
      ? 'sampled-coarse'
      : 'complete';
  const hasCaution = allWarnings.some((w) => w.severity === 'caution' || w.severity === 'danger');
  const safety: JourneySafetyStatus = !feasible
    ? 'blocked'
    : !allTerrainAvailable
      ? 'unverified'
      : anyUnsampledGap || hasCaution
        ? 'caution'
        : 'passable';

  const dedupWarnings: JourneyWarning[] = [];
  const seenWarn = new Set<string>();
  for (const w of allWarnings) {
    const k = `${w.code}|${w.locationName}`;
    if (!seenWarn.has(k)) {
      seenWarn.add(k);
      dedupWarnings.push(w);
    }
  }
  const firstCaution = dedupWarnings.find((w) => w.severity !== 'info');
  const stopNames = params.stopPlaces.map((s) => s.name).join(' → ');
  const tradeoffSummary = !feasible
    ? `Blocked (${blockedReasons[0] ?? 'no usable vehicle'}).`
    : params.id === 'direct'
      ? `Shortest line (${Math.round(totalTravelledM)} m surface vs ${Math.round(straightLineM)} m straight). ${firstCaution ? firstCaution.detail : 'Clear along sampled terrain.'}`
      : `+${Math.round(detourExtraM)} m via ${stopNames} (${stopsOut
          .slice(0, -1)
          .map((s) => s.attractionReason)
          .join('; ')}). ${firstCaution ? firstCaution.detail : 'Clear detour.'}`;

  return {
    id: params.id,
    kind: params.id,
    title: params.title,
    vehicleMode: params.mode,
    speedMps,
    feasible,
    safety,
    blockedReason: blockedReasons[0] ?? (noVehicle ? 'No usable vehicle available' : null),
    straightLineM,
    travelledM: normZero(totalTravelledM),
    detourExtraM,
    bearingDeg: directBearing.bearingDeg,
    cardinal: directBearing.cardinal,
    etaMinS,
    etaMaxS,
    etaText: formatEtaRangeText(etaMinS, etaMaxS),
    wallArrivalText: wall.text,
    arrivalLight,
    forecastStatus,
    verifiedCoverage,
    sampleCount: totalSamples,
    destinationAddress:
      params.destination.addressUrl ||
      buildWaypointShareUrl(params.spec, params.address, params.destination.pos),
    stops: stopsOut,
    legs,
    tradeoffSummary,
    warnings: dedupWarnings,
  };
}
