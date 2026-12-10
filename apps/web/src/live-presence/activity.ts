// Pure passive M3/M4/M5/M6 co-explorer activity status parsers & state tracker
// for `?flags=live-presence` (zero DOM construction, zero heavy package imports).

export const BUILDING_ENCLOSURE_EVENT = 'arcward:building-enclosure';
export const FAUNA_CALL_EVENT = 'arcward:fauna-call';
export const TRANSIT_RELAY_REPAIRED_EVENT = 'arcward:transit-relay-repaired';
export const TRANSIT_RIDE_EVENT = 'arcward:transit-ride';
export const DIG_SALVAGE_YIELD_EVENT = 'arcward:dig-salvage-yield';
export const CRAFT_FLIGHT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';
export const SYSTEM_SPACE_RENDER_EVENT = 'arcward:system-space-render';

export const COEXPLORER_ACTIVITY_EVENTS = [
  BUILDING_ENCLOSURE_EVENT,
  FAUNA_CALL_EVENT,
  TRANSIT_RELAY_REPAIRED_EVENT,
  TRANSIT_RIDE_EVENT,
  DIG_SALVAGE_YIELD_EVENT,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  SYSTEM_SPACE_RENDER_EVENT,
] as const;

export type CoExplorerActivityKind =
  | 'sheltered'
  | 'wildlife-call'
  | 'transit-relay'
  | 'transit-ride'
  | 'excavating'
  | 'orbital-ascent'
  | 'system-space';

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
  readonly transitRide: CoExplorerActivityBadge | null;
  readonly excavating: CoExplorerActivityBadge | null;
  readonly orbitalAscent: CoExplorerActivityBadge | null;
  readonly systemSpace: CoExplorerActivityBadge | null;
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

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sliceSafe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1;
    }
  }
  return text.slice(0, Math.max(0, end));
}

function cleanLabelText(raw: unknown, maxLen = 36): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip C0/DEL/C1 control bytes from HUD labels.
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!trimmed) return null;
  return trimmed.length > maxLen ? `${sliceSafe(trimmed, maxLen - 1)}…` : trimmed;
}

function clampUnit(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return Math.max(0, Math.min(1, raw));
}

function nonNegFinite(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
}

/** Parses `arcward:building-enclosure` into a live *Sheltered* activity badge or `null`. */
export function parseBuildingEnclosureActivity(
  detail: unknown,
  nowMs: number,
): CoExplorerActivityBadge | null {
  const rec = asRecord(detail);
  if (!rec) return null;
  const enclosure = clampUnit(own(rec, 'enclosure'));
  const enclosed = own(rec, 'enclosed') === true;
  const hearthLit = own(rec, 'hearthLit') === true;
  const pressurized = own(rec, 'pressurized') === true;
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
  if (own(rec, 'active') === false) return null;

  const species =
    cleanLabelText(own(rec, 'species')) ??
    cleanLabelText(own(rec, 'speciesName')) ??
    cleanLabelText(own(rec, 'callKind')) ??
    cleanLabelText(own(rec, 'kind'));
  const rawDistance = own(rec, 'distanceM');
  const distM =
    typeof rawDistance === 'number' && Number.isFinite(rawDistance) && rawDistance >= 0
      ? Math.round(rawDistance)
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
  const stage = cleanLabelText(own(rec, 'stage'), 16)?.toLowerCase() ?? null;
  if (stage === 'damaged') return null;

  const station =
    cleanLabelText(own(rec, 'hubName')) ??
    cleanLabelText(own(rec, 'stationName')) ??
    cleanLabelText(own(rec, 'stationId'));
  const stageLabel = stage === 'salvaged' ? 'salvaged' : 'online';
  const detailText = station ? `${station} (${stageLabel})` : `Relay ${stageLabel}`;

  return {
    kind: 'transit-relay',
    label: 'Transit Relay',
    detail: detailText,
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : 0,
  };
}

const ACTIVE_TRANSIT_RIDE_PHASES: Readonly<Record<string, string>> = {
  boarding: 'Boarding tube',
  'tube-cruise': 'Tube cruise',
  'rim-ascend': 'Rim ascent',
  'rim-cruise': 'Rim transit',
  arriving: 'Arriving',
};

/**
 * Parses live `arcward:transit-ride` (`TransitRidePanelDetail`) into a *Riding Transit*
 * activity badge, clearing cleanly on `active: false`, `ride: null`, or `phase: 'idle'`.
 */
