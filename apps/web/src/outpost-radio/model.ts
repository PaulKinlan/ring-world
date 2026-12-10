// Pure procedural model for `?flags=outpost-radio` (#2330):
// Deterministic 118.0–136.0 MHz Ring relay/beacon stations, float64 seam-safe distances
// (`deltaPosS`, `ts0 = 1e308`), bearing calculation (`@arcward/detmath`), and 36-bin spectrum meter.
import {
  deltaPosS,
  fromAbsS,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, dcos, dhypot, dsin, floorMod } from '@arcward/detmath';

export const RADIO_MIN_FREQ_MHZ = 118.0;
export const RADIO_MAX_FREQ_MHZ = 136.0;
export const RADIO_STEP_MHZ = 0.1;
export const RADIO_DEFAULT_FREQ_MHZ = 121.5;
export const RADIO_SPECTRUM_BINS = 36;
export const RADIO_LOCK_TOLERANCE_MHZ = 0.25;

export type RadioStationKind =
  | 'builder-relay'
  | 'rimwall-buoy'
  | 'canyon-beacon'
  | 'arch-transponder';

export interface RadioStation {
  readonly id: string;
  readonly callsign: string;
  readonly name: string;
  readonly kind: RadioStationKind;
  readonly kindLabel: string;
  readonly freqMhz: number;
  readonly pos: RingPos;
  readonly powerW: number;
  readonly bulletin: string;
}

export interface TunedStationReading {
  readonly station: RadioStation;
  readonly deltaFreqMhz: number;
  readonly deltaSM: number;
  readonly deltaUM: number;
  readonly distanceM: number;
  readonly bearingLabel: string;
  readonly signalStrength: number;
  readonly signalDb: number;
}

export interface OutpostRadioSnapshot {
  readonly valid: boolean;
  readonly tunedMhz: number;
  readonly stations: readonly RadioStation[];
  readonly locked: TunedStationReading | null;
  readonly nearest: TunedStationReading | null;
  readonly spectrumBins: readonly number[];
  readonly squelchOpen: boolean;
  readonly statusSummary: string;
}

interface StationTemplate {
  readonly kind: RadioStationKind;
  readonly kindLabel: string;
  readonly prefix: string;
  readonly names: readonly string[];
  readonly bulletins: readonly string[];
  readonly uFactor: number;
  readonly basePowerW: number;
}

const STATION_TEMPLATES: readonly StationTemplate[] = [
  {
    kind: 'builder-relay',
    kindLabel: 'Builder Relay',
    prefix: 'RLY',
    names: ['Foundation Spine Relay', 'Anchor Torsion Relay', 'Subplate Harmonic Relay'],
    bulletins: [
      'Lattice strain nominal; foundation waveguides locked.',
      'Coriolis trim beacon steady across meridian sector.',
      'Primary structural bus syncing ring-clock pulse.',
    ],
    uFactor: 0.18,
    basePowerW: 480,
  },
  {
    kind: 'rimwall-buoy',
    kindLabel: 'Rimwall Weather Buoy',
    prefix: 'BUOY',
    names: ['North Rim Shear Buoy', 'South Rim Barometric Buoy', 'Rimwall Updraft Buoy'],
    bulletins: [
      'Katabatic shear 14 m/s descending along outer containment wall.',
      'Upper-slab barometric trough steady; crisp visibility above 4 km.',
      'Rimwall thermal cascade active; crosswind advisory for light craft.',
    ],
    uFactor: 0.44,
    basePowerW: 320,
  },
  {
    kind: 'canyon-beacon',
    kindLabel: 'Canyon Beacon',
    prefix: 'BCN',
    names: ['Basalt Gorge Nav Beacon', 'Sunken Basin Echo Marker', 'Red Mesa Drift Beacon'],
    bulletins: [
      'Low-altitude canyon glide corridor clear; thermal lift present.',
      'River gorge acoustic echo markers calibrated for night pass.',
      'Surface mist thinning along valley floor; clear descent vector.',
    ],
    uFactor: 0.29,
    basePowerW: 240,
  },
  {
    kind: 'arch-transponder',
    kindLabel: 'Arch Survey Transponder',
    prefix: 'ARCH',
    names: ['Zenith Arch Transponder', 'Antipode Horizon Marker', 'Spineway Survey Transponder'],
    bulletins: [
      'Overhead arch triangulation pulse locked on sunline axis.',
      'High-band telemetry bouncing clear across equatorial cloud deck.',
      'Trans-arch optical survey ping received; baseline calibrated.',
    ],
    uFactor: 0.08,
    basePowerW: 640,
  },
];

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function fnv1a32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function nextSeed(seed: number): number {
  return (Math.imul(seed, 1664525) + 1013904223) >>> 0;
}

