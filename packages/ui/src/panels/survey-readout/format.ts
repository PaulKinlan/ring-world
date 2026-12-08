// Pure formatting for the survey readout panel (20, task `survey-pointer`).
import type { MaterialId, SurveyResult } from '@arcward/core';
import { formatLength } from '../../format.ts';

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

/** Human-readable target kind label. */
export function formatSurveyKind(kind: SurveyResult['kind']): string {
  if (kind === 'ground') return 'Ground';
  if (kind === 'arch') return 'Arch';
  return 'Sky';
}

/** Formats a survey distance using sensible units (m, km, million km). */
export function formatSurveyDistance(distanceM: number | undefined): string | null {
  if (distanceM === undefined || !Number.isFinite(distanceM) || distanceM < 0) return null;
  return formatLength(distanceM);
}

export interface FormattedSurvey {
  /** Primary heading: sector name when hit, or "Open sky" for sky hits. */
  title: string;
  /** Target kind: Ground, Arch, or Sky. */
  kindLabel: string;
  /** Surface material name, or null when not applicable (e.g. open sky). */
  material: string | null;
  /** Distance string in m / km / million km, or null when not applicable. */
  distance: string | null;
  /** One-line summary suitable for screen-reader live announcements. */
  announcement: string;
}

/** Turns a `SurveyResult` from sim into display strings for the survey readout panel. */
export function formatSurveyReadout(result: SurveyResult): FormattedSurvey {
  const kindLabel = formatSurveyKind(result.kind);
  const material = result.material !== undefined ? formatMaterial(result.material) : null;
  const distance = formatSurveyDistance(result.distanceM);

  if (result.kind === 'sky') {
    return {
      title: 'Open sky',
      kindLabel,
      material: null,
      distance: null,
      announcement: 'Survey: Open sky',
    };
  }

  const title = result.sector && result.sector.length > 0 ? result.sector : kindLabel;
  const parts = [`Survey (${kindLabel}): ${title}`];
  if (material) parts.push(material);
  if (distance) parts.push(distance);
  return {
    title,
    kindLabel,
    material,
    distance,
    announcement: parts.join(', '),
  };
}
