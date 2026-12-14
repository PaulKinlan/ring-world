// Ring-name moderation and Open Graph / Twitter Card metadata builder (#175).
// Enforces docs/design/22-multiplayer.md ("Names in links"): arbitrary user-typed ring names
// never leak into public og:title, og:description, og:image:alt, or rendered card bytes.
import {
  dayNumber,
  dayOf,
  decodeSector,
  formatAddress,
  normaliseRingName,
  parseAddress,
  ringOfTheDay,
} from '@arcward/address';
import type {
  KnownRingClass,
  KnownStarClass,
  Rgb,
  RingClass,
  RingOverrides,
  WorldAddress,
} from '@arcward/core';

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

interface PreviewRingProfile {
  readonly radiusM: number;
  readonly widthM: number;
  readonly gravityG: number;
  readonly starClass: KnownStarClass;
  readonly atmosphereDensity: number;
}

const STAR_COLORS: Readonly<Record<KnownStarClass, Rgb>> = {
  yellow: [1.0, 0.882, 0.828],
  orange: [1.0, 0.732, 0.503],
  red: [1.0, 0.522, 0.195],
  white: [0.829, 0.842, 1.0],
  binary: [1.0, 0.901, 0.876],
};

// Reference class geometry & atmospheric baselines (docs/design/01-physics-and-scale.md), keeping
// the Worker free of @arcward/content's Vite-only import.meta.glob and @arcward/detmath (#878).
const CLASS_PROFILES: Readonly<Record<KnownRingClass, PreviewRingProfile>> = {
  great: {
    radiusM: 1.53e11,
    widthM: 1.6e9,
    gravityG: 1,
    starClass: 'yellow',
    atmosphereDensity: 1.0,
  },
  tuned: {
    radiusM: 1.0e8,
    widthM: 2.0e7,
    gravityG: 1,
    starClass: 'yellow',
    atmosphereDensity: 1.0,
  },
  small: {
    radiusM: 5.0e6,
    widthM: 3.2e5,
    gravityG: 1,
    starClass: 'yellow',
    atmosphereDensity: 0.92,
  },
  orbital: {
    radiusM: 1.86e9,
    widthM: 6.0e6,
    gravityG: 1,
    starClass: 'orange',
    atmosphereDensity: 1.02,
  },
  bishop: {
    radiusM: 1.0e6,
    widthM: 5.0e5,
    gravityG: 1,
    starClass: 'white',
    atmosphereDensity: 0.85,
  },
};

interface PreviewRingSpec {
  readonly seed: number;
  readonly ringClass: RingClass;
  readonly radiusM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly oceanFraction: number;
  readonly starColorRGB: Rgb;
  readonly atmosphereDensity: number;
}

const ONSETS = 'bdfghklmnprstvz';
const VOWELS = 'aeiou';
const CODAS = 'nrls';

const CURATED_RING_NAMES = new Set([
  'amber-hollow',
  'bishop-vista',
  'quiet-band',
  'island-three',
  'island-three-banded',
  'heavens-river',
]);

// Compact deterministic safety blocklist applied to normalized ring names (22-multiplayer.md).
const BLOCKED_TERMS = [
  'anal',
  'anus',
  'arse',
  'ass',
  'bitch',
  'cock',
  'cunt',
  'damn',
  'dick',
  'dildo',
  'fag',
  'fuck',
  'jizz',
  'kike',
  'nazi',
  'nigg',
  'penis',
  'piss',
  'porn',
  'prick',
  'pussy',
  'rape',
  'script',
  'sex',
  'shit',
  'slut',
  'twat',
  'vagina',
  'whore',
];

const RING_CLASS_LABELS: Readonly<Record<KnownRingClass, string>> = {
  great: 'Great Ring',
  tuned: 'Tuned Ring',
  small: 'Small Ring',
  orbital: 'Orbital Ring',
  bishop: 'Bishop Ring',
};

/** Normalizes any untrusted ring-class query string to the closed `KnownRingClass` allowlist. */
export function normalizePreviewRingClass(raw: string | null | undefined): KnownRingClass {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (Object.hasOwn(RING_CLASS_LABELS, key)) return key as KnownRingClass;
  return 'tuned';
}

