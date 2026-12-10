// Passive M3/M4/M5 cross-feature world-signal parsers & perception formatters
// for `?flags=agent-explorer` v5 (pure, zero-DOM, deterministic).
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

export const AGENT_BUILDING_ENCLOSURE_EVENT = 'arcward:building-enclosure';
export const AGENT_FAUNA_CALL_EVENT = 'arcward:fauna-call';
export const AGENT_TRANSIT_RELAY_EVENT = 'arcward:transit-relay-repaired';

export const AGENT_WORLD_SIGNAL_EVENTS = [
  AGENT_BUILDING_ENCLOSURE_EVENT,
  AGENT_FAUNA_CALL_EVENT,
  AGENT_TRANSIT_RELAY_EVENT,
] as const;

export type AgentWorldSignalKind = 'shelter' | 'fauna' | 'transit';

export interface AgentWorldSignalRecord {
  readonly kind: AgentWorldSignalKind;
  readonly label: string;
  readonly detail: string;
  readonly bearingDeg: number | null;
  readonly distanceM: number | null;
}

export interface AgentWorldSignalsState {
  readonly shelter: AgentWorldSignalRecord | null;
  readonly fauna: AgentWorldSignalRecord | null;
  readonly transit: AgentWorldSignalRecord | null;
  readonly lastEventKind: AgentWorldSignalKind | null;
  readonly receivedCount: number;
}

export function createEmptyWorldSignalsState(): AgentWorldSignalsState {
  return {
    shelter: null,
    fauna: null,
    transit: null,
    lastEventKind: null,
    receivedCount: 0,
  };
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function readFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readTrimmedString(value: unknown, maxLen = 96): string | null {
  if (typeof value !== 'string') return null;
  const clean = value
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip C0/DEL/C1 controls from world signal labels.
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > 0 ? clean.slice(0, maxLen) : null;
}

function readRingPos(raw: unknown): RingPos | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const s = readFinite(own(rec, 's'));
  const u = readFinite(own(rec, 'u'));
  if (s === null || u === null) return null;
  const ts0 = readFinite(own(rec, 'ts0')) ?? 0;
  const h = readFinite(own(rec, 'h')) ?? 0;
  return { ts0, s, u, h };
}

function safeSignalDeltaS(from: RingPos, to: RingPos, circumferenceM: number): number {
  const direct = deltaPosS(from, to, circumferenceM);
  if (Number.isFinite(direct)) return direct === 0 ? 0 : direct;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrapAbs = (p: RingPos): number => {
    const safeTs0 = Number.isFinite(p.ts0) ? p.ts0 : 0;
    const safeS = Number.isFinite(p.s) ? p.s : 0;
    const wrappedTs0 =
      Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(safeTs0, tilesPerRing) : 0;
    const total = wrappedTs0 * TILE_BASE_M + floorMod(safeS, circumferenceM);
    return Number.isFinite(total) ? floorMod(total, circumferenceM) : 0;
  };
  let diff = wrapAbs(to) - wrapAbs(from);
  const half = circumferenceM * 0.5;
  if (diff > half) diff -= circumferenceM;
  if (diff < -half) diff += circumferenceM;
  return Number.isFinite(diff) ? (diff === 0 ? 0 : diff) : 0;
}

