// Deterministic Ringworld Long-Range Transponder & Relay Signal Receiver (issue #736).
// Uses @arcward/core (deltaPosS/normalisePos) + @arcward/detmath only (0 banned Math.*/Date/**),
// wraps ring seams & extreme ts0 cleanly, and evaluates globalThis.localStorage inside try/catch.

import {
  deltaPosS,
  floorMod,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, datan2, dhypot, dlog } from '@arcward/detmath';

const PI = Math.PI;
const DEG_PER_RAD = 180 / PI;
const LOG10_INV = 1 / dlog(10);

export const MIN_RADIO_FREQ_MHZ = 118.0;
export const MAX_RADIO_FREQ_MHZ = 136.0;
export const RADIO_STEP_MHZ = 0.5;
export const RADIO_STORAGE_PREFIX = 'arcward:outpost-radio:v1:';
export const MAX_LOGGED_SIGNALS = 64;
const SECTOR_STRIDE_M = 4096;
const SECTOR_RADIUS_SCAN = 3;
const DEFAULT_CRUISE_SPEED_MPS = 90;

export type TransponderKind =
  | 'builder-relay'
  | 'weather-buoy'
  | 'canyon-beacon'
  | 'arch-transponder';

export interface OutpostTransponder {
  readonly id: string;
  readonly kind: TransponderKind;
  readonly kindLabel: string;
  readonly callsign: string;
  readonly freqMhz: number;
  readonly pos: RingPos;
  readonly distanceM: number;
  readonly bearingDeg: number;
  readonly etaS: number;
  /** Received signal strength in dBm (e.g. -118..-32) after inverse-square + band tuning. */
  readonly signalDbm: number;
  /** Discrete 0..5 signal-bar rating. */
  readonly signalBars: 0 | 1 | 2 | 3 | 4 | 5;
  /** Decoded telemetry status packet string. */
  readonly statusPacket: string;
  /** True when the player's logged-signal store contains this station ID. */
  readonly logged: boolean;
}

export interface RadioScanSnapshot {
  readonly ringKey: string;
  readonly tunedFreqMhz: number;
  readonly wrappedPos: RingPos;
  readonly stations: readonly OutpostTransponder[];
  readonly activeStation: OutpostTransponder | null;
  /** 8-bin RF spectrum meter levels in [0, 1] spanning 118–136 MHz. */
  readonly spectrumBins: readonly number[];
  readonly loggedCount: number;
}

const CALLSIGN_PREFIX: Readonly<Record<TransponderKind, string>> = {
  'builder-relay': 'BLDR-RLY',
  'weather-buoy': 'RIM-WXBY',
  'canyon-beacon': 'CYN-BCN',
  'arch-transponder': 'ARC-XPDR',
};

const KIND_LABELS: Readonly<Record<TransponderKind, string>> = {
  'builder-relay': 'Builder Relay',
  'weather-buoy': 'Rimwall Weather Buoy',
  'canyon-beacon': 'Canyon Trail Beacon',
  'arch-transponder': 'Arch Survey Transponder',
};

const KINDS: readonly TransponderKind[] = [
  'builder-relay',
  'weather-buoy',
  'canyon-beacon',
  'arch-transponder',
];

function normZero(x: number): number {
  return x === 0 ? 0 : x;
}

