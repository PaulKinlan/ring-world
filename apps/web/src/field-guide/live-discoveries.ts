// Pure, zero-DOM M3/M4/M5/M6 passive live field-discovery parsers for `?flags=field-guide` (v3).
import { parseRingSpecimenDiscovery, parseWorldExperienceDiscovery } from './experience-entries.ts';

export const FIELD_GUIDE_FAUNA_EVENT = 'arcward:fauna-call';
export const FIELD_GUIDE_ECOLOGY_EVENT = 'arcward:ecology';
export const FIELD_GUIDE_TRANSIT_EVENT = 'arcward:transit-relay-repaired';
export const FIELD_GUIDE_EXPERIENCE_EVENT = 'arcward:world-experience';
export const FIELD_GUIDE_SPECIMEN_EVENT = 'arcward:ring-specimen';
export const FIELD_GUIDE_SHELTER_EVENT = 'arcward:building-enclosure';
export const FIELD_GUIDE_SALVAGE_EVENT = 'arcward:dig-salvage-yield';
export const FIELD_GUIDE_FLIGHT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';
export const FIELD_GUIDE_SYSTEM_SPACE_EVENT = 'arcward:system-space-render';

export const FIELD_GUIDE_LIVE_DISCOVERY_EVENTS = [
  FIELD_GUIDE_FAUNA_EVENT,
  FIELD_GUIDE_ECOLOGY_EVENT,
  FIELD_GUIDE_TRANSIT_EVENT,
  FIELD_GUIDE_EXPERIENCE_EVENT,
  FIELD_GUIDE_SPECIMEN_EVENT,
  FIELD_GUIDE_SHELTER_EVENT,
  FIELD_GUIDE_SALVAGE_EVENT,
  FIELD_GUIDE_FLIGHT_ENVELOPE_EVENT,
  FIELD_GUIDE_SYSTEM_SPACE_EVENT,
] as const;

export type FieldGuideDiscoveryKind =
  | 'fauna'
  | 'ecology'
  | 'transit'
  | 'experience'
  | 'specimen'
  | 'shelter'
  | 'salvage'
  | 'flight'
  | 'space';

export type FieldGuideDiscoveryTier = 'M3' | 'M4' | 'M5' | 'M6';

export interface FieldGuideLiveHighlight {
  readonly kind: FieldGuideDiscoveryKind;
  readonly tier: FieldGuideDiscoveryTier;
  readonly title: string;
  readonly summary: string;
}

export type FieldGuideDiscoveryUpdate =
  | { readonly action: 'set'; readonly highlight: FieldGuideLiveHighlight }
  | { readonly action: 'clear'; readonly kind: FieldGuideDiscoveryKind };