function resolveBearingAndDistance(
  rec: Record<string, unknown>,
  anchorPos?: RingPos | null,
  spec?: Pick<RingSpec, 'circumferenceM'> | null,
): { readonly bearingDeg: number | null; readonly distanceM: number | null } {
  const rawBearing = readFinite(own(rec, 'bearingDeg'));
  const rawDistance = readFinite(own(rec, 'distanceM'));
  if (rawBearing !== null || rawDistance !== null) {
    const normBrg =
      rawBearing !== null ? Math.round((((rawBearing % 360) + 360) % 360) * 10) / 10 : null;
    return {
      bearingDeg: normBrg === 0 ? 0 : normBrg,
      distanceM: rawDistance !== null ? Math.max(0, Math.round(rawDistance)) : null,
    };
  }
  const targetPos = readRingPos(own(rec, 'worldPos')) ?? readRingPos(own(rec, 'pos'));
  const safeAnchor =
    anchorPos && typeof anchorPos === 'object' && !Array.isArray(anchorPos) ? anchorPos : null;
  const circ = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec.circumferenceM : 0;
  if (targetPos && safeAnchor && Number.isFinite(circ) && circ > 0) {
    const ds = safeSignalDeltaS(safeAnchor, targetPos, circ);
    const du =
      (Number.isFinite(targetPos.u) ? targetPos.u : 0) -
      (Number.isFinite(safeAnchor.u) ? safeAnchor.u : 0);
    const dist = Math.hypot(ds, du);
    const brg = (((Math.atan2(du, ds) * (180 / Math.PI)) % 360) + 360) % 360;
    const roundedBrg = Number.isFinite(brg) ? Math.round(brg * 10) / 10 : 0;
    return {
      bearingDeg: roundedBrg === 0 ? 0 : roundedBrg,
      distanceM: Number.isFinite(dist) ? Math.round(dist) : 0,
    };
  }
  return { bearingDeg: null, distanceM: null };
}

function formatReadableSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** Parses `arcward:building-enclosure` detail safely into a normalized shelter signal. */
export function parseAgentBuildingEnclosureDetail(
  rawDetail: unknown,
  anchorPos?: RingPos | null,
  spec?: Pick<RingSpec, 'circumferenceM'> | null,
): AgentWorldSignalRecord | null {
  const rec = asRecord(rawDetail);
  if (!rec) return null;
  const rawEnclosed = own(rec, 'enclosed');
  const rawHearthActive = own(rec, 'hearthActive');
  const rawFactor =
    readFinite(own(rec, 'enclosureFactor')) ??
    readFinite(own(rec, 'enclosure')) ??
    (typeof rawEnclosed === 'boolean' ? (rawEnclosed ? 1 : 0) : null);
  const rawWarmth =
    readFinite(own(rec, 'hearthWarmth')) ??
    readFinite(own(rec, 'warmth')) ??
    (typeof rawHearthActive === 'boolean' ? (rawHearthActive ? 1 : 0) : null);
  if (rawFactor === null && rawWarmth === null && typeof rawEnclosed !== 'boolean') {
    return null;
  }
  const factor = Math.max(0, Math.min(1, rawFactor ?? 0));
  const pct = Math.round(factor * 100);
  const warm = (rawWarmth ?? 0) >= 0.25 || rawHearthActive === true;
  const label =
    readTrimmedString(own(rec, 'shelterLabel')) ??
    readTrimmedString(own(rec, 'label')) ??
    'Shelter';
  const stateWord =
    factor >= 0.75
      ? warm
        ? `${pct}% enclosed · warm hearth`
        : `${pct}% enclosed`
      : factor >= 0.25
        ? `${pct}% partial cover`
        : 'open exposure';
  const spatial = resolveBearingAndDistance(rec, anchorPos, spec);
  return {
    kind: 'shelter',
    label,
    detail: stateWord,
    bearingDeg: spatial.bearingDeg,
    distanceM: spatial.distanceM,
  };
}

/** Parses `arcward:fauna-call` detail safely into a normalized M3 wildlife signal. */
export function parseAgentFaunaCallDetail(
  rawDetail: unknown,
  anchorPos?: RingPos | null,
  spec?: Pick<RingSpec, 'circumferenceM'> | null,
): AgentWorldSignalRecord | null {
  const rec = asRecord(rawDetail);
  if (!rec) return null;
  const rawSpecies =
    readTrimmedString(own(rec, 'speciesName')) ??
    readTrimmedString(own(rec, 'species')) ??
    readTrimmedString(own(rec, 'speciesId')) ??
    readTrimmedString(own(rec, 'label'));
  const callKind =
    readTrimmedString(own(rec, 'callKind')) ?? readTrimmedString(own(rec, 'vocalisation'));
  if (!rawSpecies && !callKind) return null;
  const speciesLabel = rawSpecies ? formatReadableSlug(rawSpecies) : 'Wildlife';
  const detail = callKind ? `${speciesLabel} (${callKind})` : speciesLabel;
  const spatial = resolveBearingAndDistance(rec, anchorPos, spec);
  return {
    kind: 'fauna',
    label: speciesLabel,
    detail,
    bearingDeg: spatial.bearingDeg,
    distanceM: spatial.distanceM,
  };
}

