// Pure, zero-DOM M3/M4/M5/M6 passive event parsers & cooldown/dedup tracker for `?flags=expedition-journal` (v4).

export const JOURNAL_FAUNA_CALL_EVENT = 'arcward:fauna-call';
export const JOURNAL_ECOLOGY_EVENT = 'arcward:ecology';
export const JOURNAL_TRANSIT_RELAY_EVENT = 'arcward:transit-relay-repaired';
export const JOURNAL_SHELTER_EVENT = 'arcward:building-enclosure';
export const JOURNAL_BEACON_EVENT = 'arcward:gear-beacon-deployed';
export const JOURNAL_DIG_SALVAGE_EVENT = 'arcward:dig-salvage-yield';
export const JOURNAL_FLIGHT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';
export const JOURNAL_SYSTEM_SPACE_EVENT = 'arcward:system-space-render';
export const JOURNAL_LORE_CLUE_EVENT = 'arcward:lore-clue-recorded';
export const JOURNAL_LORE_DISCOVERED_EVENT = 'arcward:lore-clue-discovered';

export const JOURNAL_LIVE_EVENTS = [
  JOURNAL_FAUNA_CALL_EVENT,
  JOURNAL_ECOLOGY_EVENT,
  JOURNAL_TRANSIT_RELAY_EVENT,
  JOURNAL_SHELTER_EVENT,
  JOURNAL_BEACON_EVENT,
  JOURNAL_DIG_SALVAGE_EVENT,
  JOURNAL_FLIGHT_ENVELOPE_EVENT,
  JOURNAL_SYSTEM_SPACE_EVENT,
  JOURNAL_LORE_CLUE_EVENT,
  JOURNAL_LORE_DISCOVERED_EVENT,
] as const;

export const JOURNAL_DEFAULT_LIVE_COOLDOWN_MS = 60_000;
export const JOURNAL_MAX_AUTO_ENTRIES_PER_RING = 24;
/** Maximum sanitized character length for dynamic labels extracted from live journal events. */
export const MAX_JOURNAL_LIVE_LABEL_CHARS = 80;

export type JournalMilestoneCategory = 'M3' | 'M4' | 'M5' | 'M6';

export interface JournalLiveMilestone {
  readonly key: string;
  readonly category: JournalMilestoneCategory;
  readonly note: string;
  readonly cooldownMs: number;
  readonly oncePerRing?: boolean;
}

export type JournalLiveEventOutcome =
  | { readonly action: 'log'; readonly milestone: JournalLiveMilestone }
  | { readonly action: 'clear-flight' };

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function readOwn(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function readOwnBool(rec: Record<string, unknown>, key: string): boolean | null {
  const v = readOwn(rec, key);
  return typeof v === 'boolean' ? v : null;
}

function readOwnFinite(rec: Record<string, unknown>, key: string): number | null {
  const v = readOwn(rec, key);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Strips C0/DEL/C1 control characters, collapses whitespace, and caps length for safe display. */
export function sanitizeJournalLiveLabel(
  v: unknown,
  maxLen: number = MAX_JOURNAL_LIVE_LABEL_CHARS,
): string | null {
  if (typeof v !== 'string') return null;
  let cleaned = '';
  for (let i = 0; i < v.length; i++) {
    const code = v.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      cleaned += ' ';
    } else {
      cleaned += v[i];
    }
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) return null;
  return normalized.length > maxLen ? normalized.slice(0, maxLen).trimEnd() : normalized;
}

function readOwnString(
  rec: Record<string, unknown>,
  key: string,
  maxLen: number = MAX_JOURNAL_LIVE_LABEL_CHARS,
): string | null {
  return sanitizeJournalLiveLabel(readOwn(rec, key), maxLen);
}

function formatSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((part) =>
      part.toLowerCase() === 'oneill'
        ? "O'Neill"
        : `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`,
    )
    .join(' ');
}

/**
 * Parses an incoming M3/M4/M5/M6 passive DOM event into a structured journal milestone outcome
 * (or `null` when malformed / non-noteworthy). Aligned with all 5 live `#3410` craft flight regimes.
 */
