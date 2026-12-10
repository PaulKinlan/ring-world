// Pure, zero-DOM M3/M4/M5 tactical pin parsers, 15 s fauna-call TTL pruner & SVG projection
// helpers for `?flags=ring-minimap` v4.
import { absS, floorMod, type RingPos, type RingSpec } from '@arcward/core';

export const MINIMAP_SHELTER_EVENT = 'arcward:building-enclosure';
export const MINIMAP_BEACON_EVENT = 'arcward:gear-beacon-deployed';
export const MINIMAP_FAUNA_CALL_EVENT = 'arcward:fauna-call';
export const MINIMAP_TRANSIT_RELAY_EVENT = 'arcward:transit-relay-repaired';

export const MINIMAP_TACTICAL_EVENTS = [
  MINIMAP_SHELTER_EVENT,
  MINIMAP_BEACON_EVENT,
  MINIMAP_FAUNA_CALL_EVENT,
  MINIMAP_TRANSIT_RELAY_EVENT,
] as const;

/** Fauna call pings expire cleanly after 15 seconds. */
export const MINIMAP_FAUNA_CALL_TTL_MS = 15_000;
export const MAX_MINIMAP_TACTICAL_PINS = 12;

const TWO_PI = Math.PI * 2;
const CENTER = 80;
const RING_RADIUS = 56;

export type MinimapTacticalPinKind = 'shelter' | 'beacon' | 'fauna' | 'transit';

