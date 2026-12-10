// Pure passive M3/M5/M6 co-explorer activity status parsers & state tracker
// for `?flags=live-presence` (zero DOM construction, zero heavy package imports).

export const BUILDING_ENCLOSURE_EVENT = 'arcward:building-enclosure';
export const FAUNA_CALL_EVENT = 'arcward:fauna-call';
export const TRANSIT_RELAY_REPAIRED_EVENT = 'arcward:transit-relay-repaired';
export const CRAFT_FLIGHT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';

export const COEXPLORER_ACTIVITY_EVENTS = [
  BUILDING_ENCLOSURE_EVENT,
  FAUNA_CALL_EVENT,
  TRANSIT_RELAY_REPAIRED_EVENT,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
] as const;

export type CoExplorerActivityKind =
  | 'sheltered'
  | 'wildlife-call'
  | 'transit-relay'
  | 'orbital-ascent';

export interface CoExplorerActivityBadge {
  readonly kind: CoExplorerActivityKind;
  readonly label: string;
  readonly detail: string;
  readonly updatedAtMs: number;
}

export interface CoExplorerActivityState {
  readonly sheltered: CoExplorerActivityBadge | null;
  readonly wildlifeCall: CoExplorerActivityBadge | null;
  readonly transitRelay: CoExplorerActivityBadge | null;
  readonly orbitalAscent: CoExplorerActivityBadge | null;
  readonly badges: readonly CoExplorerActivityBadge[];
  readonly summary: string;
}

export interface CoExplorerActivityTracker {
  applyEvent(eventType: string, detail: unknown, nowMs: number): boolean;
  snapshot(): CoExplorerActivityState;
  reset(): void;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function cleanLabelText(raw: unknown, maxLen = 36): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!trimmed) return null;
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function clampUnit(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return Math.max(0, Math.min(1, raw));
}

/** Parses `arcward:building-enclosure` into a live *Sheltered* activity badge or `null`. */
export function parseBuildingEnclosureActivity(
  detail: unknown,
  nowMs: number,
): CoExplorerActivityBadge | null {
  const rec = asRecord(detail);
  if (!rec) return null;
  const enclosure = clampUnit(rec.enclosure);
  const enclosed = rec.enclosed === true;
  const hearthLit = rec.hearthLit === true;
  const pressurized = rec.pressurized === true;
  const active = enclosed || hearthLit || pressurized || (enclosure !== null && enclosure >= 0.45);
  if (!active) return null;

  const pct = enclosure !== null ? `${Math.round(enclosure * 100)}%` : null;
  let detailText = 'Enclosed shelter';
  if (pressurized) {
    detailText = pct ? `Pressurized ${pct}` : 'Pressurized dome';
  } else if (hearthLit) {
    detailText = pct ? `Hearth lit · ${pct}` : 'Hearth lit';
  } else if (pct) {
    detailText = `Enclosed ${pct}`;
  }

  return {
    kind: 'sheltered',
    label: 'Sheltered',
    detail: detailText,
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : 0,
  };
}

/** Parses `arcward:fauna-call` into a live *Wildlife Call* activity badge or `null`. */
export function parseFaunaCallActivity(
  detail: unknown,
  nowMs: number,
): CoExplorerActivityBadge | null {
  const rec = asRecord(detail);
  if (!rec) return null;
  if (rec.active === false) return null;

  const species =
    cleanLabelText(rec.species) ??
    cleanLabelText(rec.speciesName) ??
    cleanLabelText(rec.callKind) ??
    cleanLabelText(rec.kind);
  const distM =
    typeof rec.distanceM === 'number' && Number.isFinite(rec.distanceM) && rec.distanceM >= 0
      ? Math.round(rec.distanceM)
      : null;

  let detailText = species ?? 'Nearby fauna call';
  if (distM !== null) {
    detailText = `${detailText} · ${distM < 1_000 ? `${distM} m` : `${(distM / 1_000).toFixed(1)} km`}`;
  }

  return {
    kind: 'wildlife-call',
    label: 'Wildlife Call',
    detail: detailText,
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : 0,
  };
}