/** Maximum sanitized character length for dynamic labels extracted from live discovery events. */
export const MAX_FIELD_GUIDE_LIVE_LABEL_CHARS = 80;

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
export function sanitizeFieldGuideLiveLabel(
  v: unknown,
  maxLen: number = MAX_FIELD_GUIDE_LIVE_LABEL_CHARS,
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
  maxLen: number = MAX_FIELD_GUIDE_LIVE_LABEL_CHARS,
): string | null {
  return sanitizeFieldGuideLiveLabel(readOwn(rec, key), maxLen);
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

function seasonQuarterFromPhaseDeg(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  if (norm < 90) return 'spring-bloom';
  if (norm < 180) return 'summer-peak';
  if (norm < 270) return 'autumn-drift';
  return 'winter-refuge';
}

/**
 * Parses passive M3/M4/M5/M6 live world events aligned 1:1 with production schemas into
 * concise Field Guide discovery highlights (or `clear` / `null`).
 */
export function parseFieldGuideLiveDiscovery(
  eventType: string,
  rawDetail: unknown,
): FieldGuideDiscoveryUpdate | null {
  const rec = asRecord(rawDetail);
  if (!rec) return null;

  if (eventType === FIELD_GUIDE_FAUNA_EVENT) {
    const rawSpecies =
      readOwnString(rec, 'speciesName') ??
      readOwnString(rec, 'species') ??
      readOwnString(rec, 'speciesId') ??
      readOwnString(rec, 'label');
    const callKind =
      readOwnString(rec, 'callKind') ??
      readOwnString(rec, 'kind') ??
      readOwnString(rec, 'vocalisation');
    const affectedCount = readOwnFinite(rec, 'affectedCount');
    const direction = readOwnString(rec, 'direction');
    if (readOwnBool(rec, 'cooledDown') === true && !rawSpecies) return null;
    if (!rawSpecies && !callKind) return null;
    if (rawSpecies) {
      const speciesLabel = formatSlug(rawSpecies);
      return {
        action: 'set',
        highlight: {
          kind: 'fauna',
          tier: 'M3',
          title: `Wildlife Sighting · ${speciesLabel}`,
          summary: callKind
            ? `Detected live ${speciesLabel} ${callKind} nearby.`
            : `Detected live ${speciesLabel} vocalisation nearby.`,
        },
      };
    }
    const callLabel = formatSlug(callKind ?? 'call');
    const dirNote = direction ? ` (${direction})` : '';
    const summary =
      affectedCount !== null && affectedCount > 0
        ? `${Math.round(affectedCount)} nearby wildlife responded${dirNote}.`
        : `Wildlife ${callLabel.toLowerCase()} call sounded${dirNote}.`;
    return {
      action: 'set',
      highlight: {
        kind: 'fauna',
        tier: 'M3',
        title: `Wildlife Call · ${callLabel}`,
        summary,
      },
    };
  }

  if (eventType === FIELD_GUIDE_ECOLOGY_EVENT) {
    const phaseDeg = readOwnFinite(rec, 'seasonPhaseDeg');
    const quarter =
      readOwnString(rec, 'seasonQuarter') ??
      (phaseDeg !== null ? seasonQuarterFromPhaseDeg(phaseDeg) : null) ??
      readOwnString(rec, 'season') ??
      readOwnString(rec, 'phase');
    const cycleKind = readOwnString(rec, 'seasonKind');
    const migrationIntensity = readOwnFinite(rec, 'migrationIntensity') ?? 0;
    const migrationSpecies = readOwnString(rec, 'migrationSpeciesId');
    const migrationHeading = readOwnString(rec, 'migrationHeadingLabel');
    const migration =
      readOwnString(rec, 'migrationCorridor') ??
      readOwnString(rec, 'corridor') ??
      (readOwnBool(rec, 'migrationActive') === true || migrationIntensity >= 0.15
        ? migrationSpecies
          ? `${migrationSpecies} migration${migrationHeading ? ` ${migrationHeading}` : ''}`
          : `seasonal migration${migrationHeading ? ` ${migrationHeading}` : ''}`
        : null);
    const biome = readOwnString(rec, 'biome') ?? readOwnString(rec, 'zone');
    if (!quarter && !cycleKind && !migration && !biome) return null;
    const parts = [
      quarter ? formatSlug(quarter) : null,
      cycleKind && cycleKind !== quarter ? `${formatSlug(cycleKind)} cycle` : null,
      migration ? formatSlug(migration) : null,
      biome ? formatSlug(biome) : null,
    ].filter(Boolean);
    return {
      action: 'set',
      highlight: {
        kind: 'ecology',
        tier: 'M3',
        title: 'Seasonal Ecology Cycle',
        summary: `Active phase: ${parts.join(' · ')}.`,
      },
    };
  }

  if (eventType === FIELD_GUIDE_TRANSIT_EVENT) {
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
    return {
      action: 'set',
      highlight: {
        kind: 'transit',
        tier: 'M4',
        title: `Transit Relay Online · ${stationLabel}`,
        summary: `Regional corridor link restored (${stage}).`,
      },
    };
  }

  if (eventType === FIELD_GUIDE_SHELTER_EVENT) {
    if (readOwnBool(rec, 'active') === false) {
      return { action: 'clear', kind: 'shelter' };
    }
    const boolSheltered = readOwnBool(rec, 'sheltered') ?? readOwnBool(rec, 'enclosed');
    const rawFactor =
      readOwnFinite(rec, 'enclosureFactor') ??
      readOwnFinite(rec, 'enclosure') ??
      (boolSheltered !== null ? (boolSheltered ? 1 : 0) : null);
    const warm =
      (readOwnFinite(rec, 'hearthWarmth') ?? 0) >= 0.25 ||
      readOwnBool(rec, 'hearthActive') === true;
    if (rawFactor === null && !warm && boolSheltered === null) return null;
    const enclosed = boolSheltered === true || (rawFactor ?? 0) >= 0.4;
    if (!enclosed && !warm) {
      return { action: 'clear', kind: 'shelter' };
    }
    const pct = Math.round(Math.max(0, Math.min(1, rawFactor ?? (enclosed ? 1 : 0))) * 100);
    const material = readOwnString(rec, 'material');
    const matPrefix = material ? `${formatSlug(material)} ` : '';
    return {
      action: 'set',
      highlight: {
        kind: 'shelter',
        tier: 'M5',
        title: warm ? 'Pressurized Hearth Shelter' : 'Enclosed Field Shelter',
        summary: warm
          ? `${matPrefix}Thermal enclosure active (${pct}% sealed · hearth warm).`.trim()
          : `${matPrefix}Wind-shielded enclosure active (${pct}% sealed).`.trim(),
      },
    };
  }

  if (eventType === FIELD_GUIDE_SALVAGE_EVENT) {
    const rawStratum =
      readOwnString(rec, 'stratum') ??
      readOwnString(rec, 'resource') ??
      readOwnString(rec, 'material') ??
      readOwnString(rec, 'item') ??
      readOwnString(rec, 'yieldType');
    const builderAlloy = readOwnFinite(rec, 'builderAlloy') ?? 0;
    const calcite = readOwnFinite(rec, 'calcite') ?? 0;
    const basalt = readOwnFinite(rec, 'basalt') ?? 0;
    const soil = readOwnFinite(rec, 'soil') ?? 0;
    const vol = readOwnFinite(rec, 'excavatedVolumeM3') ?? 0;
    const amount =
      readOwnFinite(rec, 'amount') ??
      readOwnFinite(rec, 'quantity') ??
      readOwnFinite(rec, 'count') ??
      0;
    const hasYield =
      builderAlloy > 0 || calcite > 0 || basalt > 0 || soil > 0 || vol > 0 || amount > 0;
    if (!rawStratum && !hasYield) return null;

    const stratumLabel = rawStratum ? formatSlug(rawStratum) : 'Subsurface Stratum';
    const yieldParts: string[] = [];
    if (builderAlloy > 0) yieldParts.push(`${Math.round(builderAlloy)} Builder Alloy`);
    if (calcite > 0) yieldParts.push(`${Math.round(calcite)} Calcite`);
    if (basalt > 0) yieldParts.push(`${Math.round(basalt)} Basalt`);
    if (soil > 0) yieldParts.push(`${Math.round(soil)} Soil`);
    if (yieldParts.length === 0 && amount > 0) {
      yieldParts.push(`${Math.round(amount)} ${stratumLabel}`);
    }
    if (yieldParts.length === 0 && vol > 0) {
      yieldParts.push(`${vol.toFixed(1)} m³ excavated`);
    }
    return {
      action: 'set',
      highlight: {
        kind: 'salvage',
        tier: 'M5',
        title: `Strata Survey · ${stratumLabel}`,
        summary:
          yieldParts.length > 0
            ? `Sampled ${yieldParts.join(', ')}.`
            : `Excavated ${stratumLabel} layer.`,
      },
    };
  }

  if (eventType === FIELD_GUIDE_FLIGHT_ENVELOPE_EVENT) {
    const regime = (readOwnString(rec, 'regime') ?? '').toLowerCase();
    const handoffReady = readOwnBool(rec, 'orbitalHandoffReady') === true;
    if (regime === 'surface-aero') {
      return { action: 'clear', kind: 'flight' };
    }
    if (handoffReady || regime === 'orbital-handoff') {
      return {
        action: 'set',
        highlight: {
          kind: 'flight',
          tier: 'M6',
          title: 'Orbital Handoff Envelope',
          summary: 'Above atmospheric drag — ready for orbital transfer & rim launch.',
        },
      };
    }
    if (regime === 'exosphere-rcs') {
      return {
        action: 'set',
        highlight: {
          kind: 'flight',
          tier: 'M6',
          title: 'Exosphere RCS Flight',
          summary: 'Thin upper atmosphere — attitude and thrust controlled by cold-gas RCS.',
        },
      };
    }
    if (regime === 'stratosphere-blend') {
      return {
        action: 'set',
        highlight: {
          kind: 'flight',
          tier: 'M6',
          title: 'Stratosphere Aero/RCS Blend',
          summary: 'Transition layer blending aerodynamic lift with reaction thrusters.',
        },
      };
    }
    if (regime === 'oneill-axial-lowg') {
      return {
        action: 'set',
        highlight: {
          kind: 'flight',
          tier: 'M6',
          title: "O'Neill Axial Low-G Corridor",
          summary:
            'Central cylinder flight zone with minimal spin gravity and gentle Coriolis drift.',
        },
      };
    }
    return null;
  }

  if (eventType === FIELD_GUIDE_SYSTEM_SPACE_EVENT) {
    const rawActive = readOwnBool(rec, 'active');
    const rawVisible = readOwnBool(rec, 'visible');
    const active =
      rawActive === true || rawVisible === true || (readOwnFinite(rec, 'altitudeKm') ?? 0) >= 40;
    if (!active) {
      if (rawActive === false || rawVisible === false) {
        return { action: 'clear', kind: 'space' };
      }
      return null;
    }
    const landmark =
      readOwnString(rec, 'landmark') ??
      readOwnString(rec, 'target') ??
      readOwnString(rec, 'phase') ??
      'Open Ring Orbital View';
    return {
      action: 'set',
      highlight: {
        kind: 'space',
        tier: 'M6',
        title: `System Space · ${formatSlug(landmark)}`,
        summary: 'Exterior orbital perspective active beyond the atmospheric rim.',
      },
    };
  }

  if (eventType === FIELD_GUIDE_EXPERIENCE_EVENT) {
    return parseWorldExperienceDiscovery(rawDetail);
  }

  if (eventType === FIELD_GUIDE_SPECIMEN_EVENT) {
    return parseRingSpecimenDiscovery(rawDetail);
  }

  return null;
}

const DISCOVERY_ORDER: Record<FieldGuideDiscoveryKind, number> = {
  fauna: 0,
  ecology: 1,
  transit: 2,
  experience: 3,
  specimen: 4,
  shelter: 5,
  salvage: 6,
  flight: 7,
  space: 8,
};

/** Applies a live discovery update cleanly in deterministic M3 -> M4 -> M5 -> M6 order. */
export function applyFieldGuideDiscoveryUpdate(
  current: readonly FieldGuideLiveHighlight[],
  update: FieldGuideDiscoveryUpdate,
): FieldGuideLiveHighlight[] {
  const targetKind = update.action === 'set' ? update.highlight.kind : update.kind;
  const next = current.filter((h) => h.kind !== targetKind);
  if (update.action === 'set') {
    next.push(update.highlight);
  }
  next.sort((a, b) => {
    const orderA = Object.hasOwn(DISCOVERY_ORDER, a.kind) ? DISCOVERY_ORDER[a.kind] : 99;
    const orderB = Object.hasOwn(DISCOVERY_ORDER, b.kind) ? DISCOVERY_ORDER[b.kind] : 99;
    return orderA - orderB;
  });
  return next;
}
