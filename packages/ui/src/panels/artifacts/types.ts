// Structural contracts and closed Tier 1 vocabularies for `ui/panels/artifacts`
// (`docs/tasks/physical-artifacts.md`, `#194`, zero `@arcward/sim` / `@arcward/audio` imports).
import type { RingPos, ViewState } from '@arcward/core';
import {
  DEFAULT_UI_CAIRN_PHRASE,
  formatPatinaState,
  formatUiCairnPhrase,
  isValidUiCairnPhrase,
  UI_CAIRN_DIRECTIONS,
  UI_CAIRN_DISTANCES,
  UI_CAIRN_GLYPHS,
  UI_CAIRN_SUBJECTS,
  type UiCairnPhrase,
} from '../cairns/types.ts';

export {
  DEFAULT_UI_CAIRN_PHRASE,
  formatPatinaState,
  formatUiCairnPhrase,
  isValidUiCairnPhrase,
  UI_CAIRN_DIRECTIONS,
  UI_CAIRN_DISTANCES,
  UI_CAIRN_GLYPHS,
  UI_CAIRN_SUBJECTS,
  type UiCairnPhrase,
};

/** DOM CustomEvent dispatched on `document` by `apps/web/src/artifacts/boot.ts` to hydrate UI. */
export const PHYSICAL_ARTIFACTS_EVENT = 'arcward:physical-artifacts';
/** DOM CustomEvent dispatched on `document` by the artifacts panel when the user acts. */
export const PHYSICAL_ARTIFACTS_ACTION_EVENT = 'arcward:physical-artifacts-action';
/** DOM CustomEvent dispatched on `document` when `ui/panels/artifacts` attaches its listener. */
export const PHYSICAL_ARTIFACTS_READY_EVENT = 'arcward:physical-artifacts-ready';

/** Maximum projected artifact markers rendered on screen simultaneously (`physical-artifacts.md`). */
export const MAX_VISIBLE_ARTIFACT_MARKERS = 12;
export const MAX_ARTIFACT_ITEMS = 256;
export const MAX_ARTIFACT_TEXT_LEN = 160;

export type UiArtifactKind = 'bottle' | 'chime';
export type UiBottleState = 'drifting' | 'beached';

export interface UiVocabularyOption<T extends string> {
  readonly id: T;
  readonly label: string;
}

export const UI_CHIME_SCALES = [
  { id: 'pentatonic', label: 'Pentatonic' },
  { id: 'dorian', label: 'Dorian' },
  { id: 'lydian', label: 'Lydian' },
  { id: 'harmonic', label: 'Harmonic' },
] as const satisfies readonly UiVocabularyOption<'pentatonic' | 'dorian' | 'lydian' | 'harmonic'>[];
export type UiChimeScale = (typeof UI_CHIME_SCALES)[number]['id'];

export const UI_CHIME_MATERIALS = [
  { id: 'brass', label: 'Brass' },
  { id: 'glass', label: 'Glass' },
  { id: 'stone', label: 'Stone' },
  { id: 'reed', label: 'Reed' },
] as const satisfies readonly UiVocabularyOption<'brass' | 'glass' | 'stone' | 'reed'>[];
export type UiChimeMaterial = (typeof UI_CHIME_MATERIALS)[number]['id'];

const CHIME_SCALE_LABELS: Readonly<Record<UiChimeScale, string>> = {
  pentatonic: 'Pentatonic',
  dorian: 'Dorian',
  lydian: 'Lydian',
  harmonic: 'Harmonic',
};

const CHIME_MATERIAL_LABELS: Readonly<Record<UiChimeMaterial, string>> = {
  brass: 'Brass',
  glass: 'Glass',
  stone: 'Stone',
  reed: 'Reed',
};

const SCALE_SET = new Set<string>(UI_CHIME_SCALES.map((o) => o.id));
const MATERIAL_SET = new Set<string>(UI_CHIME_MATERIALS.map((o) => o.id));

export function isValidUiChimeScale(raw: unknown): raw is UiChimeScale {
  return typeof raw === 'string' && SCALE_SET.has(raw);
}

export function isValidUiChimeMaterial(raw: unknown): raw is UiChimeMaterial {
  return typeof raw === 'string' && MATERIAL_SET.has(raw);
}

export function formatUiChimeLabel(scale: UiChimeScale, material: UiChimeMaterial): string {
  // Validate against the closed sets first so prototype keys (`toString`) never index the tables.
  const safeScale: UiChimeScale = isValidUiChimeScale(scale) ? scale : 'pentatonic';
  const safeMaterial: UiChimeMaterial = isValidUiChimeMaterial(material) ? material : 'brass';
  return `${CHIME_SCALE_LABELS[safeScale]} · ${CHIME_MATERIAL_LABELS[safeMaterial]} Chime`;
}

export function formatBottleTravel(traveledM: number): string {
  if (typeof traveledM !== 'number' || !Number.isFinite(traveledM) || traveledM <= 0) {
    return '0 m drifted';
  }
  const clamped = Math.min(traveledM, 1e9);
  if (Math.round(clamped) >= 1_000) return `${(clamped / 1_000).toFixed(2)} km drifted`;
  return `${Math.round(clamped)} m drifted`;
}

