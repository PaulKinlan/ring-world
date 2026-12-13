// Pure naturalist Field Guide entry formatters for Wave 40 Signature World Experiences (`#5678`)
// and ring-unique fauna morphology / alien flora lineage discoveries (`#5671`, `#5673`).
// Prototype-safe (`Object.hasOwn` only) and control-character sanitized — zero edits required in
// frozen `apps/web/src/field-guide/{boot,entries}.ts`.
import type { FieldGuideDiscoveryUpdate } from './live-discoveries.ts';

/** Maximum sanitized character length for dynamic experience/specimen labels. */
export const MAX_EXPERIENCE_LABEL_CHARS = 80;

export type ExperienceKindKey =
  | 'monolith-sanctuary'
  | 'biolum-bloom-valley'
  | 'tidal-mirror-basin'
  | 'geothermal-updraft-spire'
  | 'migration-corridor';

export interface ExperienceFieldGuideMeta {
  readonly kind: ExperienceKindKey;
  readonly shortTitle: string;
  readonly physicalNote: string;
  readonly cueDescription: string;
}

/** Naturalist catalog describing all 5 Wave 40 Signature World Experience archetypes. */
export const WORLD_EXPERIENCE_GUIDE_META: Readonly<
  Record<ExperienceKindKey, ExperienceFieldGuideMeta>
> = Object.freeze({
  'monolith-sanctuary': Object.freeze({
    kind: 'monolith-sanctuary',
    shortTitle: 'Resonant Monolith Sanctuary',
    physicalNote: 'Ancient Builder stonework resonant along fundamental structural harmonics.',
    cueDescription: 'Pale culture-tinted atmospheric light column & low-frequency harmonic hum.',
  }),
  'biolum-bloom-valley': Object.freeze({
    kind: 'biolum-bloom-valley',
    shortTitle: 'Dusk Bioluminescent Bloom Valley',
    physicalNote:
      'Sheltered basin of synchronized twilight-responsive native flora and pollinators.',
    cueDescription: 'Soft canopy mist luminescence emerging below 10° solar elevation.',
  }),
  'tidal-mirror-basin': Object.freeze({
    kind: 'tidal-mirror-basin',
    shortTitle: 'Tidal Mirror Salt Basin',
    physicalNote:
      'Flat evaporite basin with shallow mirror water exposing sunken Builder conduits.',
    cueDescription: 'Low-altitude horizon specular shimmer catching grazing archlight.',
  }),
  'geothermal-updraft-spire': Object.freeze({
    kind: 'geothermal-updraft-spire',
    shortTitle: 'Geothermal Updraft Spire',
    physicalNote: 'High-relief thermal column generating sustained convective lift for soaring.',
    cueDescription: 'Rising mineral vapour column ringed by high-altitude circling soarers.',
  }),
  'migration-corridor': Object.freeze({
    kind: 'migration-corridor',
    shortTitle: 'Seasonal Migration Corridor',
    physicalNote: 'Multi-kilometre cross-province transit artery linking seasonal feeding grounds.',
    cueDescription: 'Distant silhouette ribbon drifting slowly across the ridgeline.',
  }),
});

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function readOwn(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function sanitizeLabel(raw: unknown, maxLen = MAX_EXPERIENCE_LABEL_CHARS): string | null {
  if (typeof raw !== 'string') return null;
  let cleaned = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      cleaned += ' ';
    } else {
      cleaned += raw[i];
    }
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) return null;
  return normalized.length > maxLen ? normalized.slice(0, maxLen).trimEnd() : normalized;
}

function readOwnString(rec: Record<string, unknown>, key: string, maxLen?: number): string | null {
  return sanitizeLabel(readOwn(rec, key), maxLen);
}

function readOwnFinite(rec: Record<string, unknown>, key: string): number | null {
  const v = readOwn(rec, key);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function formatSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join(' ');
}

function sanitizeSharePath(raw: string | null): string | null {
  if (!raw) return null;
  if (!raw.startsWith('/r/')) return null;
  return /^\/r\/[a-z0-9-]+(?:\?s=-?\d+&u=-?\d+)?$/i.test(raw) ? raw : null;
}

/**
 * Parses an `'arcward:world-experience'` CustomEvent payload into a concise Field Guide highlight
 * containing its naturalist title, ecological/Builder context, and shareable `/r/` location tag.
 */