/** Parses `arcward:transit-relay-repaired` into a live *Transit Relay* activity badge or `null`. */
export function parseTransitRelayActivity(
  detail: unknown,
  nowMs: number,
): CoExplorerActivityBadge | null {
  const rec = asRecord(detail);
  if (!rec) return null;
  const stage = cleanLabelText(rec.stage, 16)?.toLowerCase() ?? null;
  if (stage === 'damaged') return null;

  const station =
    cleanLabelText(rec.hubName) ?? cleanLabelText(rec.stationName) ?? cleanLabelText(rec.stationId);
  const stageLabel = stage === 'salvaged' ? 'salvaged' : 'online';
  const detailText = station ? `${station} (${stageLabel})` : `Relay ${stageLabel}`;

  return {
    kind: 'transit-relay',
    label: 'Transit Relay',
    detail: detailText,
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : 0,
  };
}

/** Parses `arcward:craft-flight-envelope` into a live *Orbital Ascent* activity badge or `null`. */
export function parseCraftFlightEnvelopeActivity(
  detail: unknown,
  nowMs: number,
): CoExplorerActivityBadge | null {
  const rec = asRecord(detail);
  if (!rec) return null;

  const orbitalHandoffReady = rec.orbitalHandoffReady === true;
  const regime = cleanLabelText(rec.regime, 24)?.toLowerCase() ?? null;
  const rcsAuthority = clampUnit(rec.rcsAuthority);
  const active =
    orbitalHandoffReady ||
    regime === 'orbital' ||
    regime === 'rcs' ||
    (rcsAuthority !== null && rcsAuthority >= 0.5);
  if (!active) return null;

  const altM =
    typeof rec.altitudeM === 'number' && Number.isFinite(rec.altitudeM) && rec.altitudeM >= 0
      ? rec.altitudeM
      : null;
  const altStr =
    altM !== null
      ? altM < 1_000
        ? `${Math.round(altM)} m`
        : `${(altM / 1_000).toFixed(1)} km`
      : null;
  let detailText = orbitalHandoffReady
    ? 'Handoff ready'
    : rcsAuthority !== null
      ? `RCS ${Math.round(rcsAuthority * 100)}%`
      : 'Orbital climb';
  if (altStr) {
    detailText = `${detailText} · ${altStr}`;
  }

  return {
    kind: 'orbital-ascent',
    label: 'Orbital Ascent',
    detail: detailText,
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : 0,
  };
}

function badgesEqual(
  a: CoExplorerActivityBadge | null,
  b: CoExplorerActivityBadge | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind && a.label === b.label && a.detail === b.detail;
}

/** Tracks live M3/M5/M6 co-explorer activity signals cleanly across ring swaps and teardown. */
export function createCoExplorerActivityTracker(): CoExplorerActivityTracker {
  let sheltered: CoExplorerActivityBadge | null = null;
  let wildlifeCall: CoExplorerActivityBadge | null = null;
  let transitRelay: CoExplorerActivityBadge | null = null;
  let orbitalAscent: CoExplorerActivityBadge | null = null;

  const buildSnapshot = (): CoExplorerActivityState => {
    const badges: CoExplorerActivityBadge[] = [];
    if (sheltered) badges.push(sheltered);
    if (wildlifeCall) badges.push(wildlifeCall);
    if (transitRelay) badges.push(transitRelay);
    if (orbitalAscent) badges.push(orbitalAscent);
    const summary = badges.map((b) => b.label).join(' · ');
    return {
      sheltered,
      wildlifeCall,
      transitRelay,
      orbitalAscent,
      badges,
      summary,
    };
  };

  return {
    applyEvent(eventType: string, detail: unknown, nowMs: number): boolean {
      if (eventType === BUILDING_ENCLOSURE_EVENT) {
        const next = parseBuildingEnclosureActivity(detail, nowMs);
        const changed = !badgesEqual(sheltered, next);
        sheltered = next;
        return changed;
      }
      if (eventType === FAUNA_CALL_EVENT) {
        const next = parseFaunaCallActivity(detail, nowMs);
        const changed = !badgesEqual(wildlifeCall, next);
        wildlifeCall = next;
        return changed;
      }
      if (eventType === TRANSIT_RELAY_REPAIRED_EVENT) {
        const next = parseTransitRelayActivity(detail, nowMs);
        const changed = !badgesEqual(transitRelay, next);
        transitRelay = next;
        return changed;
      }
      if (eventType === CRAFT_FLIGHT_ENVELOPE_EVENT) {
        const next = parseCraftFlightEnvelopeActivity(detail, nowMs);
        const changed = !badgesEqual(orbitalAscent, next);
        orbitalAscent = next;
        return changed;
      }
      return false;
    },
    snapshot: buildSnapshot,
    reset(): void {
      sheltered = null;
      wildlifeCall = null;
      transitRelay = null;
      orbitalAscent = null;
    },
  };
}