function mix32(a: number, b: number): number {
  let h = (a ^ Math.imul(b | 0, 0x9e37_79b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85eb_ca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function hash01(seed: number, salt: number): number {
  return mix32(seed, salt) / 4_294_967_296;
}

/** Clamps and snaps frequency in MHz onto clean 0.1 MHz steps inside [118.0, 136.0]. */
export function normalizeRadioFreqMhz(freqMhz: number): number {
  const safe = Number.isFinite(freqMhz) ? freqMhz : 121.5;
  const clamped = clamp(safe, MIN_RADIO_FREQ_MHZ, MAX_RADIO_FREQ_MHZ);
  const rounded = Math.round(clamped * 10) / 10;
  return normZero(rounded);
}

/**
 * Safely normalises an arbitrary `RingPos` (including `ts0 = 1e307`, negative coords, or `NaN` fields)
 * onto `[0, circumferenceM)` without floating-point `Infinity` overflow.
 */
export function safeNormaliseRadioPos(
  pos: RingPos | null | undefined,
  circumferenceM: number,
): RingPos {
  const circ = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1e6;
  const tilesAround = Math.max(1, circ / TILE_BASE_M);
  const rawTs0 = pos && Number.isFinite(pos.ts0) ? floorMod(pos.ts0, tilesAround) : 0;
  const rawS = pos && Number.isFinite(pos.s) ? pos.s : 0;
  const rawU = pos && Number.isFinite(pos.u) ? pos.u : 0;
  const rawH = pos && Number.isFinite(pos.h) ? pos.h : 0;
  const norm = normalisePos({ ts0: rawTs0, s: rawS, u: rawU, h: rawH }, circ);
  return {
    ts0: normZero(norm.ts0),
    s: normZero(norm.s),
    u: normZero(clamp(rawU, -1e8, 1e8)),
    h: normZero(clamp(rawH, -1e5, 1e8)),
  };
}

function wrapToTilePos(absSM: number, circumferenceM: number, u: number, h: number): RingPos {
  const wrapped = floorMod(absSM, circumferenceM);
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const s = normZero(wrapped - ts0 * TILE_BASE_M);
  return normalisePos({ ts0, s, u: normZero(u), h: normZero(h) }, circumferenceM);
}

function log10Safe(x: number): number {
  return dlog(Math.max(1, x)) * LOG10_INV;
}

/** Loads persisted logged transponder IDs cleanly with `globalThis.localStorage` accessed inside `try/catch`. */
export function loadLoggedSignals(
  ringKey: string,
  storage?: Pick<Storage, 'getItem'> | null,
): string[] {
  if (!ringKey) return [];
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.getItem !== 'function') return [];
    const raw = store.getItem(`${RADIO_STORAGE_PREFIX}${ringKey}`);
    if (!raw || raw.length > 16_384) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const clean: string[] = [];
    for (let i = 0; i < parsed.length && clean.length < MAX_LOGGED_SIGNALS; i++) {
      const item = parsed[i];
      if (
        typeof item === 'string' &&
        item.length > 0 &&
        item.length <= 64 &&
        !clean.includes(item)
      ) {
        clean.push(item);
      }
    }
    return clean;
  } catch {
    return [];
  }
}

/** Persists a logged transponder ID cleanly with `globalThis.localStorage` accessed inside `try/catch`. */
export function saveLoggedSignal(
  ringKey: string,
  stationId: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): string[] {
  if (!ringKey || !stationId) return loadLoggedSignals(ringKey, storage);
  const current = loadLoggedSignals(ringKey, storage);
  if (current.includes(stationId)) return current;
  const next = [stationId, ...current].slice(0, MAX_LOGGED_SIGNALS);
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (store && typeof store.setItem === 'function') {
      store.setItem(`${RADIO_STORAGE_PREFIX}${ringKey}`, JSON.stringify(next));
    }
  } catch {
    // Isolate quota / sandbox SecurityError cleanly.
  }
  return next;
}

