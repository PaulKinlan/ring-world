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
/** Maximum sanitized character length for dynamic labels extracted from live context events. */
export const MAX_PHOTO_STUDIO_CONTEXT_LABEL_CHARS = 64;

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
export function sanitizePhotoStudioContextLabel(
  v: unknown,
  maxLen: number = MAX_PHOTO_STUDIO_CONTEXT_LABEL_CHARS,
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
  maxLen: number = MAX_PHOTO_STUDIO_CONTEXT_LABEL_CHARS,
): string | null {
  return sanitizePhotoStudioContextLabel(readOwn(rec, key), maxLen);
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
    const boolEnclosed = readOwnBool(rec, 'enclosed');
    const rawFactor =
      readOwnFinite(rec, 'enclosureFactor') ??
      readOwnFinite(rec, 'enclosure') ??
      (boolEnclosed !== null ? (boolEnclosed ? 1 : 0) : null);
    const warm =
      (readOwnFinite(rec, 'hearthWarmth') ?? 0) >= 0.25 ||
      readOwnBool(rec, 'hearthActive') === true;
    if (rawFactor === null && !warm && boolEnclosed === null) return null;
    const enclosed = boolEnclosed === true || (rawFactor ?? 0) >= 0.4;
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
      readOwnString(rec, 'speciesName') ??
      readOwnString(rec, 'species') ??
      readOwnString(rec, 'speciesId') ??
      readOwnString(rec, 'label');
    const callKind = readOwnString(rec, 'callKind') ?? readOwnString(rec, 'vocalisation');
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
    const regime = (readOwnString(rec, 'regime') ?? '').toLowerCase();
    const rcsAuthority = readOwnFinite(rec, 'rcsAuthority') ?? 0;
    const handoffReady = readOwnBool(rec, 'orbitalHandoffReady') === true;
    const overWindow = readOwnBool(rec, 'overOptionBWindow') === true;
    const ceilingExceeded = readOwnBool(rec, 'ceilingExceeded') === true;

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
  live.sort((a, b) => {
    const orderA = Object.hasOwn(KIND_ORDER, a.kind) ? KIND_ORDER[a.kind] : 99;
    const orderB = Object.hasOwn(KIND_ORDER, b.kind) ? KIND_ORDER[b.kind] : 99;
    return orderA - orderB;
  });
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