export interface MinimapTacticalPin {
  readonly id: string;
  readonly kind: MinimapTacticalPinKind;
  readonly label: string;
  readonly pos: RingPos;
  readonly svgX: number;
  readonly svgY: number;
  readonly receivedAtMs: number;
  readonly expiresAtMs: number | null;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function readFinite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function readString(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readRingPos(raw: unknown): RingPos | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const s = readFinite(rec.s);
  const u = readFinite(rec.u);
  if (s === null || u === null) return null;
  return {
    ts0: readFinite(rec.ts0) ?? 0,
    s,
    u,
    h: readFinite(rec.h) ?? 0,
  };
}

function formatSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** Projects any `RingPos` onto the minimap SVG `0..160` plane (matching `computeMinimapSnapshot`). */
export function projectTacticalPinToSvg(
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends'>,
  pos: Readonly<RingPos>,
): { readonly svgX: number; readonly svgY: number } {
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const radiusM = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : circ / TWO_PI;
  const safePos: RingPos = {
    ts0: Number.isFinite(pos.ts0) ? pos.ts0 : 0,
    s: Number.isFinite(pos.s) ? pos.s : 0,
    u: Number.isFinite(pos.u) ? pos.u : 0,
    h: Number.isFinite(pos.h) ? pos.h : 0,
  };
  const rawAbs = absS(safePos);
  const sAbs = Number.isFinite(rawAbs) ? rawAbs : 0;
  const rawMod = floorMod(sAbs, circ);
  const azFrac = Number.isFinite(rawMod) && rawMod >= 0 && rawMod < circ ? rawMod / circ : 0;
  const radialFrac = spec.ends === 'caps' ? Math.max(0, Math.min(1, 1 - safePos.h / radiusM)) : 1;
  const r = RING_RADIUS * radialFrac;
  const theta = azFrac * TWO_PI - Math.PI / 2;
  return {
    svgX: Math.round((CENTER + r * Math.cos(theta)) * 100) / 100,
    svgY: Math.round((CENTER + r * Math.sin(theta)) * 100) / 100,
  };
}

/** Parses an incoming M3/M4/M5 DOM event into a projected tactical minimap pin (or `null` if invalid). */
export function parseMinimapTacticalEvent(
  eventType: string,
  rawDetail: unknown,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends'>,
  fallbackPos: Readonly<RingPos>,
  nowMs: number,
): MinimapTacticalPin | null {
  const rec = asRecord(rawDetail);
  if (!rec) return null;
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const pos = readRingPos(rec.worldPos) ?? readRingPos(rec.pos) ?? { ...fallbackPos };
  const projected = projectTacticalPinToSvg(spec, pos);

  if (eventType === MINIMAP_SHELTER_EVENT) {
    const rawFactor =
      readFinite(rec.enclosureFactor) ??
      readFinite(rec.enclosure) ??
      (typeof rec.enclosed === 'boolean' ? (rec.enclosed ? 1 : 0) : null);
    const warm = (readFinite(rec.hearthWarmth) ?? 0) >= 0.25 || rec.hearthActive === true;
    if (rawFactor === null && !warm && typeof rec.enclosed !== 'boolean') return null;
    const rawId = readString(rec.shelterId) ?? readString(rec.id) ?? 'active-shelter';
    const baseLabel = readString(rec.shelterLabel) ?? readString(rec.label) ?? 'Shelter';
    const pct = Math.round(Math.max(0, Math.min(1, rawFactor ?? 0)) * 100);
    return {
      id: `shelter:${rawId}`,
      kind: 'shelter',
      label: warm ? `${baseLabel} (${pct}% · Hearth)` : `${baseLabel} (${pct}%)`,
      pos,
      svgX: projected.svgX,
      svgY: projected.svgY,
      receivedAtMs: safeNow,
      expiresAtMs: null,
    };
  }

  if (eventType === MINIMAP_BEACON_EVENT) {
    const rawId = readString(rec.beaconId) ?? readString(rec.id) ?? 'beacon-1';
    const label = readString(rec.label) ?? readString(rec.name) ?? 'Shelter Beacon';
    return {
      id: `beacon:${rawId}`,
      kind: 'beacon',
      label,
      pos,
      svgX: projected.svgX,
      svgY: projected.svgY,
      receivedAtMs: safeNow,
      expiresAtMs: null,
    };
  }

  if (eventType === MINIMAP_FAUNA_CALL_EVENT) {
    const rawSpecies =
      readString(rec.speciesName) ??
      readString(rec.species) ??
      readString(rec.speciesId) ??
      readString(rec.label);
    const callKind = readString(rec.callKind) ?? readString(rec.vocalisation);
    if (!rawSpecies && !callKind) return null;
    const speciesLabel = rawSpecies ? formatSlug(rawSpecies) : 'Wildlife';
    const rawId = readString(rec.speciesId) ?? readString(rec.id) ?? speciesLabel.toLowerCase();
    return {
      id: `fauna:${rawId}`,
      kind: 'fauna',
      label: callKind ? `${speciesLabel} (${callKind})` : speciesLabel,
      pos,
      svgX: projected.svgX,
      svgY: projected.svgY,
      receivedAtMs: safeNow,
      expiresAtMs: safeNow + MINIMAP_FAUNA_CALL_TTL_MS,
    };
  }

  if (eventType === MINIMAP_TRANSIT_RELAY_EVENT) {
    const rawStation =
      readString(rec.stationName) ??
      readString(rec.stationId) ??
      readString(rec.relayId) ??
      readString(rec.label);
    const stage = readString(rec.stage) ?? 'online';
    if (!rawStation && !readString(rec.stage)) return null;
    const stationLabel = rawStation ? formatSlug(rawStation) : 'Transit Relay';
    const rawId =
      readString(rec.stationId) ?? readString(rec.relayId) ?? stationLabel.toLowerCase();
    return {
      id: `transit:${rawId}`,
      kind: 'transit',
      label: `${stationLabel} (${stage})`,
      pos,
      svgX: projected.svgX,
      svgY: projected.svgY,
      receivedAtMs: safeNow,
      expiresAtMs: null,
    };
  }

  return null;
}

/** Removes any tactical pins whose TTL has elapsed (`expiresAtMs !== null && nowMs >= expiresAtMs`). */
export function pruneExpiredMinimapPins(
  pins: readonly MinimapTacticalPin[],
  nowMs: number,
): MinimapTacticalPin[] {
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  return pins.filter((p) => p.expiresAtMs === null || safeNow < p.expiresAtMs);
}

/** Upserts a tactical pin by `id`, prunes expired entries, and caps total count cleanly. */
export function upsertMinimapTacticalPin(
  pins: readonly MinimapTacticalPin[],
  nextPin: MinimapTacticalPin,
  nowMs: number,
): MinimapTacticalPin[] {
  const live = pruneExpiredMinimapPins(pins, nowMs).filter((p) => p.id !== nextPin.id);
  live.push(nextPin);
  if (live.length > MAX_MINIMAP_TACTICAL_PINS) {
    live.splice(0, live.length - MAX_MINIMAP_TACTICAL_PINS);
  }
  return live;
}

/** Formats a concise status caption summarizing active M3/M4/M5 tactical pins inside the card. */
export function formatMinimapPinsSummary(pins: readonly MinimapTacticalPin[]): string {
  if (pins.length === 0) return '';
  let shelter = 0;
  let beacon = 0;
  let fauna = 0;
  let transit = 0;
  for (const p of pins) {
    if (p.kind === 'shelter') shelter += 1;
    else if (p.kind === 'beacon') beacon += 1;
    else if (p.kind === 'fauna') fauna += 1;
    else if (p.kind === 'transit') transit += 1;
  }
  const parts: string[] = [];
  if (shelter > 0) parts.push(`Shelter ${shelter}`);
  if (beacon > 0) parts.push(`Beacon ${beacon}`);
  if (fauna > 0) parts.push(`Fauna ${fauna}`);
  if (transit > 0) parts.push(`Relay ${transit}`);
  return `Pins: ${parts.join(' · ')}`;
}