export type OgStaticVariant =
  | 'home'
  | 'world-small'
  | 'world-tuned'
  | 'world-bishop'
  | 'world-orbital'
  | 'world-great'
  | 'world-island-three'
  | 'world-island-three-banded'
  | 'world-topopolis'
  | 'world-dusk';

export interface OgCardMeta {
  readonly title: string;
  readonly description: string;
  readonly canonicalUrl: string;
  readonly imagePath: `/og/${OgStaticVariant}.jpg`;
  readonly imageUrl: string;
  readonly imageType: 'image/jpeg' | 'image/png';
  readonly imageAlt: string;
  readonly imageWidth: typeof CARD_WIDTH;
  readonly imageHeight: typeof CARD_HEIGHT;
  readonly fallbackImageUrl: string;
  readonly fallbackImageType: 'image/png';
  readonly worldMode: 'Home' | 'Untouched ring' | 'Shared world';
  readonly verifiedName: string | null;
}

function containsBlockedTerm(normalisedRing: string): boolean {
  const collapsed = normalisedRing.replace(/-/g, '');
  const segments = normalisedRing.split('-');
  for (const term of BLOCKED_TERMS) {
    if (collapsed.includes(term) || segments.some((s) => s.includes(term))) {
      return true;
    }
  }
  return false;
}

function isGeneratedSyllableWord(word: string): boolean {
  let k = 0;
  let syllables = 0;
  while (k < word.length) {
    const o = word[k];
    const v = word[k + 1];
    if (!o || !v || !ONSETS.includes(o) || !VOWELS.includes(v)) return false;
    k += 2;
    const next = word[k];
    const after = word[k + 1];
    if (next !== undefined && (after === undefined || !VOWELS.includes(after))) {
      if (!CODAS.includes(next)) return false;
      k += 1;
    }
    syllables += 1;
    if (syllables > 3) return false;
  }
  return syllables >= 2 && syllables <= 3;
}

/**
 * Returns `true` only for curated reference ring names or valid `@arcward/address` generated
 * syllable names that pass the deterministic blocklist (`docs/design/22-multiplayer.md`).
 */
export function isVerifiedPreviewRingName(normalisedRing: string): boolean {
  if (typeof normalisedRing !== 'string' || !normalisedRing || normalisedRing.length > 64) {
    return false;
  }
  if (containsBlockedTerm(normalisedRing)) return false;
  if (CURATED_RING_NAMES.has(normalisedRing)) return true;
  const words = normalisedRing.split('-');
  if (words.length < 2 || words.length > 3) return false;
  return words.every((w) => w.length >= 4 && isGeneratedSyllableWord(w));
}

function formatRingClass(ringClass: RingClass): string {
  return RING_CLASS_LABELS[normalizePreviewRingClass(ringClass)];
}

function formatCircumference(circumferenceM: number): string {
  const km = Number.isFinite(circumferenceM) ? Math.max(1, Math.round(circumferenceM / 1000)) : 1;
  return `${km.toLocaleString('en-US')} km circumference`;
}