/** Weathered marker opacity clamped safely above WCAG legibility floors. */
export function artifactMarkerOpacityForPatina(patina: number, kind: UiArtifactKind): number {
  const safe =
    typeof patina === 'number' && Number.isFinite(patina) ? Math.min(1, Math.max(0, patina)) : 0;
  const floor = kind === 'chime' ? 0.72 : 0.68;
  return Number((1 - safe * (1 - floor)).toFixed(3));
}

export interface UiArtifactItem {
  readonly id: string;
  readonly kind: UiArtifactKind;
  readonly pos: RingPos;
  readonly label: string;
  readonly stateLabel?: string;
  readonly originLabel?: string;
  readonly traveledM?: number;
  readonly bottleState?: UiBottleState;
  readonly distanceM: number;
  readonly patina: number;
  readonly author: string;
  readonly audible?: boolean;
  readonly waypointActive?: boolean;
}

export interface PhysicalArtifactsCounts {
  readonly bottle: number;
  readonly maxBottle: number;
  readonly chime: number;
  readonly maxChime: number;
}

export interface PhysicalArtifactsArrivalPreview {
  readonly kind: UiArtifactKind;
  readonly label: string;
}

export interface PhysicalArtifactsStatus {
  readonly nonce: number;
  readonly kind: 'info' | 'error';
  readonly text: string;
}

export interface PhysicalArtifactsPanelDetail {
  readonly active: boolean;
  /** Whether the bottom-left bar launcher button is shown at rest (defaults to `true`). */
  readonly showTrigger?: boolean;
  readonly artifacts?: readonly UiArtifactItem[];
  readonly counts?: PhysicalArtifactsCounts;
  readonly arrivalPreview?: PhysicalArtifactsArrivalPreview | null;
  readonly openComposerNonce?: number;
  readonly status?: PhysicalArtifactsStatus | null;
  readonly audibleChimeId?: string | null;
  readonly muted?: boolean;
  /** Optional standalone lock-free view reader when `api.readViewSnapshot` is not mounted. */
  readonly readView?: ((out: ViewState) => boolean) | null;
}

export type PhysicalArtifactsActionDetail =
  | { readonly type: 'place-bottle'; readonly phrase: UiCairnPhrase }
  | {
      readonly type: 'place-chime';
      readonly scale: UiChimeScale;
      readonly material: UiChimeMaterial;
    }
  | { readonly type: 'remove'; readonly id: string }
  | { readonly type: 'copy-permalink'; readonly id: string }
  | { readonly type: 'track-waypoint'; readonly id: string }
  | { readonly type: 'dismiss-arrival' };

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw);
}

/** Reads only own keys so inherited prototype keys (`__proto__`, `toString`) never leak in. */
function own(src: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(src, key) ? src[key] : undefined;
}

function noNegZero(value: number): number {
  return value === 0 ? 0 : value;
}

function sanitizeArtifactText(raw: unknown, maxLen = MAX_ARTIFACT_TEXT_LEN): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function finiteNonNeg(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return noNegZero(Math.max(0, raw));
}

function isArtifactKind(raw: unknown): raw is UiArtifactKind {
  return raw === 'bottle' || raw === 'chime';
}

function normalizeRingPos(raw: unknown): RingPos | null {
  if (!isPlainRecord(raw)) return null;
  const out = { ts0: 0, s: 0, u: 0, h: 0 };
  for (const key of ['ts0', 's', 'u', 'h'] as const) {
    const v = own(raw, key);
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    out[key] = noNegZero(v);
  }
  return out;
}

/**
 * Sanitizes one projected artifact. Returns `null` for arrays, missing ids, unknown kinds or
 * non-finite positions. A non-finite `distanceM` becomes `NaN`, which the inspector renders as "—".
 */
export function normalizeUiArtifactItem(raw: unknown): UiArtifactItem | null {
  if (!isPlainRecord(raw)) return null;
  const id = sanitizeArtifactText(own(raw, 'id'), 64).trim();
  if (!id) return null;
  const kind = own(raw, 'kind');
  if (!isArtifactKind(kind)) return null;
  const pos = normalizeRingPos(own(raw, 'pos'));
  if (!pos) return null;
  const rawLabel = own(raw, 'label');
  const label =
    typeof rawLabel === 'string'
      ? sanitizeArtifactText(rawLabel)
      : kind === 'bottle'
        ? 'River Bottle'
        : 'Wind Chime';
  const author = sanitizeArtifactText(own(raw, 'author'), 64);
  const patina = finiteNonNeg(own(raw, 'patina'));
  const item: { -readonly [K in keyof UiArtifactItem]: UiArtifactItem[K] } = {
    id,
    kind,
    pos,
    label,
    distanceM: finiteNonNeg(own(raw, 'distanceM')) ?? Number.NaN,
    patina: patina === undefined ? 0 : Math.min(1, patina),
    author,
  };
  const stateLabel = own(raw, 'stateLabel');
  if (typeof stateLabel === 'string') item.stateLabel = sanitizeArtifactText(stateLabel);
  const originLabel = own(raw, 'originLabel');
  if (typeof originLabel === 'string') item.originLabel = sanitizeArtifactText(originLabel);
  const traveledM = finiteNonNeg(own(raw, 'traveledM'));
  if (traveledM !== undefined) item.traveledM = traveledM;
  const bottleState = own(raw, 'bottleState');
  if (bottleState === 'drifting' || bottleState === 'beached') item.bottleState = bottleState;
  const audible = own(raw, 'audible');
  if (typeof audible === 'boolean') item.audible = audible;
  const waypointActive = own(raw, 'waypointActive');
  if (typeof waypointActive === 'boolean') item.waypointActive = waypointActive;
  return item;
}

