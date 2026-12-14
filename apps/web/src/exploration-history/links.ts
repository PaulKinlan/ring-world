// Canonical ring identity normalization, generator availability fallback, and safe
// `@arcward/address` link formatting/parsing for Exploration History (#5983).
import { formatAddress, parseAddress } from '@arcward/address';
import type { RingPos, RingSpec, WorldAddress } from '@arcward/core';
import { JOURNAL_GENERATOR_LABELS } from '../expedition-journal/model.ts';
import { addressFromView } from '../world.ts';
import type { HistoryContextMode, HistoryTravelTarget } from './types.ts';

const RING_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function sanitizeHistoryText(raw: unknown, maxLen = 128): string {
  if (typeof raw !== 'string') return '';
  let str = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if ((c >= 0 && c <= 0x1f) || (c >= 0x7f && c <= 0x9f)) {
      str += ' ';
    } else {
      str += raw[i];
    }
  }
  const cleaned = str.replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trimEnd() : cleaned;
}

export function slugifyRingName(name: string): string {
  const cleaned = sanitizeHistoryText(name, 80)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return 'amber-hollow';
  return RING_SLUG_RE.test(cleaned) ? cleaned : cleaned.slice(0, 64).replace(/-+$/g, '') || 'ring';
}

export function formatRingDisplayName(slugOrName: string): string {
  const cleaned = sanitizeHistoryText(slugOrName, 80);
  if (!cleaned) return 'Unnamed Ring';
  if (cleaned.includes(' ') || /[A-Z]/.test(cleaned)) return cleaned;
  return cleaned
    .split('-')
    .filter((w) => w.length > 0)
    .map((w) => `${w.charAt(0).toUpperCase()}${w.slice(1)}`)
    .join(' ');
}

export function extractGeneratorFromRingKey(ringKey: string): string {
  const safe = sanitizeHistoryText(ringKey, 160);
  const parts = safe.split(':');
  if (parts.length >= 3 && parts[0] && parts[0] !== 'undefined') {
    return parts[0];
  }
  return 'ring-v1';
}

export function extractSeedHintFromRingKey(ringKey: string): string {
  const safe = sanitizeHistoryText(ringKey, 160);
  const parts = safe.split(':');
  if (parts.length >= 3 && parts[1]) {
    return parts[1].slice(0, 8);
  }
  if (parts.length === 2 && parts[1]) {
    return parts[1].slice(0, 8);
  }
  return safe.slice(0, 8) || 'local';
}

export function makeRingIdentityId(ringKey: string, context: HistoryContextMode): string {
  const safeKey = sanitizeHistoryText(ringKey, 160) || 'ring-v1:local:0';
  return `${safeKey}::${context}`;
}

export function resolveGeneratorStatus(
  generatorIdRaw: unknown,
  knownGenerators: ReadonlySet<string> | null = null,
): {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly fallbackNote: string | null;
} {
  const raw = sanitizeHistoryText(generatorIdRaw, 80);
  const id = raw || 'ring-v1';
  const lower = id.toLowerCase();
  const known = knownGenerators
    ? knownGenerators.has(lower) || knownGenerators.has(id)
    : Object.hasOwn(JOURNAL_GENERATOR_LABELS, lower);

  if (known) {
    const curated = Object.hasOwn(JOURNAL_GENERATOR_LABELS, lower)
      ? JOURNAL_GENERATOR_LABELS[lower]
      : undefined;
    return {
      id,
      label: curated ?? formatRingDisplayName(id),
      available: true,
      fallbackNote: null,
    };
  }

  return {
    id,
    label: `Unavailable generator (${id})`,
    available: false,
    fallbackNote: `Generator "${id}" is unavailable in this build. Coordinates and records stay intact and open with fallback Classic Open Ring terrain.`,
  };
}

