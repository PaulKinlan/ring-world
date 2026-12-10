// Pure, zero-DOM M3/M4/M5 tactical pin parsers, 15 s fauna-call TTL pruner & SVG projection
// helpers for `?flags=ring-minimap` v4.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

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

function own(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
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
  const s = readFinite(own(rec, 's'));
  const u = readFinite(own(rec, 'u'));
  if (s === null || u === null) return null;
  return {
    ts0: readFinite(own(rec, 'ts0')) ?? 0,
    s,
    u,
    h: readFinite(own(rec, 'h')) ?? 0,
  };
}

function mulModFinite(a: number, b: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  let x = a % m;
  const y = b % m;
  const direct = x * y;
  if (Number.isFinite(direct)) {
    const r = direct % m;
    return r === 0 ? 0 : r;
  }
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/** Overflow-safe wrap of `pos` into `[0, circ)` without losing precision at extreme `ts0 = 1e305`. */
export function wrapMinimapPinAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circ: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circ) ||
    circ <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circ);
    return w === 0 ? 0 : w;
  }
  const tileMod = floorMod(TILE_BASE_M, circ);
  const tsPart = mulModFinite(ts0 % circ, tileMod, circ);
  const sPart = s % circ;
  const w = floorMod(tsPart + sPart, circ);
  return !Number.isFinite(w) || w === 0 ? 0 : w;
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
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): { readonly svgX: number; readonly svgY: number } {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : undefined;
  const safeInputPos = pos && typeof pos === 'object' && !Array.isArray(pos) ? pos : undefined;
  const circ =
    safeSpec && Number.isFinite(safeSpec.circumferenceM) && safeSpec.circumferenceM > 0
      ? safeSpec.circumferenceM
      : 1;
  const radiusM =
    safeSpec && Number.isFinite(safeSpec.radiusM) && safeSpec.radiusM > 0
      ? safeSpec.radiusM
      : circ / TWO_PI;
  const safePos: RingPos = {
    ts0: safeInputPos && Number.isFinite(safeInputPos.ts0) ? safeInputPos.ts0 : 0,
    s: safeInputPos && Number.isFinite(safeInputPos.s) ? safeInputPos.s : 0,
    u: safeInputPos && Number.isFinite(safeInputPos.u) ? safeInputPos.u : 0,
    h: safeInputPos && Number.isFinite(safeInputPos.h) ? safeInputPos.h : 0,
  };
  const rawMod = wrapMinimapPinAbsS(safePos, circ);
  const azFrac = Number.isFinite(rawMod) && rawMod >= 0 && rawMod < circ ? rawMod / circ : 0;
  const radialFrac =
    safeSpec?.ends === 'caps' ? Math.max(0, Math.min(1, 1 - safePos.h / radiusM)) : 1;
  const r = RING_RADIUS * radialFrac;
  const theta = azFrac * TWO_PI - Math.PI / 2;
  const svgX = Math.round((CENTER + r * Math.cos(theta)) * 100) / 100;
  const svgY = Math.round((CENTER + r * Math.sin(theta)) * 100) / 100;
  return {
    svgX: svgX === 0 ? 0 : svgX,
    svgY: svgY === 0 ? 0 : svgY,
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
  const safeFallback: RingPos =
    fallbackPos && typeof fallbackPos === 'object' && !Array.isArray(fallbackPos)
      ? { ...fallbackPos }
      : { ts0: 0, s: 0, u: 0, h: 0 };
  const pos = readRingPos(own(rec, 'worldPos')) ?? readRingPos(own(rec, 'pos')) ?? safeFallback;
  const projected = projectTacticalPinToSvg(spec, pos);

  if (eventType === MINIMAP_SHELTER_EVENT) {
    const rawEnclosed = own(rec, 'enclosed');
    const rawFactor =
      readFinite(own(rec, 'enclosureFactor')) ??
      readFinite(own(rec, 'enclosure')) ??
      (typeof rawEnclosed === 'boolean' ? (rawEnclosed ? 1 : 0) : null);
    const warm =
      (readFinite(own(rec, 'hearthWarmth')) ?? 0) >= 0.25 || own(rec, 'hearthActive') === true;
    if (rawFactor === null && !warm && typeof rawEnclosed !== 'boolean') return null;
    const rawId =
      readString(own(rec, 'shelterId')) ?? readString(own(rec, 'id')) ?? 'active-shelter';
    const baseLabel =
      readString(own(rec, 'shelterLabel')) ?? readString(own(rec, 'label')) ?? 'Shelter';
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
    const rawId = readString(own(rec, 'beaconId')) ?? readString(own(rec, 'id')) ?? 'beacon-1';
    const label = readString(own(rec, 'label')) ?? readString(own(rec, 'name')) ?? 'Shelter Beacon';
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
      readString(own(rec, 'speciesName')) ??
      readString(own(rec, 'species')) ??
      readString(own(rec, 'speciesId')) ??
      readString(own(rec, 'label'));
    const callKind = readString(own(rec, 'callKind')) ?? readString(own(rec, 'vocalisation'));
    if (!rawSpecies && !callKind) return null;
    const speciesLabel = rawSpecies ? formatSlug(rawSpecies) : 'Wildlife';
    const rawId =
      readString(own(rec, 'speciesId')) ?? readString(own(rec, 'id')) ?? speciesLabel.toLowerCase();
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
      readString(own(rec, 'stationName')) ??
      readString(own(rec, 'stationId')) ??
      readString(own(rec, 'relayId')) ??
      readString(own(rec, 'label'));
    const rawStage = readString(own(rec, 'stage'));
    const stage = rawStage ?? 'online';
    if (!rawStation && !rawStage) return null;
    const stationLabel = rawStation ? formatSlug(rawStation) : 'Transit Relay';
    const rawId =
      readString(own(rec, 'stationId')) ??
      readString(own(rec, 'relayId')) ??
      stationLabel.toLowerCase();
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
  if (!Array.isArray(pins)) return [];
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  return pins.filter((p) => Boolean(p) && (p.expiresAtMs === null || safeNow < p.expiresAtMs));
}

/** Upserts a tactical pin by `id`, prunes expired entries, and caps total count cleanly. */
export function upsertMinimapTacticalPin(
  pins: readonly MinimapTacticalPin[],
  nextPin: MinimapTacticalPin,
  nowMs: number,
): MinimapTacticalPin[] {
  const live = pruneExpiredMinimapPins(pins, nowMs).filter((p) => p.id !== nextPin.id);
  if (nextPin) live.push(nextPin);
  if (live.length > MAX_MINIMAP_TACTICAL_PINS) {
    live.splice(0, live.length - MAX_MINIMAP_TACTICAL_PINS);
  }
  return live;
}

/** Formats a concise status caption summarizing active M3/M4/M5 tactical pins inside the card. */
export function formatMinimapPinsSummary(pins: readonly MinimapTacticalPin[]): string {
  if (!Array.isArray(pins) || pins.length === 0) return '';
  let shelter = 0;
  let beacon = 0;
  let fauna = 0;
  let transit = 0;
  for (const p of pins) {
    if (!p) continue;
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
  return parts.length > 0 ? `Pins: ${parts.join(' · ')}` : '';
}