const COUNT_FALLBACKS: PhysicalArtifactsCounts = {
  bottle: 0,
  maxBottle: 32,
  chime: 0,
  maxChime: 32,
};

function normalizeCounts(raw: unknown): PhysicalArtifactsCounts | undefined {
  if (!isPlainRecord(raw)) return undefined;
  return {
    bottle: finiteNonNeg(own(raw, 'bottle')) ?? COUNT_FALLBACKS.bottle,
    maxBottle: finiteNonNeg(own(raw, 'maxBottle')) ?? COUNT_FALLBACKS.maxBottle,
    chime: finiteNonNeg(own(raw, 'chime')) ?? COUNT_FALLBACKS.chime,
    maxChime: finiteNonNeg(own(raw, 'maxChime')) ?? COUNT_FALLBACKS.maxChime,
  };
}

function normalizeArrival(raw: unknown): PhysicalArtifactsArrivalPreview | null {
  if (!isPlainRecord(raw)) return null;
  const kind = own(raw, 'kind');
  const rawLabel = own(raw, 'label');
  if (!isArtifactKind(kind) || typeof rawLabel !== 'string') return null;
  return { kind, label: sanitizeArtifactText(rawLabel) };
}

function normalizeStatus(raw: unknown): PhysicalArtifactsStatus | null | undefined {
  if (raw === null) return null;
  if (!isPlainRecord(raw)) return undefined;
  const nonce = own(raw, 'nonce');
  const kind = own(raw, 'kind');
  const rawText = own(raw, 'text');
  if (typeof nonce !== 'number' || !Number.isFinite(nonce)) return undefined;
  if ((kind !== 'info' && kind !== 'error') || typeof rawText !== 'string') return undefined;
  return { nonce: noNegZero(nonce), kind, text: sanitizeArtifactText(rawText) };
}

/**
 * Sanitizes an untrusted `PHYSICAL_ARTIFACTS_EVENT` detail. Returns `null` for non-objects and
 * arrays. Optional fields stay absent when missing or malformed, so the panel keeps its previous
 * value exactly as for a partial snapshot. Valid finite input passes through unchanged.
 */
export function normalizePhysicalArtifactsPanelDetail(
  raw: unknown,
): PhysicalArtifactsPanelDetail | null {
  if (!isPlainRecord(raw)) return null;
  const out: {
    -readonly [K in keyof PhysicalArtifactsPanelDetail]: PhysicalArtifactsPanelDetail[K];
  } = { active: own(raw, 'active') === true };

  const showTrigger = own(raw, 'showTrigger');
  if (typeof showTrigger === 'boolean') out.showTrigger = showTrigger;

  const artifactsRaw = own(raw, 'artifacts');
  if (Array.isArray(artifactsRaw)) {
    const items: UiArtifactItem[] = [];
    for (let i = 0; i < artifactsRaw.length && items.length < MAX_ARTIFACT_ITEMS; i++) {
      const clean = normalizeUiArtifactItem(artifactsRaw[i]);
      if (clean) items.push(clean);
    }
    out.artifacts = items;
  }

  const counts = normalizeCounts(own(raw, 'counts'));
  if (counts) out.counts = counts;

  const arrivalRaw = own(raw, 'arrivalPreview');
  if (arrivalRaw !== undefined) out.arrivalPreview = normalizeArrival(arrivalRaw);

  const openNonce = own(raw, 'openComposerNonce');
  if (typeof openNonce === 'number' && Number.isFinite(openNonce)) {
    out.openComposerNonce = noNegZero(openNonce);
  }

  const status = normalizeStatus(own(raw, 'status'));
  if (status !== undefined) out.status = status;

  const audibleChimeId = own(raw, 'audibleChimeId');
  if (audibleChimeId === null) {
    out.audibleChimeId = null;
  } else if (typeof audibleChimeId === 'string') {
    out.audibleChimeId = sanitizeArtifactText(audibleChimeId, 64);
  }

  const muted = own(raw, 'muted');
  if (typeof muted === 'boolean') out.muted = muted;

  const readView = own(raw, 'readView');
  if (readView === null) out.readView = null;
  else if (typeof readView === 'function') out.readView = readView as (out: ViewState) => boolean;

  return out;
}