function formatClock(t: number | undefined): string {
  if (t === undefined || !Number.isFinite(t)) return '';
  const wrapped = ((t % 1) + 1) % 1;
  const totalMinutes = Math.floor(wrapped * 24 * 60) % (24 * 60);
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function rgbToHex6(rgb: readonly [number, number, number]): string {
  const toByte = (v: number) => {
    const clamped = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.8;
    return Math.round(clamped ** (1 / 2.2) * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `${toByte(rgb[0])}${toByte(rgb[1])}${toByte(rgb[2])}`;
}

function fnv1a32Num(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function fnv1a32(input: string): string {
  return fnv1a32Num(input).toString(16).padStart(8, '0');
}

function resolvePreviewRingSpec(
  name: string,
  overrides: RingOverrides,
  special: SpecialHabitatKind | null = null,
): PreviewRingSpec {
  const seed = fnv1a32Num(name || 'amber-hollow');
  const ringClass: KnownRingClass = normalizePreviewRingClass(overrides.ringClass);
  const base = CLASS_PROFILES[ringClass];
  const defaultRadiusM =
    special === 'topopolis'
      ? 88_658.22
      : special === 'island-three' || special === 'island-three-banded'
        ? 3_259.5
        : base.radiusM;
  const defaultWidthM =
    special === 'topopolis'
      ? 500_000
      : special === 'island-three' || special === 'island-three-banded'
        ? 32_000
        : base.widthM;
  const defaultGravityG = special === 'topopolis' ? 0.86 : base.gravityG;
  const rawRadiusM =
    typeof overrides.radiusM === 'number' &&
    Number.isFinite(overrides.radiusM) &&
    overrides.radiusM > 0
      ? overrides.radiusM
      : overrides.ringClass
        ? base.radiusM
        : defaultRadiusM;
  const radiusM = Number.isFinite(2 * Math.PI * rawRadiusM) ? rawRadiusM : base.radiusM;
  const widthM =
    typeof overrides.widthM === 'number' &&
    Number.isFinite(overrides.widthM) &&
    overrides.widthM > 0
      ? overrides.widthM
      : overrides.ringClass
        ? base.widthM
        : defaultWidthM;
  const gravityG =
    typeof overrides.gravityG === 'number' &&
    Number.isFinite(overrides.gravityG) &&
    overrides.gravityG > 0
      ? overrides.gravityG
      : defaultGravityG;
  const starClass =
    typeof overrides.starClass === 'string'
      ? (overrides.starClass as KnownStarClass)
      : base.starClass;
  const starColorRGB = Object.hasOwn(STAR_COLORS, starClass)
    ? STAR_COLORS[starClass]
    : STAR_COLORS[base.starClass];
  const oceanFraction =
    typeof overrides.oceanFraction === 'number' && Number.isFinite(overrides.oceanFraction)
      ? Math.max(0, Math.min(1, overrides.oceanFraction))
      : 0.25 + ((seed & 0xff) / 255) * 0.4;
  return {
    seed,
    ringClass,
    radiusM,
    widthM,
    circumferenceM: 2 * Math.PI * radiusM,
    gravityG,
    oceanFraction,
    starColorRGB,
    atmosphereDensity: base.atmosphereDensity,
  };
}

function describeSkyPhase(t: number | undefined): string {
  if (t === undefined || !Number.isFinite(t)) return 'daylight';
  const wrapped = ((t % 1) + 1) % 1;
  if (wrapped < 0.18 || wrapped > 0.82) return 'starlit night';
  if (wrapped < 0.3 || wrapped > 0.7) return 'twilight';
  return 'daylight';
}

function safeParseWorldUrl(url: URL): {
  address: WorldAddress | null;
  shared: boolean;
  ringNorm: string;
  overrides: RingOverrides;
} {
  const shared = url.pathname.startsWith('/w/');
  const candidatePath = shared ? url.pathname.replace(/^\/w\//, '/r/') : url.pathname;
  const parsed = parseAddress(`${candidatePath}${url.search}`);
  if (!('error' in parsed)) {
    return {
      address: { ...parsed, flags: [] },
      shared,
      ringNorm: parsed.ring,
      overrides: parsed.overrides,
    };
  }

  // Fallback for valid prefix paths like `/w/<ring>/1,2` or `/r/<ring>/deep`: extract only
  // safe ring/query overrides without reflecting unverified raw path segments.
  const segs = url.pathname.replace(/^\/+|\/+$/g, '').split('/');
  let decodedRing = '';
  try {
    decodedRing = decodeURIComponent(segs[1] ?? '');
  } catch {
    decodedRing = '';
  }
  const ringNorm = normaliseRingName(decodedRing);
  const cleanProbe = parseAddress(
    `/r/${encodeURIComponent(ringNorm || 'amber-hollow')}${url.search}`,
  );
  const overrides = 'error' in cleanProbe ? {} : cleanProbe.overrides;
  const tFallback = 'error' in cleanProbe ? undefined : cleanProbe.t;
  return {
    address: ringNorm
      ? {
          ring: ringNorm,
          overrides,
          flags: [],
          ...(tFallback !== undefined ? { t: tFallback } : {}),
        }
      : null,
    shared,
    ringNorm,
    overrides,
  };
}

function buildCardImageUrl(
  origin: string,
  spec: PreviewRingSpec,
  t: number | undefined,
  verifiedName: string | null,
): string {
  const wrappedT = t !== undefined && Number.isFinite(t) ? ((t % 1) + 1) % 1 : 0.5;
  const q = new URLSearchParams({
    c: spec.ringClass.replace(/[^a-z0-9-]/gi, '').slice(0, 24) || 'tuned',
    t: wrappedT.toFixed(2),
    rad: String(Math.max(1, Math.round(spec.radiusM / 1000))),
    w: String(Math.max(1, Math.round(spec.widthM / 1000))),
    star: rgbToHex6(spec.starColorRGB),
    atmo: Math.max(0, Math.min(2, spec.atmosphereDensity)).toFixed(2),
    ocean: Math.max(0, Math.min(1, spec.oceanFraction)).toFixed(2),
    seed: fnv1a32(String(spec.seed)),
  });
  if (verifiedName) q.set('v', verifiedName);
  return `${origin}/_/og/card.png?${q.toString()}`;
}

type SpecialHabitatKind = 'topopolis' | 'island-three-banded' | 'island-three';

function resolveSpecialHabitat(
  ringNorm: string,
  searchParams: URLSearchParams,
  overrides: RingOverrides,
): SpecialHabitatKind | null {
  const gen = (searchParams.get('gen') ?? '').trim().toLowerCase();
  const cyl = (searchParams.get('cylinder') ?? '').trim().toLowerCase();
  if (
    gen === 'topopolis-v1' ||
    cyl === 'heavens-river' ||
    cyl === 'topopolis' ||
    ringNorm === 'heavens-river' ||
    ringNorm === 'topopolis'
  ) {
    return 'topopolis';
  }
  if (
    gen === 'oneill-banded-v1' ||
    cyl === 'island-three-banded' ||
    (overrides.ends === 'caps' && typeof overrides.bands === 'number' && overrides.bands >= 2) ||
    ringNorm === 'island-three-banded'
  ) {
    return 'island-three-banded';
  }
  if (
    gen === 'oneill-habitat-v1' ||
    cyl === 'island-three' ||
    overrides.ends === 'caps' ||
    ringNorm === 'island-three'
  ) {
    return 'island-three';
  }
  return null;
}

export function resolveWorldOgVariant(
  url: URL,
  ringClass: KnownRingClass,
  overrides: RingOverrides,
  ringNorm: string,
  t: number | undefined,
): Exclude<OgStaticVariant, 'home'> {
  const special = resolveSpecialHabitat(ringNorm, url.searchParams, overrides);
  if (special === 'topopolis') return 'world-topopolis';
  if (special === 'island-three-banded') return 'world-island-three-banded';
  if (special === 'island-three') return 'world-island-three';
  if (t !== undefined && Number.isFinite(t)) {
    const wrapped = ((t % 1) + 1) % 1;
    if (wrapped < 0.3 || wrapped > 0.7) return 'world-dusk';
  }
  return `world-${normalizePreviewRingClass(ringClass)}`;
}

const HABITAT_ALT_DESCRIPTIONS: Readonly<Record<Exclude<OgStaticVariant, 'home'>, string>> = {
  'world-small': 'Arcward Small Ring vista under clear daylight sky beneath the illuminated arch',
  'world-tuned': 'Arcward Tuned Ring vista under clear daylight sky beneath the illuminated arch',
  'world-bishop': 'Arcward Bishop Ring vista over coastal terrain and distant rim arch',
  'world-orbital': 'Arcward Orbital Ring vista rising across deep ocean and cloud banks',
  'world-great': 'Arcward Great Ring vista stretching to an orbital horizon arch',
  'world-island-three': "Arcward Island Three O'Neill cylinder interior vista with closed end-caps",
  'world-island-three-banded':
    'Arcward banded Island Three habitat with alternating land and illuminated window strips',
  'world-topopolis': 'Arcward Topopolis cylindrical habitat landscape with winding river valley',
  'world-dusk': 'Arcward twilight orbital ring vista beneath a glowing arch at dusk',
};

function safeOriginFromUrl(url: URL | null | undefined): string {
  const safeUrl = url instanceof URL ? url : new URL('https://arcward.app/');
  return safeUrl.origin && safeUrl.origin !== 'null' ? safeUrl.origin : 'https://arcward.app';
}

/**
 * Resolves Open Graph and Twitter Card metadata for the root `/` homepage (`home.jpg`).
 */
export function buildHomeOgMeta(url: URL): OgCardMeta {
  const safeOrigin = safeOriginFromUrl(url);
  return {
    title: 'Arcward — Explore Procedural Orbital Rings in WebGPU',
    description: 'Walk a procedural orbital ring under its star in WebGPU.',
    canonicalUrl: `${safeOrigin}/`,
    imagePath: '/og/home.jpg',
    imageUrl: `${safeOrigin}/og/home.jpg`,
    imageType: 'image/jpeg',
    imageAlt: 'Arcward procedural orbital ring landscape rising into a starlit arch',
    imageWidth: CARD_WIDTH,
    imageHeight: CARD_HEIGHT,
    fallbackImageUrl: `${safeOrigin}/_/og/card.png?c=tuned&t=0.50`,
    fallbackImageType: 'image/png',
    worldMode: 'Home',
    verifiedName: null,
  };
}

/**
 * Resolves verified, XSS-safe Open Graph and Twitter Card metadata for a `/r/` or `/w/`
 * world URL, deriving geometry, real-engine `/og/world-<variant>.jpg` selection, and
 * atmospheric descriptors deterministically from ring overrides and design class profiles.
 */
export function buildOgMeta(url: URL): OgCardMeta {
  const safeUrl = url instanceof URL ? url : new URL('https://arcward.app/');
  const safeOrigin = safeOriginFromUrl(safeUrl);
  const parsed = safeParseWorldUrl(safeUrl);
  const worldMode: OgCardMeta['worldMode'] = parsed.shared ? 'Shared world' : 'Untouched ring';
  const special = resolveSpecialHabitat(parsed.ringNorm, safeUrl.searchParams, parsed.overrides);
  const spec = resolvePreviewRingSpec(parsed.ringNorm || 'amber-hollow', parsed.overrides, special);
  const variant = resolveWorldOgVariant(
    safeUrl,
    spec.ringClass as KnownRingClass,
    parsed.overrides,
    parsed.ringNorm,
    parsed.address?.t,
  );

  const verifiedName =
    parsed.ringNorm && isVerifiedPreviewRingName(parsed.ringNorm) ? parsed.ringNorm : null;
  const classLabel =
    variant === 'world-topopolis'
      ? 'Topopolis Habitat'
      : variant === 'world-island-three-banded'
        ? "Banded O'Neill Cylinder"
        : variant === 'world-island-three'
          ? "O'Neill Cylinder"
          : formatRingClass(spec.ringClass);
  const title = verifiedName
    ? `${verifiedName} — ${classLabel} · Arcward`
    : `${classLabel} · Arcward`;

  const sector =
    parsed.address?.sector && decodeSector(parsed.address.sector) !== null
      ? parsed.address.sector
      : '';
  const clock = formatClock(parsed.address?.t);
  const descParts = [
    worldMode,
    `${classLabel} (${formatCircumference(spec.circumferenceM)}, ${spec.gravityG.toFixed(2)} g)`,
    ...(sector ? [`Sector ${sector}`] : []),
    ...(clock ? [clock] : []),
  ];
  const description = descParts.join(' · ');

  let canonicalPath = '/';
  if (verifiedName && parsed.address) {
    canonicalPath = formatAddress(parsed.address);
    if (parsed.shared && canonicalPath.startsWith('/r/')) {
      canonicalPath = canonicalPath.replace(/^\/r\//, '/w/');
    }
  }
  const canonicalUrl = new URL(canonicalPath, safeOrigin).href;

  const phase = describeSkyPhase(parsed.address?.t);
  const baseAlt = HABITAT_ALT_DESCRIPTIONS[variant];
  const atmoDesc =
    spec.atmosphereDensity <= 0.05
      ? ' under vacuum stars'
      : spec.atmosphereDensity < 0.4
        ? ' through thin air'
        : '';
  const imageAlt =
    variant === 'world-topopolis' ||
    variant === 'world-island-three' ||
    variant === 'world-island-three-banded'
      ? baseAlt
      : `Arcward ${classLabel} vista: ${phase} sky${atmoDesc} beneath an illuminated orbital arch`;

  const imagePath = `/og/${variant}.jpg` as const;
  return {
    title,
    description,
    canonicalUrl,
    imagePath,
    imageUrl: `${safeOrigin}${imagePath}`,
    imageType: 'image/jpeg',
    imageAlt,
    imageWidth: CARD_WIDTH,
    imageHeight: CARD_HEIGHT,
    fallbackImageUrl: buildCardImageUrl(safeOrigin, spec, parsed.address?.t, verifiedName),
    fallbackImageType: 'image/png',
    worldMode,
    verifiedName,
  };
}

function stripCardTitleQuery(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname === '/_/og/card.png') parsed.searchParams.delete('v');
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

/**
 * Masks a moderator-hidden ring name (`moderation_hidden_names`, #5929) from OG/Twitter preview
 * metadata while preserving habitat geometry, lighting descriptors, and safe image fallback.
 */
export function maskHiddenOgMeta(meta: OgCardMeta): OgCardMeta {
  if (!meta.verifiedName) return meta;
  const prefix = `${meta.verifiedName} — `;
  const title = meta.title.startsWith(prefix) ? meta.title.slice(prefix.length) : meta.title;
  let canonicalUrl = meta.canonicalUrl;
  try {
    const parsed = new URL(meta.canonicalUrl);
    if (parsed.pathname.startsWith('/r/') || parsed.pathname.startsWith('/w/')) {
      canonicalUrl = `${parsed.origin}/`;
    }
  } catch {
    canonicalUrl = 'https://arcward.app/';
  }
  return {
    ...meta,
    title,
    canonicalUrl,
    imageUrl: stripCardTitleQuery(meta.imageUrl),
    fallbackImageUrl: stripCardTitleQuery(meta.fallbackImageUrl),
    verifiedName: null,
  };
}

const DAY_PATH_RE = /^\/day(?:\/([^/]*))?\/?$/;

export interface DayOgResult {
  readonly date: string;
  readonly dependsOnToday: boolean;
  readonly targetPathAndSearch: string;
  readonly meta: OgCardMeta;
}

/** True when `pathname` matches `/day`, `/day/`, `/day/today`, or `/day/<date>`. */
export function isDayPath(pathname: string): boolean {
  return typeof pathname === 'string' && DAY_PATH_RE.test(pathname);
}

/**
 * Resolves verified Open Graph & Twitter Card metadata plus the target `/r/<ring>?class=...`
 * address for `/day/<yyyy-mm-dd>`, `/day/today`, or `/day`. Future or unparseable dates clamp
 * cleanly to UTC today (`dependsOnToday: true`) so tomorrow's ring never leaks and `/day/today`
 * can be marked non-cacheable past 00:00 UTC (#4979).
 */
export function buildDayOgMeta(url: URL, nowMs: number = Date.now()): DayOgResult {
  const safeUrl = url instanceof URL ? url : new URL('https://arcward.app/day/today');
  const safeOrigin = safeOriginFromUrl(safeUrl);
  const m = DAY_PATH_RE.exec(safeUrl.pathname);
  let rawSeg = m?.[1] ?? '';
  try {
    rawSeg = decodeURIComponent(rawSeg);
  } catch {
    rawSeg = '';
  }
  const asked = rawSeg.trim().toLowerCase();
  const today = dayOf(nowMs);
  const todayNum = dayNumber(today) as number;

  let date = today;
  let dependsOnToday = true;
  if (asked !== '' && asked !== 'today') {
    const askedNum = dayNumber(asked);
    if (askedNum !== undefined && askedNum <= todayNum) {
      date = asked;
      dependsOnToday = false;
    }
  }

  const daily = ringOfTheDay(date);
  const targetPathAndSearch = formatAddress(daily.address);
  const resolvedUrl = new URL(targetPathAndSearch, safeOrigin);
  const requestedT = safeUrl.searchParams.get('t');
  if (requestedT !== null) {
    const tNum = Number(requestedT);
    if (Number.isFinite(tNum) && tNum >= 0 && tNum <= 1) {
      resolvedUrl.searchParams.set('t', requestedT);
    }
  }

  const baseMeta = buildOgMeta(resolvedUrl);
  const classSuffix = baseMeta.title.includes(' — ')
    ? baseMeta.title.slice(baseMeta.title.indexOf(' — ') + 3)
    : baseMeta.title;
  const title = baseMeta.verifiedName
    ? `${baseMeta.verifiedName} — Ring of ${date} · ${classSuffix}`
    : `Ring of ${date} — ${classSuffix}`;
  const description = `Ring of the day (${date}) · ${baseMeta.description}`;
  const canonicalUrl = new URL(`/day/${date}`, safeOrigin).href;

  return {
    date,
    dependsOnToday,
    targetPathAndSearch,
    meta: {
      ...baseMeta,
      title,
      description,
      canonicalUrl,
    },
  };
}
