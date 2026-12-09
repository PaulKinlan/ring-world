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
  return `${CHIME_SCALE_LABELS[scale]} · ${CHIME_MATERIAL_LABELS[material]} Chime`;
}

export function formatBottleTravel(traveledM: number): string {
  if (!Number.isFinite(traveledM) || traveledM <= 0) return '0 m drifted';
  if (traveledM >= 1_000) return `${(traveledM / 1_000).toFixed(2)} km drifted`;
  return `${Math.round(traveledM)} m drifted`;
}

/** Weathered marker opacity clamped safely above WCAG legibility floors. */
export function artifactMarkerOpacityForPatina(patina: number, kind: UiArtifactKind): number {
  const safe = Number.isFinite(patina) ? Math.min(1, Math.max(0, patina)) : 0;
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
