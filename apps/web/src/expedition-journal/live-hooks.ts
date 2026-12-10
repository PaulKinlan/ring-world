// Pure, zero-DOM M3/M4/M5/M6 passive event parsers & cooldown/dedup tracker for `?flags=expedition-journal` (v4).

export const JOURNAL_FAUNA_CALL_EVENT = 'arcward:fauna-call';
export const JOURNAL_ECOLOGY_EVENT = 'arcward:ecology';
export const JOURNAL_TRANSIT_RELAY_EVENT = 'arcward:transit-relay-repaired';
export const JOURNAL_SHELTER_EVENT = 'arcward:building-enclosure';
export const JOURNAL_BEACON_EVENT = 'arcward:gear-beacon-deployed';
export const JOURNAL_DIG_SALVAGE_EVENT = 'arcward:dig-salvage-yield';
export const JOURNAL_FLIGHT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';
export const JOURNAL_SYSTEM_SPACE_EVENT = 'arcward:system-space-render';

export const JOURNAL_LIVE_EVENTS = [
  JOURNAL_FAUNA_CALL_EVENT,
  JOURNAL_ECOLOGY_EVENT,
  JOURNAL_TRANSIT_RELAY_EVENT,
  JOURNAL_SHELTER_EVENT,
  JOURNAL_BEACON_EVENT,
  JOURNAL_DIG_SALVAGE_EVENT,
  JOURNAL_FLIGHT_ENVELOPE_EVENT,
  JOURNAL_SYSTEM_SPACE_EVENT,
] as const;

export const JOURNAL_DEFAULT_LIVE_COOLDOWN_MS = 60_000;
export const JOURNAL_MAX_AUTO_ENTRIES_PER_RING = 24;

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

function readFinite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function readString(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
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
      readString(rec.speciesName) ??
      readString(rec.species) ??
      readString(rec.speciesId) ??
      readString(rec.label);
    const callKind = readString(rec.callKind) ?? readString(rec.vocalisation);
    if (!rawSpecies && !callKind) return null;
    const speciesLabel = rawSpecies ? formatSlug(rawSpecies) : 'Wildlife';
    const keySlug = (readString(rec.speciesId) ?? rawSpecies ?? 'wildlife').toLowerCase();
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
    const season = readString(rec.seasonKind) ?? readString(rec.season) ?? readString(rec.phase);
    const migration =
      readString(rec.migrationCorridor) ??
      readString(rec.corridor) ??
      (rec.migrationActive === true ? 'seasonal migration' : null);
    const biome = readString(rec.biome) ?? readString(rec.zone);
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
      readString(rec.stationName) ??
      readString(rec.stationId) ??
      readString(rec.relayId) ??
      readString(rec.label);
    const stage = readString(rec.stage) ?? 'online';
    if (stage.toLowerCase() === 'damaged') return null;
    if (!rawStation && !readString(rec.stage)) return null;
    const stationLabel = rawStation ? formatSlug(rawStation) : 'Transit Relay';
    const keySlug = (
      readString(rec.stationId) ??
      readString(rec.relayId) ??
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
    const rawFactor =
      readFinite(rec.enclosureFactor) ??
      readFinite(rec.enclosure) ??
      (typeof rec.enclosed === 'boolean' ? (rec.enclosed ? 1 : 0) : null);
    const warm = (readFinite(rec.hearthWarmth) ?? 0) >= 0.25 || rec.hearthActive === true;
    const enclosed = rec.enclosed === true || (rawFactor ?? 0) >= 0.4;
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
    const rawId = readString(rec.beaconId) ?? readString(rec.id) ?? 'beacon-1';
    const label = readString(rec.label) ?? readString(rec.name) ?? 'Shelter Beacon';
    return {
      action: 'log',
      milestone: {
        key: `beacon:${rawId.toLowerCase()}`,
        category: 'M5',
        note: `M5 Beacon: Deployed ${label}`,
        cooldownMs: 0,
        oncePerRing: true,
      },
    };
  }

  if (eventType === JOURNAL_DIG_SALVAGE_EVENT) {
    const rawResource =
      readString(rec.resource) ??
      readString(rec.material) ??
      readString(rec.item) ??
      readString(rec.yieldType) ??
      readString(rec.stratum);
    const builderAlloy = readFinite(rec.builderAlloy) ?? 0;
    const calcite = readFinite(rec.calcite) ?? 0;
    const basalt = readFinite(rec.basalt) ?? 0;
    const soil = readFinite(rec.soil) ?? 0;
    const excavatedVol = readFinite(rec.excavatedVolumeM3) ?? 0;
    const rawAmount =
      readFinite(rec.amount) ??
      readFinite(rec.quantity) ??
      readFinite(rec.count) ??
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
      rawResource && builderAlloy > 0 && readFinite(rec.amount) === null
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
    const regime = (readString(rec.regime) ?? '').toLowerCase();
    const handoffReady = rec.orbitalHandoffReady === true;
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
      rec.active === true || rec.visible === true || (readFinite(rec.altitudeKm) ?? 0) >= 40;
    if (!active) return null;
    const landmark =
      readString(rec.landmark) ??
      readString(rec.target) ??
      readString(rec.phase) ??
      'Ringworld Orbital View';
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
