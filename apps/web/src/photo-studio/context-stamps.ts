// Pure, zero-DOM M3/M5/M6 passive context-stamp parsers & O'Neill Option B strip badge helpers
// for `?flags=photo-studio` (v5).
import type { RingPos, RingSpec } from '@arcward/core';
import { resolvePhotoStudioBandPairs, resolvePhotoStudioStripLabel } from './model.ts';

export const PHOTO_STUDIO_SHELTER_EVENT = 'arcward:building-enclosure';
export const PHOTO_STUDIO_FAUNA_EVENT = 'arcward:fauna-call';
export const PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';

export const PHOTO_STUDIO_CONTEXT_EVENTS = [
  PHOTO_STUDIO_SHELTER_EVENT,
  PHOTO_STUDIO_FAUNA_EVENT,
  PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT,
] as const;

/** Transient wildlife calls stay stamped for 30 s so postcards reflect fresh local sightings. */
export const PHOTO_STUDIO_FAUNA_TTL_MS = 30_000;

export type PhotoStudioContextKind = 'shelter' | 'fauna' | 'flight';

export interface PhotoStudioContextTag {
  readonly kind: PhotoStudioContextKind;
  readonly badge: string;
  readonly receivedAtMs: number;
  readonly expiresAtMs: number | null;
}

export type PhotoStudioContextUpdate =
  | { readonly action: 'set'; readonly tag: PhotoStudioContextTag }
  | { readonly action: 'clear'; readonly kind: PhotoStudioContextKind };

export interface OptionBStripBadgeInfo {
  readonly kind: 'land' | 'window';
  readonly label: string;
  readonly stripLabel: string;
}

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
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Parses passive M3/M5/M6 DOM events (`arcward:building-enclosure`, `arcward:fauna-call`,
 * `arcward:craft-flight-envelope`) into a structured context-stamp update (or `null` if invalid).
 */
export function parsePhotoStudioContextEvent(
  eventType: string,
  rawDetail: unknown,
  nowMs: number,
): PhotoStudioContextUpdate | null {
  const rec = asRecord(rawDetail);
  if (!rec) return null;
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;

  if (eventType === PHOTO_STUDIO_SHELTER_EVENT) {
    const rawFactor =
      readFinite(rec.enclosureFactor) ??
      readFinite(rec.enclosure) ??
      (typeof rec.enclosed === 'boolean' ? (rec.enclosed ? 1 : 0) : null);
    const warm = (readFinite(rec.hearthWarmth) ?? 0) >= 0.25 || rec.hearthActive === true;
    if (rawFactor === null && !warm && typeof rec.enclosed !== 'boolean') return null;
    const enclosed = rec.enclosed === true || (rawFactor ?? 0) >= 0.4;
    if (!enclosed && !warm) {
      return { action: 'clear', kind: 'shelter' };
    }
    return {
      action: 'set',
      tag: {
        kind: 'shelter',
        badge: warm ? 'Hearth Shelter' : 'Sheltered',
        receivedAtMs: safeNow,
        expiresAtMs: null,
      },
    };
  }

  if (eventType === PHOTO_STUDIO_FAUNA_EVENT) {
    const rawSpecies =
      readString(rec.speciesName) ??
      readString(rec.species) ??
      readString(rec.speciesId) ??
      readString(rec.label);
    const callKind = readString(rec.callKind) ?? readString(rec.vocalisation);
    if (!rawSpecies && !callKind) return null;
    const speciesLabel = rawSpecies ? formatSlug(rawSpecies) : 'Wildlife';
    return {
      action: 'set',
      tag: {
        kind: 'fauna',
        badge: `Fauna: ${speciesLabel}`,
        receivedAtMs: safeNow,
        expiresAtMs: safeNow + PHOTO_STUDIO_FAUNA_TTL_MS,
      },
    };
  }

  if (eventType === PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT) {
    const regime = (readString(rec.regime) ?? '').toLowerCase();
    const rcsAuthority = readFinite(rec.rcsAuthority) ?? 0;
    const handoffReady = rec.orbitalHandoffReady === true;
    const overWindow = rec.overOptionBWindow === true;
    const ceilingExceeded = rec.ceilingExceeded === true;

    let badge: string | null = null;
    if (handoffReady || regime === 'orbital-handoff' || regime === 'orbital') {
      badge = 'Orbital Handoff';
    } else if (ceilingExceeded) {
      badge = 'Axis Ceiling';
    } else if (overWindow) {
      badge = 'Over Glass Bay';
    } else if (regime === 'exosphere-rcs' || regime === 'rcs' || rcsAuthority >= 0.5) {
      badge = 'RCS Exosphere';
    } else if (regime === 'oneill-axial-lowg') {
      badge = 'Axial Low-G';
    } else if (
      regime === 'stratosphere-blend' ||
      regime === 'aero-rcs-blend' ||
      regime === 'blend'
    ) {
      badge = 'Aero/RCS Blend';
    } else if (
      regime === 'surface-aero' ||
      regime === 'aero' ||
      regime === 'aero-lift' ||
      regime === 'normal'
    ) {
      return { action: 'clear', kind: 'flight' };
    } else {
      return null;
    }

    return {
      action: 'set',
      tag: {
        kind: 'flight',
        badge,
        receivedAtMs: safeNow,
        expiresAtMs: null,
      },
    };
  }

  return null;
}

/** Removes expired transient context tags (`expiresAtMs !== null && nowMs >= expiresAtMs`). */
export function prunePhotoStudioContextTags(
  tags: readonly PhotoStudioContextTag[],
  nowMs: number,
): PhotoStudioContextTag[] {
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  return tags.filter((t) => t.expiresAtMs === null || safeNow < t.expiresAtMs);
}

const KIND_ORDER: Record<PhotoStudioContextKind, number> = {
  shelter: 0,
  fauna: 1,
  flight: 2,
};

/** Applies a parsed context-stamp update cleanly in deterministic `shelter -> fauna -> flight` order. */
export function applyPhotoStudioContextUpdate(
  tags: readonly PhotoStudioContextTag[],
  update: PhotoStudioContextUpdate,
  nowMs: number,
): PhotoStudioContextTag[] {
  const targetKind = update.action === 'set' ? update.tag.kind : update.kind;
  const live = prunePhotoStudioContextTags(tags, nowMs).filter((t) => t.kind !== targetKind);
  if (update.action === 'set') {
    live.push(update.tag);
  }
  live.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  return live;
}

/**
 * Resolves a dedicated O'Neill Option B (`3L+3W`, even `bands: 6` or odd `bands: 3`) Land vs Glass
 * strip badge for the studio panel; returns `null` for Open Ringworlds & Option A cylinders.
 */
export function resolveOptionBStripBadge(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: RingPos | null | undefined,
): OptionBStripBadgeInfo | null {
  const pairs = resolvePhotoStudioBandPairs(spec);
  if (pairs <= 0) return null;
  const stripLabel = resolvePhotoStudioStripLabel(spec, pos);
  if (!stripLabel) return null;
  const kind: 'land' | 'window' = stripLabel.startsWith('Window') ? 'window' : 'land';
  const gridTag = `${pairs}L+${pairs}W`;
  const shortLabel = kind === 'window' ? `Glass Bay (${gridTag})` : `Land Strip (${gridTag})`;
  return {
    kind,
    label: shortLabel,
    stripLabel,
  };
}

/** Formats ordered active context badge strings for stamps & shot cards. */
export function getPhotoStudioContextBadges(tags: readonly PhotoStudioContextTag[]): string[] {
  return tags.map((t) => t.badge);
}
