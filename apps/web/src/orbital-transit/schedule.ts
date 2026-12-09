import { normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import { clamp, dcos, dsin, dsqrt, floorMod } from '@arcward/detmath';

export type TransitPresetId = 'live' | 'great' | 'small' | 'bishop';

export type TransitRouteId = 'rim-express' | 'arch-chord' | 'spill-maglev' | 'terminator-shuttle';

export interface ChordSavingsResult {
  readonly arcDeg: number;
  readonly surfaceArcM: number;
  readonly chordDistM: number;
  readonly distanceSavedM: number;
  readonly savedPct: number;
  readonly sagittaM: number;
}

export interface StationArrival {
  readonly id: string;
  readonly name: string;
  readonly arcDeg: number;
  readonly elevationM: number;
  readonly etaS: number;
}

export interface OrbitalTransitInput {
  readonly spec?: RingSpec;
  readonly pos?: RingPos;
  readonly timeS?: number;
  readonly presetId?: TransitPresetId;
  readonly routeId?: TransitRouteId;
}

export interface OrbitalTransitSample {
  readonly presetId: TransitPresetId;
  readonly presetLabel: string;
  readonly routeId: TransitRouteId;
  readonly routeLabel: string;
  readonly transitMode: 'rail' | 'chord';
  readonly radiusM: number;
  readonly cruiseSpeedMps: number;
  readonly spinVelocityMps: number;
  readonly spinwardG: number;
  readonly antiSpinwardG: number;
  readonly nextStationName: string;
  readonly nextStationEtaS: number;
  readonly legSavings: ChordSavingsResult;
  readonly stations: readonly StationArrival[];
}

export interface OrbitalTransitPrefs {
  readonly presetId: TransitPresetId;
  readonly routeId: TransitRouteId;
}

export const ORBITAL_TRANSIT_STORAGE_KEY = 'arcward.orbital-transit.v1';
const EARTH_G_MS2 = 9.80665;
const TWO_PI = 2 * Math.PI;

interface PresetShape {
  readonly label: string;
  readonly radiusM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
}

const PRESETS: Record<Exclude<TransitPresetId, 'live'>, PresetShape> = {
  great: {
    label: 'Great Ring',
    radiusM: 153_000_000_000,
    circumferenceM: TWO_PI * 153_000_000_000,
    gravityG: 1,
  },
  small: {
    label: 'Small Ring',
    radiusM: 5_000_000,
    circumferenceM: TWO_PI * 5_000_000,
    gravityG: 1,
  },
  bishop: {
    label: 'Bishop Ring',
    radiusM: 1_000_000,
    circumferenceM: TWO_PI * 1_000_000,
    gravityG: 1,
  },
};

interface RouteDef {
  readonly label: string;
  readonly mode: 'rail' | 'chord';
  readonly speedMps: number;
  readonly legArcDeg: number;
  readonly stations: readonly {
    readonly id: string;
    readonly name: string;
    readonly frac01: number;
    readonly elevationM: number;
  }[];
}

export const TRANSIT_ROUTES: Record<TransitRouteId, RouteDef> = {
  'rim-express': {
    label: 'Rim Express',
    mode: 'rail',
    speedMps: 600,
    legArcDeg: 45,
    stations: [
      { id: 're-1', name: 'Fist-of-God Hub', frac01: 0.08, elevationM: 180 },
      { id: 're-2', name: 'North Rim Anchor', frac01: 0.33, elevationM: 1450 },
      { id: 're-3', name: 'Basin Transfer', frac01: 0.58, elevationM: 42 },
      { id: 're-4', name: 'Rimwall Spire', frac01: 0.83, elevationM: 3200 },
    ],
  },
  'arch-chord': {
    label: 'Arch Chord Ferry',
    mode: 'chord',
    speedMps: 3_200,
    legArcDeg: 90,
    stations: [
      { id: 'ac-1', name: 'Axis Gate Alpha', frac01: 0.0, elevationM: 12_000 },
      { id: 'ac-2', name: 'Quadrant Drop East', frac01: 0.25, elevationM: 8_400 },
      { id: 'ac-3', name: 'Zenith Node', frac01: 0.5, elevationM: 14_200 },
      { id: 'ac-4', name: 'Quadrant Drop West', frac01: 0.75, elevationM: 8_400 },
    ],
  },
  'spill-maglev': {
    label: 'Spill-Peak Maglev',
    mode: 'rail',
    speedMps: 420,
    legArcDeg: 30,
    stations: [
      { id: 'sm-1', name: 'Footwall Depot', frac01: 0.12, elevationM: 320 },
      { id: 'sm-2', name: 'Timberline Switch', frac01: 0.28, elevationM: 1_120 },
      { id: 'sm-3', name: 'Alpine Crest', frac01: 0.48, elevationM: 2_650 },
      { id: 'sm-4', name: 'Spillway Overlook', frac01: 0.72, elevationM: 3_800 },
    ],
  },
  'terminator-shuttle': {
    label: 'Terminator Shuttle',
    mode: 'chord',
    speedMps: 1_850,
    legArcDeg: 60,
    stations: [
      { id: 'ts-1', name: 'Dawn Edge Relay', frac01: 0.15, elevationM: 5_200 },
      { id: 'ts-2', name: 'Noon Meridian', frac01: 0.42, elevationM: 6_400 },
      { id: 'ts-3', name: 'Dusk Gate', frac01: 0.68, elevationM: 5_200 },
      { id: 'ts-4', name: 'Umbra Watch', frac01: 0.92, elevationM: 7_100 },
    ],
  },
};

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function resolveTransitPreset(presetId: TransitPresetId, liveSpec?: RingSpec): PresetShape {
  if (presetId !== 'live') return PRESETS[presetId];
  if (!liveSpec) return PRESETS.great;
  const radiusM =
    Number.isFinite(liveSpec.radiusM) && liveSpec.radiusM > 1000
      ? liveSpec.radiusM
      : PRESETS.great.radiusM;
  const circumferenceM =
    Number.isFinite(liveSpec.circumferenceM) && liveSpec.circumferenceM > 1000
      ? liveSpec.circumferenceM
      : TWO_PI * radiusM;
  const gravityG = clamp(finiteOr(liveSpec.gravityG, 1), 0.05, 15);
  return {
    label: `Live (${liveSpec.name || liveSpec.ringClass})`,
    radiusM,
    circumferenceM,
    gravityG,
  };
}

/**
 * Computes Rule-7 Ringworld chord distance (`2*R*sin(theta/2)`) vs surface rim
 * arc (`R*theta`), absolute/percentage distance saved, and chord sagitta.
 */
export function computeChordSavings(radiusM: number, arcDeg: number): ChordSavingsResult {
  const safeR = Math.max(1000, finiteOr(radiusM, PRESETS.great.radiusM));
  const safeDeg = normZero(clamp(finiteOr(arcDeg, 60), 1, 180));
  const phiRad = safeDeg * (Math.PI / 180);
  const halfPhi = phiRad * 0.5;
  const surfaceArcM = normZero(safeR * phiRad);
  const chordDistM = normZero(2 * safeR * dsin(halfPhi));
  const distanceSavedM = normZero(Math.max(0, surfaceArcM - chordDistM));
  const savedPct = normZero(surfaceArcM > 0 ? (distanceSavedM / surfaceArcM) * 100 : 0);
  const sagittaM = normZero(safeR * (1 - dcos(halfPhi)));
  return {
    arcDeg: safeDeg,
    surfaceArcM,
    chordDistM,
    distanceSavedM,
    savedPct,
    sagittaM,
  };
}

/**
 * Computes Ringworld Builder Transit arrival board, next-station ETA, spinward vs
 * antispinward acceleration G-load, and chord-ferry savings via `@arcward/detmath`.
 */
export function computeTransitSchedule(input: OrbitalTransitInput): OrbitalTransitSample {
  const presetId: TransitPresetId = input.presetId ?? 'live';
  const routeId: TransitRouteId = isValidRouteId(input.routeId) ? input.routeId : 'rim-express';
  const preset = resolveTransitPreset(presetId, input.spec);
  const route = TRANSIT_ROUTES[routeId];

  const pos = input.pos
    ? normalisePos(
        {
          ts0: Number.isFinite(input.pos.ts0) ? Number.parseInt(String(input.pos.ts0), 10) || 0 : 0,
          s: finiteOr(input.pos.s, 0),
          u: finiteOr(input.pos.u, 0),
          h: finiteOr(input.pos.h, 12),
        },
        preset.circumferenceM,
      )
    : { ts0: 0, s: 0, u: 0, h: 12 };

  const absS = pos.ts0 * 262_144 + pos.s;
  const playerFrac = floorMod(absS / Math.max(1, preset.circumferenceM), 1);
  const simTimeS = normZero(finiteOr(input.timeS, 0));

  const gMs2 = preset.gravityG * EARTH_G_MS2;
  const spinVelocityMps = normZero(dsqrt(gMs2 * preset.radiusM));
  const denom = preset.radiusM * EARTH_G_MS2;
  const vSpinward = spinVelocityMps + route.speedMps;
  const vAnti = spinVelocityMps - route.speedMps;
  const spinwardG = normZero((vSpinward * vSpinward) / denom);
  const antiSpinwardG = normZero((vAnti * vAnti) / denom);

  // Train/ferry advances continuously around the ring by simTimeS
  const trainAdvanceFrac = floorMod((simTimeS * route.speedMps) / preset.circumferenceM, 1);

  const stations: StationArrival[] = route.stations.map((st) => {
    const curStationFrac = floorMod(st.frac01 + trainAdvanceFrac, 1);
    const deltaFrac = floorMod(curStationFrac - playerFrac, 1);
    const arcDeg = normZero(deltaFrac * 360);
    const legDistM =
      route.mode === 'chord'
        ? 2 * preset.radiusM * dsin(deltaFrac * Math.PI)
        : deltaFrac * preset.circumferenceM;
    const etaS = normZero(legDistM / Math.max(1, route.speedMps));
    return {
      id: st.id,
      name: st.name,
      arcDeg,
      elevationM: st.elevationM,
      etaS,
    };
  });

  stations.sort((a, b) => a.etaS - b.etaS);
  const nextStation = stations[0] ?? {
    id: 'default',
    name: 'Central Hub',
    arcDeg: 0,
    elevationM: 0,
    etaS: 0,
  };

  return {
    presetId,
    presetLabel: preset.label,
    routeId,
    routeLabel: route.label,
    transitMode: route.mode,
    radiusM: preset.radiusM,
    cruiseSpeedMps: route.speedMps,
    spinVelocityMps,
    spinwardG,
    antiSpinwardG,
    nextStationName: nextStation.name,
    nextStationEtaS: nextStation.etaS,
    legSavings: computeChordSavings(preset.radiusM, route.legArcDeg),
    stations,
  };
}

function isValidPresetId(v: unknown): v is TransitPresetId {
  return v === 'live' || v === 'great' || v === 'small' || v === 'bishop';
}

function isValidRouteId(v: unknown): v is TransitRouteId {
  return (
    v === 'rim-express' || v === 'arch-chord' || v === 'spill-maglev' || v === 'terminator-shuttle'
  );
}

export function loadOrbitalTransitPrefs(
  storage?: Pick<Storage, 'getItem'> | null,
): OrbitalTransitPrefs {
  const defaults: OrbitalTransitPrefs = { presetId: 'live', routeId: 'rim-express' };
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(ORBITAL_TRANSIT_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const rec = parsed as Record<string, unknown>;
    const presetId =
      Object.hasOwn(rec, 'presetId') && isValidPresetId(rec.presetId)
        ? rec.presetId
        : defaults.presetId;
    const routeId =
      Object.hasOwn(rec, 'routeId') && isValidRouteId(rec.routeId) ? rec.routeId : defaults.routeId;
    return { presetId, routeId };
  } catch {
    return defaults;
  }
}

export function saveOrbitalTransitPrefs(
  prefs: OrbitalTransitPrefs,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(
      ORBITAL_TRANSIT_STORAGE_KEY,
      JSON.stringify({
        presetId: isValidPresetId(prefs.presetId) ? prefs.presetId : 'live',
        routeId: isValidRouteId(prefs.routeId) ? prefs.routeId : 'rim-express',
      }),
    );
  } catch {
    // Non-fatal in private browsing or quota-restricted environments.
  }
}