export function parseWorldExperienceDiscovery(
  rawDetail: unknown,
): FieldGuideDiscoveryUpdate | null {
  const rec = asRecord(rawDetail);
  if (!rec) return null;

  const rawKind = readOwnString(rec, 'kind', 40);
  if (!rawKind || !Object.hasOwn(WORLD_EXPERIENCE_GUIDE_META, rawKind)) {
    return null;
  }
  const meta = WORLD_EXPERIENCE_GUIDE_META[rawKind as ExperienceKindKey];
  const province = readOwnString(rec, 'provinceStyleId', 40);
  const customLabel = readOwnString(rec, 'label', 64);
  const sharePath = sanitizeSharePath(readOwnString(rec, 'sharePath', 80));
  const builderStyle = readOwnString(rec, 'builderStyleFamily', 24);
  const updraftMps = readOwnFinite(rec, 'updraftMps');
  const corridorKm = readOwnFinite(rec, 'corridorLengthKm');
  const peakWindow = readOwnString(rec, 'peakWindow', 24);

  let conceptsNote = '';
  const rawConcepts = readOwn(rec, 'inscriptionConcepts');
  if (Array.isArray(rawConcepts) && rawConcepts.length > 0) {
    const cleanConcepts: string[] = [];
    for (let i = 0; i < Math.min(3, rawConcepts.length); i++) {
      const c = sanitizeLabel(rawConcepts[i], 20);
      if (c) cleanConcepts.push(c);
    }
    if (cleanConcepts.length > 0) {
      conceptsNote = ` Glyphs: ${cleanConcepts.join(' · ')}.`;
    }
  }

  const title = customLabel
    ? `Discovery · ${customLabel}`
    : province
      ? `${meta.shortTitle} · ${formatSlug(province)}`
      : meta.shortTitle;

  const extras: string[] = [];
  if (rawKind === 'monolith-sanctuary' && builderStyle) {
    extras.push(`${formatSlug(builderStyle)} stonework`);
  }
  if (rawKind === 'geothermal-updraft-spire' && updraftMps !== null && updraftMps > 0) {
    extras.push(`+${updraftMps.toFixed(1)} m/s lift`);
  }
  if (rawKind === 'migration-corridor' && corridorKm !== null && corridorKm > 0) {
    extras.push(`${corridorKm.toFixed(1)} km route`);
  }
  if (rawKind === 'biolum-bloom-valley' && peakWindow) {
    extras.push(`peak: ${formatSlug(peakWindow)}`);
  }
  if (sharePath) {
    extras.push(sharePath);
  }

  const detailSuffix = extras.length > 0 ? ` (${extras.join(' · ')})` : '';
  return {
    action: 'set',
    highlight: {
      kind: 'experience',
      tier: 'M4',
      title,
      summary: `${meta.physicalNote}${conceptsNote}${detailSuffix}`,
    },
  };
}

/**
 * Parses an `'arcward:ring-specimen'` CustomEvent payload logging ring-unique fauna morphology
 * (`#5671`), alien flora lineages (`#5673`), or mutated province anomalies into the Field Guide.
 */
export function parseRingSpecimenDiscovery(rawDetail: unknown): FieldGuideDiscoveryUpdate | null {
  const rec = asRecord(rawDetail);
  if (!rec) return null;

  const category = readOwnString(rec, 'category', 32);
  const name = readOwnString(rec, 'name', 56);
  const archetype = readOwnString(rec, 'archetype', 40);
  const traitsSummary = readOwnString(rec, 'traitsSummary', 120);
  if (!category || !name || !archetype) return null;

  const gravityG = readOwnFinite(rec, 'gravityG');
  const starClass = readOwnString(rec, 'starClass', 24);
  const sharePath = sanitizeSharePath(readOwnString(rec, 'sharePath', 80));

  let prefix: string;
  if (category === 'fauna-morphology') {
    prefix = 'Ring Fauna';
  } else if (category === 'flora-lineage') {
    prefix = 'Alien Flora';
  } else if (category === 'province-anomaly') {
    prefix = 'Province Anomaly';
  } else {
    return null;
  }

  const envParts: string[] = [formatSlug(archetype)];
  if (gravityG !== null && gravityG > 0) {
    envParts.push(`${gravityG.toFixed(2)} g`);
  }
  if (starClass) {
    envParts.push(`${formatSlug(starClass)} star`);
  }
  if (sharePath) {
    envParts.push(sharePath);
  }

  const summary = traitsSummary
    ? `${traitsSummary} (${envParts.join(' · ')}).`
    : `Cataloged ring-native specimen (${envParts.join(' · ')}).`;

  return {
    action: 'set',
    highlight: {
      kind: 'specimen',
      tier: 'M4',
      title: `${prefix} · ${name}`,
      summary,
    },
  };
}