/** Parses `arcward:transit-relay-repaired` detail safely into a normalized M4/M5 relay signal. */
export function parseAgentTransitRelayDetail(
  rawDetail: unknown,
  anchorPos?: RingPos | null,
  spec?: Pick<RingSpec, 'circumferenceM'> | null,
): AgentWorldSignalRecord | null {
  const rec = asRecord(rawDetail);
  if (!rec) return null;
  const rawStation =
    readTrimmedString(own(rec, 'stationName')) ??
    readTrimmedString(own(rec, 'stationId')) ??
    readTrimmedString(own(rec, 'relayId')) ??
    readTrimmedString(own(rec, 'label'));
  const rawStage = readTrimmedString(own(rec, 'stage'));
  const stage = rawStage ?? 'online';
  if (!rawStation && !rawStage) return null;
  const stationLabel = rawStation ? formatReadableSlug(rawStation) : 'Transit Relay';
  const spatial = resolveBearingAndDistance(rec, anchorPos, spec);
  return {
    kind: 'transit',
    label: stationLabel,
    detail: `${stationLabel} (${stage})`,
    bearingDeg: spatial.bearingDeg,
    distanceM: spatial.distanceM,
  };
}

/** Dispatches a DOM event type to the matching M3/M4/M5 signal parser. */
export function parseAgentWorldSignalEvent(
  eventType: string,
  rawDetail: unknown,
  anchorPos?: RingPos | null,
  spec?: Pick<RingSpec, 'circumferenceM'> | null,
): AgentWorldSignalRecord | null {
  if (eventType === AGENT_BUILDING_ENCLOSURE_EVENT) {
    return parseAgentBuildingEnclosureDetail(rawDetail, anchorPos, spec);
  }
  if (eventType === AGENT_FAUNA_CALL_EVENT) {
    return parseAgentFaunaCallDetail(rawDetail, anchorPos, spec);
  }
  if (eventType === AGENT_TRANSIT_RELAY_EVENT) {
    return parseAgentTransitRelayDetail(rawDetail, anchorPos, spec);
  }
  return null;
}

/** Produces a concise deterministic reasoning tick when a live world signal arrives. */
export function formatWorldSignalReasoning(
  signal: AgentWorldSignalRecord,
  generatorLabel: string,
): string {
  const spatialParts: string[] = [];
  if (signal.distanceM !== null) spatialParts.push(`${signal.distanceM} m`);
  if (signal.bearingDeg !== null) spatialParts.push(`Brg ${Math.round(signal.bearingDeg)}°`);
  const suffix = spatialParts.length > 0 ? ` (${spatialParts.join(' · ')})` : '';
  if (signal.kind === 'shelter') {
    return `Shelter telemetry (${generatorLabel}): ${signal.label} ${signal.detail}${suffix}`;
  }
  if (signal.kind === 'fauna') {
    return `Fauna acoustic contact (${generatorLabel}): ${signal.detail}${suffix}`;
  }
  return `Transit relay signal (${generatorLabel}): ${signal.detail}${suffix}`;
}

/** Formats the active cross-feature signal snapshot for the compact Perception Card readout. */
export function formatWorldSignalsSummary(
  state: AgentWorldSignalsState | null | undefined,
): string {
  if (!state || state.receivedCount === 0) {
    return 'Quiet — listening for M3/M4/M5 world signals';
  }
  const parts: string[] = [];
  if (state.shelter) parts.push(`Shelter: ${state.shelter.detail}`);
  if (state.fauna) parts.push(`Fauna: ${state.fauna.detail}`);
  if (state.transit) parts.push(`Transit: ${state.transit.detail}`);
  return parts.length > 0 ? parts.join(' · ') : 'Quiet — listening for M3/M4/M5 world signals';
}