export function parseTransitRideActivity(
  detail: unknown,
  nowMs: number,
): CoExplorerActivityBadge | null {
  const rec = asRecord(detail);
  if (!rec || own(rec, 'active') === false) return null;
  const ride = asRecord(own(rec, 'ride'));
  if (!ride) return null;
  const phase = cleanLabelText(own(ride, 'phase'), 24)?.toLowerCase() ?? null;
  if (!phase || phase === 'idle' || !Object.hasOwn(ACTIVE_TRANSIT_RIDE_PHASES, phase)) return null;
  const phaseLabel = ACTIVE_TRANSIT_RIDE_PHASES[phase];
  if (!phaseLabel) return null;

  const toName = cleanLabelText(own(ride, 'toName'), 24);
  const rawSpeed = own(ride, 'speedKms');
  const speedKms =
    typeof rawSpeed === 'number' && Number.isFinite(rawSpeed) && rawSpeed > 0
      ? `${rawSpeed.toFixed(1)} km/s`
      : null;
  let detailText = toName ? `${phaseLabel} -> ${toName}` : phaseLabel;
  if (speedKms) detailText = `${detailText} · ${speedKms}`;

  return {
    kind: 'transit-ride',
    label: 'Riding Transit',
    detail: detailText,
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : 0,
  };
}

const DIG_STRATUM_LABELS: Readonly<Record<string, string>> = {
  soil: 'Soil',
  calcite: 'Calcite',
  basalt: 'Basalt',
  'builder-alloy': 'Builder alloy',
};

/** Parses live `arcward:dig-salvage-yield` (`DigSalvageYieldDetail`) into an *Excavating* badge. */
export function parseDigSalvageYieldActivity(
  detail: unknown,
  nowMs: number,
): CoExplorerActivityBadge | null {
  const rec = asRecord(detail);
  if (!rec || own(rec, 'active') === false) return null;
  const vol = nonNegFinite(own(rec, 'excavatedVolumeM3'));
  const totalYield =
    nonNegFinite(own(rec, 'soil')) +
    nonNegFinite(own(rec, 'calcite')) +
    nonNegFinite(own(rec, 'basalt')) +
    nonNegFinite(own(rec, 'builderAlloy'));
  if (vol <= 0 && totalYield <= 0) return null;

  const rawStratum = cleanLabelText(own(rec, 'stratum'), 24)?.toLowerCase() ?? '';
  const stratumLabel = Object.hasOwn(DIG_STRATUM_LABELS, rawStratum)
    ? (DIG_STRATUM_LABELS[rawStratum] ?? 'Terrain')
    : rawStratum || 'Terrain';
  const detailText = vol > 0 ? `${stratumLabel} · ${vol.toFixed(1)} m3` : stratumLabel;

  return {
    kind: 'excavating',
    label: 'Excavating',
    detail: detailText,
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : 0,
  };
}

/**
 * Parses live `arcward:craft-flight-envelope` (`#3410`) across all 5 flight regimes
 * (`surface-aero`, `stratosphere-blend`, `exosphere-rcs`, `orbital-handoff`, `oneill-axial-lowg`).
 */
export function parseCraftFlightEnvelopeActivity(
  detail: unknown,
  nowMs: number,
): CoExplorerActivityBadge | null {
  const rec = asRecord(detail);
  if (!rec) return null;

  const orbitalHandoffReady = own(rec, 'orbitalHandoffReady') === true;
  const regime = cleanLabelText(own(rec, 'regime'), 24)?.toLowerCase() ?? null;
  const rcsAuthority = clampUnit(own(rec, 'rcsAuthority'));
  if (regime === 'surface-aero' && !orbitalHandoffReady) return null;

  const isAxialLowG = regime === 'oneill-axial-lowg';
  const active =
    orbitalHandoffReady ||
    isAxialLowG ||
    regime === 'orbital-handoff' ||
    regime === 'exosphere-rcs' ||
    regime === 'orbital' ||
    regime === 'rcs' ||
    (rcsAuthority !== null && rcsAuthority >= 0.5);
  if (!active) return null;

  const rawAlt = own(rec, 'altitudeM');
  const altM = typeof rawAlt === 'number' && Number.isFinite(rawAlt) && rawAlt >= 0 ? rawAlt : null;
  const altStr =
    altM !== null
      ? altM < 1_000
        ? `${Math.round(altM)} m`
        : `${(altM / 1_000).toFixed(1)} km`
      : null;
  let detailText = isAxialLowG
    ? 'Cylinder axis'
    : orbitalHandoffReady
      ? 'Handoff ready'
      : regime === 'orbital-handoff'
        ? 'Orbital handoff'
        : rcsAuthority !== null
          ? `RCS ${Math.round(rcsAuthority * 100)}%`
          : 'Orbital climb';
  if (altStr) {
    detailText = `${detailText} · ${altStr}`;
  }

  return {
    kind: 'orbital-ascent',
    label: isAxialLowG ? 'Axial Low-G' : 'Orbital Ascent',
    detail: detailText,
    updatedAtMs: Number.isFinite(nowMs) ? nowMs : 0,
  };
}