/** Validates and normalizes `/r/...` or `/w/...` paths, stripping unsafe schemes or host overrides. */
export function normalizeCanonicalPath(rawUrl: unknown): {
  readonly path: string | null;
  readonly ringSlug: string | null;
  readonly context: HistoryContextMode | null;
  readonly generatorId: string | null;
  readonly sectorCode: string | null;
} {
  const text = sanitizeHistoryText(rawUrl, 512);
  if (!text) {
    return { path: null, ringSlug: null, context: null, generatorId: null, sectorCode: null };
  }
  let candidate = text;
  if (text.startsWith('http://') || text.startsWith('https://')) {
    try {
      const url = new URL(text);
      candidate = `${url.pathname}${url.search}${url.hash}`;
    } catch {
      return { path: null, ringSlug: null, context: null, generatorId: null, sectorCode: null };
    }
  } else if (!candidate.startsWith('/') || candidate.startsWith('//')) {
    return { path: null, ringSlug: null, context: null, generatorId: null, sectorCode: null };
  }

  const parsed = parseAddress(candidate);
  if ('error' in parsed) {
    return { path: null, ringSlug: null, context: null, generatorId: null, sectorCode: null };
  }
  const addr = parsed;
  return {
    path: formatAddress(addr),
    ringSlug: addr.ring,
    context: addr.shared ? 'shared' : 'private',
    generatorId: typeof addr.gen === 'string' && addr.gen ? addr.gen : null,
    sectorCode: typeof addr.sector === 'string' && addr.sector ? addr.sector : null,
  };
}

/** Builds a canonical `/r/...` or `/w/...` link reusing `@arcward/address` (`formatAddress`). */
export function buildCanonicalHistoryLink(input: {
  readonly ringSlug: string;
  readonly context: HistoryContextMode;
  readonly generatorId?: string;
  readonly pos?: RingPos | null;
  readonly spec?: RingSpec | null;
  readonly rawUrl?: string | null;
  readonly look?: readonly [number, number];
}): string {
  if (input.rawUrl) {
    const normalized = normalizeCanonicalPath(input.rawUrl);
    if (normalized.path) return normalized.path;
  }

  const slug = slugifyRingName(input.ringSlug);
  const shared = input.context === 'shared';

  if (input.spec && input.pos) {
    try {
      const base: WorldAddress = {
        ring: slug,
        shared,
        ...(input.generatorId && input.generatorId !== 'ring-v1' ? { gen: input.generatorId } : {}),
        overrides: {},
        flags: [],
      };
      const addr = addressFromView(input.spec, base, {
        pos: input.pos,
        look: input.look ? [input.look[0], input.look[1]] : [0, 0],
        timeS: 0,
      });
      return formatAddress(addr);
    } catch {
      // Fall back to base address when spec/pos normalization fails.
    }
  }

  return formatAddress({
    ring: slug,
    ...(shared ? { shared: true } : {}),
    ...(input.generatorId && input.generatorId !== 'ring-v1' ? { gen: input.generatorId } : {}),
    overrides: {},
    flags: [],
  });
}

export function buildTravelTarget(input: {
  readonly label: string;
  readonly ringIdentityId: string;
  readonly ringKey: string;
  readonly ringSlug: string;
  readonly ringName: string;
  readonly context: HistoryContextMode;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly generatorAvailable: boolean;
  readonly canonicalUrl: string;
  readonly pos: RingPos | null;
  readonly sectorCode: string | null;
}): HistoryTravelTarget {
  const modeLabel = input.context === 'shared' ? 'Shared (/w/)' : 'Private (/r/)';
  const placePart = input.sectorCode ? `Sector ${input.sectorCode}` : 'Ring coordinates';
  const genWarning = input.generatorAvailable
    ? input.generatorLabel
    : `${input.generatorLabel} — opens with fallback terrain`;
  return {
    ...input,
    destinationSummary: `${input.label} · ${input.ringName} (${modeLabel}) · ${placePart} · ${genWarning}`,
  };
}