export function parseJournalLiveEvent(
  eventType: string,
  rawDetail: unknown,
): JournalLiveEventOutcome | null {
  const rec = asRecord(rawDetail);
  if (!rec) return null;

  if (eventType === JOURNAL_FAUNA_CALL_EVENT) {
    const rawSpecies =
      readOwnString(rec, 'speciesName') ??
      readOwnString(rec, 'species') ??
      readOwnString(rec, 'speciesId') ??
      readOwnString(rec, 'label');
    const callKind = readOwnString(rec, 'callKind') ?? readOwnString(rec, 'vocalisation');
    if (!rawSpecies && !callKind) return null;
    const speciesLabel = rawSpecies ? formatSlug(rawSpecies) : 'Wildlife';
    const keySlug = (readOwnString(rec, 'speciesId') ?? rawSpecies ?? 'wildlife').toLowerCase();
    return {
      action: 'log',
      milestone: {
        key: `fauna:${keySlug}`,
        category: 'M3',
        note: callKind
          ? `M3 Fauna: Heard ${speciesLabel} (${callKind})`
          : `M3 Fauna: Heard ${speciesLabel}`,
        cooldownMs: JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
      },
    };
  }

  if (eventType === JOURNAL_ECOLOGY_EVENT) {
    const season =
      readOwnString(rec, 'seasonKind') ??
      readOwnString(rec, 'season') ??
      readOwnString(rec, 'phase');
    const migration =
      readOwnString(rec, 'migrationCorridor') ??
      readOwnString(rec, 'corridor') ??
      (readOwnBool(rec, 'migrationActive') === true ? 'seasonal migration' : null);
    const biome = readOwnString(rec, 'biome') ?? readOwnString(rec, 'zone');
    if (!season && !migration && !biome) return null;
    const detailParts = [
      season ? formatSlug(season) : null,
      migration ? formatSlug(migration) : null,
      biome ? formatSlug(biome) : null,
    ].filter(Boolean);
    const keySlug = detailParts.join('-').toLowerCase();
    return {
      action: 'log',
      milestone: {
        key: `ecology:${keySlug}`,
        category: 'M3',
        note: `M3 Ecology: ${detailParts.join(' · ')}`,
        cooldownMs: JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
      },
    };
  }

  if (eventType === JOURNAL_TRANSIT_RELAY_EVENT) {
    const rawStation =
      readOwnString(rec, 'stationName') ??
      readOwnString(rec, 'stationId') ??
      readOwnString(rec, 'relayId') ??
      readOwnString(rec, 'label');
    const explicitStage = readOwnString(rec, 'stage');
    const stage = explicitStage ?? 'online';
    if (stage.toLowerCase() === 'damaged') return null;
    if (!rawStation && !explicitStage) return null;
    const stationLabel = rawStation ? formatSlug(rawStation) : 'Transit Relay';
    const keySlug = (
      readOwnString(rec, 'stationId') ??
      readOwnString(rec, 'relayId') ??
      stationLabel
    ).toLowerCase();
    return {
      action: 'log',
      milestone: {
        key: `transit:${keySlug}`,
        category: 'M4',
        note: `M4 Transit: Repaired ${stationLabel} (${stage})`,
        cooldownMs: 0,
        oncePerRing: true,
      },
    };
  }

  if (eventType === JOURNAL_SHELTER_EVENT) {
    const boolEnclosed = readOwnBool(rec, 'enclosed');
    const rawFactor =
      readOwnFinite(rec, 'enclosureFactor') ??
      readOwnFinite(rec, 'enclosure') ??
      (boolEnclosed !== null ? (boolEnclosed ? 1 : 0) : null);
    const warm =
      (readOwnFinite(rec, 'hearthWarmth') ?? 0) >= 0.25 ||
      readOwnBool(rec, 'hearthActive') === true;
    const enclosed = boolEnclosed === true || (rawFactor ?? 0) >= 0.4;
    if (!enclosed && !warm) return null;
    const pct = Math.round(Math.max(0, Math.min(1, rawFactor ?? (enclosed ? 1 : 0))) * 100);
    const keyKind = warm ? 'hearth' : 'enclosed';
    return {
      action: 'log',
      milestone: {
        key: `shelter:${keyKind}`,
        category: 'M5',
        note: warm
          ? `M5 Shelter: Hearth shelter enclosed (${pct}%)`
          : `M5 Shelter: Enclosed shelter established (${pct}%)`,
        cooldownMs: JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
      },
    };
  }

  if (eventType === JOURNAL_BEACON_EVENT) {
    const rawId = readOwnString(rec, 'beaconId') ?? readOwnString(rec, 'id');
    const rawLabel = readOwnString(rec, 'label') ?? readOwnString(rec, 'name');
    if (!rawId && !rawLabel) return null;
    const beaconId = rawId ?? 'beacon-1';
    const label = rawLabel ?? 'Shelter Beacon';
    return {
      action: 'log',
      milestone: {
        key: `beacon:${beaconId.toLowerCase()}`,
        category: 'M5',
        note: `M5 Beacon: Deployed ${label}`,
        cooldownMs: 0,
        oncePerRing: true,
      },
    };
  }

  if (eventType === JOURNAL_DIG_SALVAGE_EVENT) {
    const rawResource =
      readOwnString(rec, 'resource') ??
      readOwnString(rec, 'material') ??
      readOwnString(rec, 'item') ??
      readOwnString(rec, 'yieldType') ??
      readOwnString(rec, 'stratum');
    const builderAlloy = readOwnFinite(rec, 'builderAlloy') ?? 0;
    const calcite = readOwnFinite(rec, 'calcite') ?? 0;
    const basalt = readOwnFinite(rec, 'basalt') ?? 0;
    const soil = readOwnFinite(rec, 'soil') ?? 0;
    const excavatedVol = readOwnFinite(rec, 'excavatedVolumeM3') ?? 0;
    const explicitAmount = readOwnFinite(rec, 'amount');
    const rawAmount =
      explicitAmount ??
      readOwnFinite(rec, 'quantity') ??
      readOwnFinite(rec, 'count') ??
      (builderAlloy > 0
        ? builderAlloy
        : calcite > 0
          ? calcite
          : basalt > 0
            ? basalt
            : soil > 0
              ? soil
              : excavatedVol > 0
                ? excavatedVol
                : null);
    if (!rawResource && (rawAmount === null || rawAmount <= 0)) return null;
    const fallbackYieldName =
      builderAlloy > 0
        ? 'Builder Alloy'
        : calcite > 0
          ? 'Calcite'
          : basalt > 0
            ? 'Basalt'
            : soil > 0
              ? 'Soil'
              : 'Salvage';
    const resLabel = rawResource ? formatSlug(rawResource) : fallbackYieldName;
    const countPart =
      rawAmount !== null && rawAmount > 0
        ? rawAmount < 10 && !Number.isInteger(rawAmount)
          ? `${rawAmount.toFixed(1)} `
          : `${Math.round(rawAmount)} `
        : '';
    const extraAlloy =
      rawResource && builderAlloy > 0 && explicitAmount === null
        ? ` (+${Math.round(builderAlloy)} Builder Alloy)`
        : '';
    return {
      action: 'log',
      milestone: {
        key: `salvage:${(rawResource ?? fallbackYieldName).toLowerCase()}`,
        category: 'M5',
        note: extraAlloy
          ? `M5 Salvage: Excavated ${resLabel}${extraAlloy}`
          : `M5 Salvage: Recovered ${countPart}${resLabel}`,
        cooldownMs: JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
      },
    };
  }

  if (eventType === JOURNAL_FLIGHT_ENVELOPE_EVENT) {
    const regime = (readOwnString(rec, 'regime') ?? '').toLowerCase();
    const handoffReady = readOwnBool(rec, 'orbitalHandoffReady') === true;
    if (regime === 'surface-aero') {
      return { action: 'clear-flight' };
    }
    if (handoffReady || regime === 'orbital-handoff') {
      return {
        action: 'log',
        milestone: {
          key: 'flight:orbital-handoff',
          category: 'M6',
          note: 'M6 Flight: Reached Orbital Handoff envelope',
          cooldownMs: JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
        },
      };
    }
    if (regime === 'exosphere-rcs') {
      return {
        action: 'log',
        milestone: {
          key: 'flight:exosphere-rcs',
          category: 'M6',
          note: 'M6 Flight: Entered Exosphere RCS regime',
          cooldownMs: JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
        },
      };
    }
    if (regime === 'stratosphere-blend') {
      return {
        action: 'log',
        milestone: {
          key: 'flight:stratosphere-blend',
          category: 'M6',
          note: 'M6 Flight: Entered Stratosphere Aero/RCS Blend',
          cooldownMs: JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
        },
      };
    }
    if (regime === 'oneill-axial-lowg') {
      return {
        action: 'log',
        milestone: {
          key: 'flight:oneill-axial-lowg',
          category: 'M6',
          note: "M6 Flight: Entered O'Neill Axial Low-G corridor",
          cooldownMs: JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
        },
      };
    }
    return null;
  }

  if (eventType === JOURNAL_SYSTEM_SPACE_EVENT) {
    const active =
      readOwnBool(rec, 'active') === true ||
      readOwnBool(rec, 'visible') === true ||
      (readOwnFinite(rec, 'altitudeKm') ?? 0) >= 40;
    if (!active) return null;
    const landmark =
      readOwnString(rec, 'landmark') ??
      readOwnString(rec, 'target') ??
      readOwnString(rec, 'phase') ??
      'Open Ring Orbital View';
    const landmarkLabel = formatSlug(landmark);
    return {
      action: 'log',
      milestone: {
        key: `space:${landmark.toLowerCase()}`,
        category: 'M6',
        note: `M6 System Space: ${landmarkLabel}`,
        cooldownMs: JOURNAL_DEFAULT_LIVE_COOLDOWN_MS,
      },
    };
  }

  if (eventType === JOURNAL_LORE_CLUE_EVENT || eventType === JOURNAL_LORE_DISCOVERED_EVENT) {
    const clueId = readOwnString(rec, 'clueId');
    const targetLabel = readOwnString(rec, 'targetLabel') ?? readOwnString(rec, 'targetKind');
    const summary = readOwnString(rec, 'clueText');
    if (!clueId || (!targetLabel && !summary)) return null;
    const isDiscovered = eventType === JOURNAL_LORE_DISCOVERED_EVENT;
    return {
      action: 'log',
      milestone: {
        key: `${isDiscovered ? 'lore-discovered' : 'lore-clue'}:${clueId.toLowerCase()}`,
        category: 'M4',
        note: isDiscovered
          ? `Builder site reached: ${targetLabel ?? 'sister site'}`
          : `Builder clue: ${summary ?? targetLabel ?? 'sister site'}`,
        cooldownMs: 0,
        oncePerRing: true,
      },
    };
  }

  return null;
}

