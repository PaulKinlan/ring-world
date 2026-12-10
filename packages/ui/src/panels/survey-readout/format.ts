// Pure formatting for the survey readout panel (20, tasks `survey-pointer` and `ui-atlas-and-waypoints`).
import { featureName } from '@arcward/address';
import type { ArtificialSegmentFault, MaterialId, SurveyResult } from '@arcward/core';
import { formatLength } from '../../format.ts';
import { formatFeatureKind } from '../atlas/helpers.ts';

/** Maximum display length for sanitized survey text fields (sector, fault, water kind). */
export const MAX_SURVEY_TEXT_LEN = 128;

const ARTIFICIAL_FAULT_NAMES: Readonly<Record<ArtificialSegmentFault, string>> = {
  nominal: 'Nominal',
  brownout: 'Brownout',
  flicker: 'Flicker',
  dead: 'Dead Segment',
};

const WATER_KIND_NAMES: Readonly<Record<string, string>> = {
  stream: 'stream',
  river: 'river',
  lake: 'lake',
  sea: 'sea',
};

/** M1 material labels matching `@arcward/content` `materials/*.json` ids 0..5. */
const MATERIAL_NAMES: Readonly<Record<number, string>> = {
  0: 'Water',
  1: 'Sand',
  2: 'Grass',
  3: 'Rock',
  4: 'Snow',
  5: 'Foundation',
};

function sanitizeSurveyText(value: unknown, maxLen = MAX_SURVEY_TEXT_LEN): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  let out = '';
  let prevSpace = true;
  for (let i = 0; i < value.length && out.length < maxLen; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20) {
      if (!prevSpace) {
        out += ' ';
        prevSpace = true;
      }
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += value.charAt(i);
    prevSpace = false;
  }
  return out.trim();
}

/** Human-readable surface material name for a MaterialId, with a safe fallback for future ids. */
export function formatMaterial(id: MaterialId): string {
  if (typeof id !== 'number' || !Number.isFinite(id)) return 'Unknown';
  if (Object.hasOwn(MATERIAL_NAMES, id)) {
    const known = MATERIAL_NAMES[id];
    if (known !== undefined) return known;
  }
  return `Material #${id}`;
}

/** Human-readable target kind label (or `"Water (<kind>)"` when hitting water). */
export function formatSurveyKind(
  kind: SurveyResult['kind'],
  water?: SurveyResult['water'],
): string {
  if (kind === 'sky') return 'Sky';
  if (water && typeof water === 'object') {
    const rawKind = typeof water.kind === 'string' ? water.kind : '';
    const waterKind = Object.hasOwn(WATER_KIND_NAMES, rawKind)
      ? WATER_KIND_NAMES[rawKind]
      : sanitizeSurveyText(rawKind, 32);
    return waterKind ? `Water (${waterKind})` : 'Water';
  }
  if (kind === 'ground') return 'Ground';
  return 'Arch';
}

/** Formats a survey distance using sensible units (m, km, million km). */
export function formatSurveyDistance(distanceM: number | undefined): string | null {
  if (distanceM === undefined || !Number.isFinite(distanceM) || distanceM < 0) return null;
  return formatLength(distanceM === 0 ? 0 : distanceM);
}

export interface FormattedSurveyFeature {
  /** Deterministic generated display name from `@arcward/address`. */
  name: string;
  /** Human-readable landform/viewpoint kind label. */
  kindLabel: string;
  /** True until the feature has been recorded in the player's atlas. */
  isNew: boolean;
}

export interface FormattedSurvey {
  /** Primary heading: sector name when hit, or "Open sky" for sky hits. */
  title: string;
  /** Present when the survey ray snapped to a notable feature (20). */
  feature?: FormattedSurveyFeature;
  /** Target kind: Ground, Arch, Sky, or Water (<kind>). */
  kindLabel: string;
  /** Surface material name, or null when not applicable (e.g. open sky). */
  material: string | null;
  /** Water depth string in m / km, or null when not hitting water or depth is invalid. */
  depth: string | null;
  /** Distance string in m / km / million km, or null when not applicable. */
  distance: string | null;
  /** One-line summary suitable for screen-reader live announcements. */
  announcement: string;
}