/** Clamps and snaps a candidate VHF frequency to `0.1 MHz` steps in `[118.0, 136.0]`. */
export function tuneFrequencyMhz(freqMhz: number): number {
  if (!Number.isFinite(freqMhz)) return RADIO_DEFAULT_FREQ_MHZ;
  const clamped = clamp(freqMhz, RADIO_MIN_FREQ_MHZ, RADIO_MAX_FREQ_MHZ);
  const tenths = Math.round(clamped * 10);
  const snapped = tenths / 10;
  return cleanZero(clamp(snapped, RADIO_MIN_FREQ_MHZ, RADIO_MAX_FREQ_MHZ));
}

function isValidRingSpec(spec: RingSpec | null | undefined): spec is RingSpec {
  return Boolean(
    spec &&
      typeof spec === 'object' &&
      Number.isFinite(spec.circumferenceM) &&
      spec.circumferenceM >= TILE_BASE_M &&
      Number.isFinite(spec.widthM) &&
      spec.widthM > 0,
  );
}

/** Sanitizes a RingPos (handling `NaN`, `Infinity`, `-0`, and huge `ts0 = 1e308` cleanly). */
export function sanitizeRadioPos(pos: RingPos | null | undefined, spec: RingSpec): RingPos {
  if (!pos || typeof pos !== 'object') {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const circ = spec.circumferenceM;
  const halfW = spec.widthM * 0.5;
  const tiles = circ / TILE_BASE_M;
  const rawTs0 = Number.isFinite(pos.ts0) ? cleanZero(floorMod(Math.floor(pos.ts0), tiles)) : 0;
  const rawS = Number.isFinite(pos.s) ? cleanZero(pos.s) : 0;
  const rawU = Number.isFinite(pos.u) ? cleanZero(clamp(pos.u, -halfW, halfW)) : 0;
  const rawH = Number.isFinite(pos.h) ? cleanZero(pos.h) : 0;
  const normalised = normalisePos({ ts0: rawTs0, s: rawS, u: rawU, h: rawH }, circ);
  return {
    ts0: cleanZero(normalised.ts0),
    s: cleanZero(normalised.s),
    u: cleanZero(normalised.u),
    h: cleanZero(normalised.h),
  };
}

/** Deterministically populates 12 Arcward VHF stations across the ring circumference and width. */
export function buildOutpostStations(spec: RingSpec | null | undefined): readonly RadioStation[] {
  if (!isValidRingSpec(spec)) return [];

  let seed = fnv1a32(
    `${spec.name}|${spec.ringClass}|${Math.round(spec.circumferenceM)}|${Math.round(spec.widthM)}`,
  );
  const count = 12;
  const usedTenths = new Set<number>();
  const stations: RadioStation[] = [];
  const halfW = spec.widthM * 0.5;

  for (let i = 0; i < count; i++) {
    const tpl = STATION_TEMPLATES[i % STATION_TEMPLATES.length] as StationTemplate;
    const variantIdx = Math.floor(i / STATION_TEMPLATES.length);

    seed = nextSeed(seed);
    const jitterFrac = ((seed & 0xffff) / 65536 - 0.5) * 0.55;
    const baseS = ((i + 0.5 + jitterFrac) / count) * spec.circumferenceM;

    seed = nextSeed(seed);
    const uSign = (seed & 1) === 0 ? 1 : -1;
    const uJitter = 0.85 + ((seed >>> 8) & 0xff) / 850;
    const u = cleanZero(
      clamp(uSign * tpl.uFactor * spec.widthM * uJitter, -halfW * 0.92, halfW * 0.92),
    );

    // Unique 0.1 MHz channel spaced cleanly across 118.2 - 135.8 MHz.
    seed = nextSeed(seed);
    let tenths = 1182 + ((i * 15 + (seed % 11)) % 176);
    while (usedTenths.has(tenths)) {
      tenths = tenths >= 1358 ? 1182 : tenths + 1;
    }
    usedTenths.add(tenths);
    const freqMhz = tenths / 10;

    const pos = normalisePos(fromAbsS(baseS, spec.circumferenceM, u, 48), spec.circumferenceM);
    const name = tpl.names[variantIdx % tpl.names.length] ?? tpl.kindLabel;
    const bulletin = tpl.bulletins[variantIdx % tpl.bulletins.length] ?? tpl.kindLabel;
    const codeNum = String(i + 1).padStart(2, '0');

    stations.push({
      id: `${tpl.kind}-${codeNum}`,
      callsign: `${tpl.prefix}-${codeNum}`,
      name,
      kind: tpl.kind,
      kindLabel: tpl.kindLabel,
      freqMhz,
      pos: {
        ts0: cleanZero(pos.ts0),
        s: cleanZero(pos.s),
        u: cleanZero(pos.u),
        h: cleanZero(pos.h),
      },
      powerW: tpl.basePowerW,
      bulletin,
    });
  }

  return stations;
}

/** Formats signed ring-relative bearing (`Spinward` / `Anti-Spinward` / `Rimward`). */
export function formatStationBearing(deltaSM: number, deltaUM: number): string {
  const absSVal = deltaSM < 0 ? -deltaSM : deltaSM;
  const absUVal = deltaUM < 0 ? -deltaUM : deltaUM;
  if (absSVal < 1 && absUVal < 1) return 'Overhead';
  const parts: string[] = [];
  if (absSVal >= absUVal * 0.35) {
    parts.push(deltaSM >= 0 ? 'Spinward' : 'Anti-Spinward');
  }
  if (absUVal >= absSVal * 0.35) {
    parts.push(deltaUM >= 0 ? '+Rim' : '-Rim');
  }
  return parts.length > 0 ? parts.join(' · ') : 'Spinward';
}

/** Formats radial distance cleanly in metres or kilometres. */
export function formatRangeDistance(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 0) return '--';
  if (distanceM < 1_000) return `${Math.round(distanceM)} m`;
  if (distanceM < 100_000) return `${(distanceM / 1_000).toFixed(1)} km`;
  return `${Math.round(distanceM / 1_000).toLocaleString('en-US')} km`;
}