export interface JournalLiveEventTracker {
  evaluate(eventType: string, rawDetail: unknown, nowMs: number): JournalLiveMilestone | null;
  reset(): void;
  readonly loggedCount: number;
  readonly activeFlightRegimeKey: string | null;
}

/**
 * Pure, clock-jump-safe deduplication & cooldown tracker for passive M3/M4/M5/M6 journal hooks.
 * Prevents duplicate event storms, resets flight regime state on `'surface-aero'`, and resets
 * completely on `onRingChange` / `stop()`.
 */
export function createJournalLiveEventTracker(
  maxPerRing = JOURNAL_MAX_AUTO_ENTRIES_PER_RING,
): JournalLiveEventTracker {
  const lastLoggedAt = new Map<string, number>();
  const onceLoggedKeys = new Set<string>();
  let activeFlightKey: string | null = null;
  let loggedCount = 0;

  return {
    evaluate(eventType: string, rawDetail: unknown, nowMs: number): JournalLiveMilestone | null {
      const outcome = parseJournalLiveEvent(eventType, rawDetail);
      if (!outcome) return null;
      if (outcome.action === 'clear-flight') {
        activeFlightKey = null;
        return null;
      }
      const { milestone } = outcome;
      const safeNow = Number.isFinite(nowMs) ? nowMs : 0;

      if (milestone.key.startsWith('flight:')) {
        if (activeFlightKey === milestone.key) return null;
      }
      if (milestone.oncePerRing && onceLoggedKeys.has(milestone.key)) {
        return null;
      }
      const prevAt = lastLoggedAt.get(milestone.key);
      if (prevAt !== undefined) {
        if (safeNow >= prevAt && safeNow - prevAt < milestone.cooldownMs) {
          return null;
        }
      }
      if (loggedCount >= maxPerRing) return null;

      lastLoggedAt.set(milestone.key, safeNow);
      if (milestone.oncePerRing) onceLoggedKeys.add(milestone.key);
      if (milestone.key.startsWith('flight:')) activeFlightKey = milestone.key;
      loggedCount += 1;
      return milestone;
    },
    reset(): void {
      lastLoggedAt.clear();
      onceLoggedKeys.clear();
      activeFlightKey = null;
      loggedCount = 0;
    },
    get loggedCount(): number {
      return loggedCount;
    },
    get activeFlightRegimeKey(): string | null {
      return activeFlightKey;
    },
  };
}