/** Scans nearby Ringworld transponders around `(pos, timeS)` tuned to `tunedFreqMhz`. */
export function scanOutpostRadio(
  spec: RingSpec | undefined | null,
  ringKey: string,
  pos: RingPos | undefined | null,
  tunedFreqMhz: number,
  timeS: number,
  loggedIds: ReadonlySet<string> = new Set(),
): RadioScanSnapshot {
  const safeFreq = normalizeRadioFreqMhz(tunedFreqMhz);
  const safeTS = Number.isFinite(timeS) ? timeS : 0;
  const circ =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : 1e6;
  const halfW =
    spec && Number.isFinite(spec.widthM) && spec.widthM > 0
      ? Math.min(spec.widthM * 0.46, 5e5)
      : 50_000;
  const seedLo =
    spec && typeof spec.seed === 'bigint' ? Number(BigInt.asUintN(32, spec.seed)) : 1337;

  const wrappedPos = safeNormaliseRadioPos(pos, circ);
  const obsAbsS = wrappedPos.ts0 * TILE_BASE_M + wrappedPos.s;
  const totalSectors = Math.max(4, Math.floor(circ / SECTOR_STRIDE_M));
  const centerSector = Math.floor(obsAbsS / SECTOR_STRIDE_M);

  const stations: OutpostTransponder[] = [];
  const seenIds = new Set<string>();

  for (let offset = -SECTOR_RADIUS_SCAN; offset <= SECTOR_RADIUS_SCAN; offset++) {
    const secIdx = floorMod(centerSector + offset, totalSectors);
    const id = `xpdr-${secIdx}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const h0 = mix32(seedLo, secIdx);
    const kind = KINDS[h0 % KINDS.length] ?? 'builder-relay';
    const baseAbsS = secIdx * SECTOR_STRIDE_M + hash01(h0, 1) * (SECTOR_STRIDE_M * 0.8);

    // Place weather buoys near rim edges, arch transponders near centreline, beacons across floor.
    let uOffset = (hash01(h0, 2) * 2 - 1) * halfW;
    if (kind === 'weather-buoy') {
      uOffset = (hash01(h0, 3) >= 0.5 ? 1 : -1) * halfW * (0.82 + 0.15 * hash01(h0, 4));
    } else if (kind === 'arch-transponder') {
      uOffset *= 0.25;
    }

    const hOffset = kind === 'weather-buoy' ? 180 + hash01(h0, 5) * 420 : 12 + hash01(h0, 5) * 90;
    const stationPos = wrapToTilePos(baseAbsS, circ, uOffset, hOffset);

    const ds = deltaPosS(wrappedPos, stationPos, circ);
    const du = stationPos.u - wrappedPos.u;
    const dh = stationPos.h - wrappedPos.h;
    const distM = dhypot(dhypot(ds, du), dh);
    const bearingDeg = normZero(floorMod(datan2(ds, du) * DEG_PER_RAD, 360));
    const etaS = distM / DEFAULT_CRUISE_SPEED_MPS;

    // Assign deterministic channel frequency on 0.5 MHz grid in [118.0, 136.0].
    const slotCount = Math.round((MAX_RADIO_FREQ_MHZ - MIN_RADIO_FREQ_MHZ) / RADIO_STEP_MHZ);
    const freqSlot = mix32(h0, 9) % (slotCount + 1);
    const freqMhz = normalizeRadioFreqMhz(MIN_RADIO_FREQ_MHZ + freqSlot * RADIO_STEP_MHZ);

    // Inverse-square free-space attenuation + band-pass tuning selectivity penalty.
    const rawDetune = freqMhz - safeFreq;
    const absDetune = rawDetune < 0 ? -rawDetune : rawDetune;
    const tuningPenaltyDb = absDetune <= 0.25 ? 0 : Math.min(48, absDetune * 12);
    const pathLossDb = 20 * log10Safe(Math.max(50, distM));
    const signalDbm = clamp(-18 - pathLossDb - tuningPenaltyDb, -124, -24);

    let signalBars: 0 | 1 | 2 | 3 | 4 | 5 = 0;
    if (signalDbm >= -62) signalBars = 5;
    else if (signalDbm >= -76) signalBars = 4;
    else if (signalDbm >= -88) signalBars = 3;
    else if (signalDbm >= -100) signalBars = 2;
    else if (signalDbm >= -112) signalBars = 1;

    const callCode = (mix32(h0, 14) % 900) + 100;
    const callsign = `${CALLSIGN_PREFIX[kind]}-${callCode}`;
    const pulseSeq = Math.floor(safeTS / 12) + secIdx;
    const statusPacket =
      tuningPenaltyDb === 0
        ? `${callsign} OK · SEQ ${(pulseSeq % 90) + 10} · CH ${freqMhz.toFixed(1)}`
        : `${callsign} DETUNED (${freqMhz.toFixed(1)} MHz)`;

    stations.push({
      id,
      kind,
      kindLabel: KIND_LABELS[kind],
      callsign,
      freqMhz,
      pos: stationPos,
      distanceM: distM,
      bearingDeg,
      etaS,
      signalDbm,
      signalBars,
      statusPacket,
      logged: loggedIds.has(id),
    });
  }

  stations.sort((a, b) => b.signalDbm - a.signalDbm || a.distanceM - b.distanceM);

  // Build 8 RF spectrum bars across [118.0, 136.0] MHz.
  const bins = new Array<number>(8).fill(0.08);
  const spanMhz = MAX_RADIO_FREQ_MHZ - MIN_RADIO_FREQ_MHZ;
  for (const st of stations) {
    const bin = clamp(Math.floor(((st.freqMhz - MIN_RADIO_FREQ_MHZ) / spanMhz) * 7.99), 0, 7);
    const baseLevel = clamp((124 - Math.min(124, Math.max(24, -st.signalDbm))) / 80, 0.12, 1);
    if (baseLevel > (bins[bin] ?? 0)) bins[bin] = baseLevel;
  }

  return {
    ringKey,
    tunedFreqMhz: safeFreq,
    wrappedPos,
    stations,
    activeStation: stations[0] ?? null,
    spectrumBins: bins,
    loggedCount: loggedIds.size,
  };
}