function measureStationReading(
  station: RadioStation,
  playerPos: RingPos,
  spec: RingSpec,
  tunedMhz: number,
  timeS: number,
): TunedStationReading {
  const deltaSM = cleanZero(deltaPosS(playerPos, station.pos, spec.circumferenceM));
  const deltaUM = cleanZero(station.pos.u - playerPos.u);
  const distanceM = cleanZero(dhypot(deltaSM, deltaUM));
  const rawDeltaFreq = tunedMhz - station.freqMhz;
  const deltaFreqMhz = cleanZero(rawDeltaFreq < 0 ? -rawDeltaFreq : rawDeltaFreq);

  // Smooth ring-horizon path model: strong local reception within ~150 km, fading across orbital distance.
  const normScaleM = clamp(spec.circumferenceM * 0.04, 150_000, 12_000_000);
  const scaledD = distanceM / normScaleM;
  const propGain = 1 / (1 + scaledD * scaledD * 3.5);
  const powerBoost = clamp(station.powerW / 400, 0.75, 1.35);
  const freqSelectivity = 1 / (1 + deltaFreqMhz * deltaFreqMhz * 22);
  const phaseWave = 0.94 + 0.06 * dsin(cleanZero(timeS * 1.3 + station.freqMhz));

  const signalStrength = cleanZero(
    clamp(propGain * powerBoost * freqSelectivity * phaseWave, 0, 1),
  );
  const signalDb = cleanZero(Math.round(-110 + signalStrength * 78));

  return {
    station,
    deltaFreqMhz,
    deltaSM,
    deltaUM,
    distanceM,
    bearingLabel: formatStationBearing(deltaSM, deltaUM),
    signalStrength,
    signalDb,
  };
}

/** Scans to the next (`dir = 1`) or previous (`dir = -1`) station frequency on the ring network. */
export function stepScanFrequency(
  stations: readonly RadioStation[],
  currentMhz: number,
  dir: 1 | -1,
): number {
  const tuned = tuneFrequencyMhz(currentMhz);
  if (stations.length === 0) return tuned;
  const sorted = [...stations].map((s) => s.freqMhz).sort((a, b) => a - b);
  if (dir > 0) {
    for (const f of sorted) {
      if (f > tuned + 0.01) return f;
    }
    return sorted[0] ?? tuned;
  }
  for (let i = sorted.length - 1; i >= 0; i--) {
    const f = sorted[i];
    if (f !== undefined && f < tuned - 0.01) return f;
  }
  return sorted[sorted.length - 1] ?? tuned;
}