/** Turns a `SurveyResult` from sim into display strings for the survey readout panel. */
export function formatSurveyReadout(result: SurveyResult): FormattedSurvey {
  if (!result || typeof result !== 'object' || result.kind === 'sky') {
    const art = result && typeof result === 'object' ? result.artificial : undefined;
    if (art && typeof art === 'object') {
      const distance = formatSurveyDistance(result.distanceM);
      const rawFault = typeof art.fault === 'string' ? art.fault : '';
      const baseFault = Object.hasOwn(ARTIFICIAL_FAULT_NAMES, rawFault)
        ? ARTIFICIAL_FAULT_NAMES[rawFault as ArtificialSegmentFault]
        : sanitizeSurveyText(rawFault) || 'Unknown';
      const faultLabel = art.repaired ? `${baseFault} (Repaired)` : baseFault;
      const segText =
        typeof art.segmentNumber === 'number' &&
        Number.isFinite(art.segmentNumber) &&
        art.segmentNumber > 0
          ? String(Math.round(art.segmentNumber))
          : '?';
      const title = `Relay Segment ${segText}/24`;
      const condPct =
        typeof art.conditionPct === 'number' && Number.isFinite(art.conditionPct)
          ? Math.max(0, Math.min(100, Math.round(art.conditionPct)))
          : null;
      const condText = condPct !== null ? `${condPct}% ring` : null;
      const material = condText ? `${faultLabel} · ${condText}` : faultLabel;
      const parts = [`Survey (Light Spine): ${title}`, faultLabel];
      if (condText) parts.push(condText);
      if (distance) parts.push(distance);
      return {
        title,
        kindLabel: 'Light Spine',
        material,
        depth: null,
        distance,
        announcement: parts.join(', '),
      };
    }
    return {
      title: 'Open sky',
      kindLabel: 'Sky',
      material: null,
      depth: null,
      distance: null,
      announcement: 'Survey: Open sky',
    };
  }

  const water = result.water && typeof result.water === 'object' ? result.water : undefined;
  const kindLabel = formatSurveyKind(result.kind, water);
  const material = water
    ? 'Water'
    : result.material !== undefined
      ? formatMaterial(result.material)
      : null;
  const depth = water ? formatSurveyDistance(water.depthM) : null;
  const distance = formatSurveyDistance(result.distanceM);

  // `sim-atlas` sets `discovered = !outcome.isNew` on the survey message itself, so trusting
  // that flag keeps "New" visible even when the companion `atlas` snapshot arrives in the same batch.
  const feature =
    result.feature && typeof result.feature === 'object'
      ? {
          name: featureName(
            result.feature.kind,
            typeof result.feature.nameSeed === 'number' && Number.isFinite(result.feature.nameSeed)
              ? result.feature.nameSeed
              : 0,
          ),
          kindLabel: formatFeatureKind(result.feature.kind),
          isNew: !result.feature.discovered,
        }
      : undefined;

  const cleanSector = sanitizeSurveyText(result.sector);
  const title = cleanSector.length > 0 ? cleanSector : kindLabel;
  const parts: string[] = [];
  if (feature) {
    parts.push(
      `Survey: ${feature.name}, ${feature.kindLabel}${feature.isNew ? ', new' : ''} (${kindLabel}: ${title})`,
    );
  } else {
    parts.push(`Survey (${kindLabel}): ${title}`);
  }
  if (material) parts.push(material);
  if (depth) parts.push(`depth ${depth}`);
  if (distance) parts.push(distance);
  const formatted: FormattedSurvey = {
    title,
    kindLabel,
    material,
    depth,
    distance,
    announcement: parts.join(', '),
  };
  if (feature) formatted.feature = feature;
  return formatted;
}
