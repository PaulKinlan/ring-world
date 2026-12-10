// Passive M3/M4/M5 cross-feature world-signal parsers & perception formatters
// for `?flags=agent-explorer` v5 (pure, zero-DOM, deterministic).
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';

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

function readFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  return clean.length > 0 ? clean : null;
}

function readRingPos(raw: unknown): RingPos | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const s = readFinite(rec.s);
  const u = readFinite(rec.u);
  if (s === null || u === null) return null;
  const ts0 = readFinite(rec.ts0) ?? 0;
  const h = readFinite(rec.h) ?? 0;
  return { ts0, s, u, h };
}

function resolveBearingAndDistance(
  rec: Record<string, unknown>,
  anchorPos?: RingPos | null,
  spec?: Pick<RingSpec, 'circumferenceM'> | null,
): { readonly bearingDeg: number | null; readonly distanceM: number | null } {
  const rawBearing = readFinite(rec.bearingDeg);
  const rawDistance = readFinite(rec.distanceM);
  if (rawBearing !== null || rawDistance !== null) {
    return {
      bearingDeg:
        rawBearing !== null ? Math.round((((rawBearing % 360) + 360) % 360) * 10) / 10 : null,
      distanceM: rawDistance !== null ? Math.max(0, Math.round(rawDistance)) : null,
    };
  }
  const targetPos = readRingPos(rec.worldPos) ?? readRingPos(rec.pos);
  if (targetPos && anchorPos && spec && spec.circumferenceM > 0) {
    const ds = deltaPosS(anchorPos, targetPos, spec.circumferenceM);
    const du = targetPos.u - anchorPos.u;
    const dist = Math.hypot(ds, du);
    const brg = (((Math.atan2(du, ds) * (180 / Math.PI)) % 360) + 360) % 360;
    return {
      bearingDeg: Math.round(brg * 10) / 10,
      distanceM: Math.round(dist),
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
  const rawFactor =
    readFinite(rec.enclosureFactor) ??
    readFinite(rec.enclosure) ??
    (typeof rec.enclosed === 'boolean' ? (rec.enclosed ? 1 : 0) : null);
  const rawWarmth =
    readFinite(rec.hearthWarmth) ??
    readFinite(rec.warmth) ??
    (typeof rec.hearthActive === 'boolean' ? (rec.hearthActive ? 1 : 0) : null);
  if (rawFactor === null && rawWarmth === null && typeof rec.enclosed !== 'boolean') {
    return null;
  }
  const factor = Math.max(0, Math.min(1, rawFactor ?? 0));
  const pct = Math.round(factor * 100);
  const warm = (rawWarmth ?? 0) >= 0.25 || rec.hearthActive === true;
  const label = readTrimmedString(rec.shelterLabel) ?? readTrimmedString(rec.label) ?? 'Shelter';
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
    readTrimmedString(rec.speciesName) ??
    readTrimmedString(rec.species) ??
    readTrimmedString(rec.speciesId) ??
    readTrimmedString(rec.label);
  const callKind = readTrimmedString(rec.callKind) ?? readTrimmedString(rec.vocalisation);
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
    readTrimmedString(rec.stationName) ??
    readTrimmedString(rec.stationId) ??
    readTrimmedString(rec.relayId) ??
    readTrimmedString(rec.label);
  const stage = readTrimmedString(rec.stage) ?? 'online';
  if (!rawStation && !readTrimmedString(rec.stage)) return null;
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