/** Evaluates live tuned signal, spectrum meter bins, and nearest/locked station readout. */
export function evaluateOutpostRadio(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  tunedMhz: number,
  timeS = 0,
): OutpostRadioSnapshot {
  const safeFreq = tuneFrequencyMhz(tunedMhz);
  const safeTime = Number.isFinite(timeS) ? cleanZero(floorMod(timeS, 86_400)) : 0;

  if (!isValidRingSpec(spec)) {
    const emptyBins = new Array<number>(RADIO_SPECTRUM_BINS).fill(0.06);
    return {
      valid: false,
      tunedMhz: safeFreq,
      stations: [],
      locked: null,
      nearest: null,
      spectrumBins: emptyBins,
      squelchOpen: false,
      statusSummary: `${safeFreq.toFixed(1)} MHz · Receiver awaiting ring telemetry`,
    };
  }

  const safePos = sanitizeRadioPos(pos, spec);
  const stations = buildOutpostStations(spec);

  let locked: TunedStationReading | null = null;
  let nearest: TunedStationReading | null = null;

  for (const station of stations) {
    const reading = measureStationReading(station, safePos, spec, safeFreq, safeTime);
    if (!nearest || reading.distanceM < nearest.distanceM) {
      nearest = reading;
    }
    if (
      reading.deltaFreqMhz <= RADIO_LOCK_TOLERANCE_MHZ &&
      (!locked || reading.signalStrength > locked.signalStrength)
    ) {
      locked = reading;
    }
  }

  // Build 36 deterministic spectrum bins across 118.0 - 136.0 MHz (0.5 MHz per bin).
  const spanMhz = RADIO_MAX_FREQ_MHZ - RADIO_MIN_FREQ_MHZ;
  const binStepMhz = spanMhz / RADIO_SPECTRUM_BINS;
  const spectrumBins: number[] = [];
  for (let i = 0; i < RADIO_SPECTRUM_BINS; i++) {
    const centerMhz = RADIO_MIN_FREQ_MHZ + (i + 0.5) * binStepMhz;
    const baseFloor = 0.06 + 0.03 * (0.5 + 0.5 * dcos(cleanZero(safeTime * 2.1 + i * 0.9)));
    let peak = baseFloor;
    for (const st of stations) {
      const df = centerMhz - st.freqMhz;
      const absDf = df < 0 ? -df : df;
      if (absDf > 0.75) continue;
      const ds = cleanZero(deltaPosS(safePos, st.pos, spec.circumferenceM));
      const du = cleanZero(st.pos.u - safePos.u);
      const dist = cleanZero(dhypot(ds, du));
      const normScale = clamp(spec.circumferenceM * 0.04, 150_000, 12_000_000);
      const sRatio = dist / normScale;
      const proximity = 1 / (1 + sRatio * sRatio * 2.4);
      const binShape = 1 / (1 + absDf * absDf * 14);
      const level = clamp(0.18 + proximity * 0.82, 0.12, 1.0) * binShape;
      if (level > peak) peak = level;
    }
    spectrumBins.push(cleanZero(clamp(peak, 0.05, 1)));
  }

  const squelchOpen = Boolean(locked && locked.signalStrength >= 0.14);
  const statusSummary = locked
    ? `${safeFreq.toFixed(1)} MHz · ${locked.station.callsign} (${locked.station.kindLabel}) · ${locked.signalDb} dBm · ${locked.station.bulletin}`
    : nearest
      ? `${safeFreq.toFixed(1)} MHz · Carrier scan · Nearest ${nearest.station.callsign} on ${nearest.station.freqMhz.toFixed(1)} MHz (${formatRangeDistance(nearest.distanceM)})`
      : `${safeFreq.toFixed(1)} MHz · Quiet band`;

  return {
    valid: true,
    tunedMhz: safeFreq,
    stations,
    locked,
    nearest,
    spectrumBins,
    squelchOpen,
    statusSummary,
  };
}
