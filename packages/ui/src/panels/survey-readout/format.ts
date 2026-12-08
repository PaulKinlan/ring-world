// Pure formatting for the survey readout panel (20, tasks `survey-pointer` and `ui-atlas-and-waypoints`).
import { featureName } from '@arcward/address';
import type { ArtificialSegmentFault, MaterialId, SurveyResult } from '@arcward/core';
import { formatLength } from '../../format.ts';
import { formatFeatureKind } from '../atlas/helpers.ts';

const ARTIFICIAL_FAULT_NAMES: Readonly<Record<ArtificialSegmentFault, string>> = {
  nominal: 'Nominal',
  brownout: 'Brownout',
  flicker: 'Flicker',
  dead: 'Dead Segment',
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

/** Human-readable surface material name for a MaterialId, with a safe fallback for future ids. */
export function formatMaterial(id: MaterialId): string {
  return MATERIAL_NAMES[id] ?? `Material #${id}`;
}

/** Human-readable target kind label (or `"Water (<kind>)"` when hitting water). */
export function formatSurveyKind(
  kind: SurveyResult['kind'],
  water?: SurveyResult['water'],
): string {
  if (kind === 'sky') return 'Sky';
  if (water) return `Water (${water.kind})`;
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
  if (result.kind === 'sky') {
    const art = result.artificial;
    if (art) {
      const distance = formatSurveyDistance(result.distanceM);
      const baseFault = ARTIFICIAL_FAULT_NAMES[art.fault] ?? art.fault;
      const faultLabel = art.repaired ? `${baseFault} (Repaired)` : baseFault;
      const title = `Relay Segment ${art.segmentNumber}/24`;
      const material = `${faultLabel} · ${art.conditionPct}% ring`;
      const parts = [`Survey (Light Spine): ${title}`, faultLabel, `${art.conditionPct}% ring`];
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

  const water = result.water;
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
  const feature = result.feature
    ? {
        name: featureName(result.feature.kind, result.feature.nameSeed),
        kindLabel: formatFeatureKind(result.feature.kind),
        isNew: !result.feature.discovered,
      }
    : undefined;

  const title = result.sector && result.sector.length > 0 ? result.sector : kindLabel;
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