/** Parses live `arcward:system-space-render` (`SystemSpaceRenderSnapshot`) into a *System Space* badge. */
export function parseSystemSpaceActivity(
  detail: unknown,
  nowMs: number,
): CoExplorerActivityBadge | null {
  const rec = asRecord(detail);
  if (!rec || own(rec, 'active') !== true) return null;

  const launchProgress = clampUnit(own(rec, 'launchArcProgress'));
  const gateApproach = clampUnit(own(rec, 'gateApproach01'));
  let detailText = 'Exterior orbit';
  if (gateApproach !== null && gateApproach >= 0.25) {
    detailText = `Jump gate ${Math.round(gateApproach * 100)}%`;
  } else if (launchProgress !== null && launchProgress > 0 && launchProgress < 0.99) {
    detailText = `Rim launch ${Math.round(launchProgress * 100)}%`;
  } else if (own(rec, 'mirrorDeploy') === 1) {
    detailText = 'O’Neill exterior';
  }

  return {
    kind: 'system-space',
    label: 'System Space',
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

/** Tracks live M3/M4/M5/M6 co-explorer activity signals cleanly across ring swaps and teardown. */
export function createCoExplorerActivityTracker(): CoExplorerActivityTracker {
  let sheltered: CoExplorerActivityBadge | null = null;
  let wildlifeCall: CoExplorerActivityBadge | null = null;
  let transitRelay: CoExplorerActivityBadge | null = null;
  let transitRide: CoExplorerActivityBadge | null = null;
  let excavating: CoExplorerActivityBadge | null = null;
  let orbitalAscent: CoExplorerActivityBadge | null = null;
  let systemSpace: CoExplorerActivityBadge | null = null;

  const buildSnapshot = (): CoExplorerActivityState => {
    const badges: CoExplorerActivityBadge[] = [];
    if (sheltered) badges.push(sheltered);
    if (wildlifeCall) badges.push(wildlifeCall);
    if (transitRelay) badges.push(transitRelay);
    if (transitRide) badges.push(transitRide);
    if (excavating) badges.push(excavating);
    if (orbitalAscent) badges.push(orbitalAscent);
    if (systemSpace) badges.push(systemSpace);
    const summary = badges.map((b) => b.label).join(' · ');
    return {
      sheltered,
      wildlifeCall,
      transitRelay,
      transitRide,
      excavating,
      orbitalAscent,
      systemSpace,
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
      if (eventType === TRANSIT_RIDE_EVENT) {
        const next = parseTransitRideActivity(detail, nowMs);
        const changed = !badgesEqual(transitRide, next);
        transitRide = next;
        return changed;
      }
      if (eventType === DIG_SALVAGE_YIELD_EVENT) {
        const next = parseDigSalvageYieldActivity(detail, nowMs);
        const changed = !badgesEqual(excavating, next);
        excavating = next;
        return changed;
      }
      if (eventType === CRAFT_FLIGHT_ENVELOPE_EVENT) {
        const next = parseCraftFlightEnvelopeActivity(detail, nowMs);
        const changed = !badgesEqual(orbitalAscent, next);
        orbitalAscent = next;
        return changed;
      }
      if (eventType === SYSTEM_SPACE_RENDER_EVENT) {
        const next = parseSystemSpaceActivity(detail, nowMs);
        const changed = !badgesEqual(systemSpace, next);
        systemSpace = next;
        return changed;
      }
      return false;
    },
    snapshot: buildSnapshot,
    reset(): void {
      sheltered = null;
      wildlifeCall = null;
      transitRelay = null;
      transitRide = null;
      excavating = null;
      orbitalAscent = null;
      systemSpace = null;
    },
  };
}
