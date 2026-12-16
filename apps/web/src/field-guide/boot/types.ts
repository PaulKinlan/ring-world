import type { RingPos } from '@arcward/core';
import type { ChromeCapsTriggerHandle } from '../../chrome-caps/ui-triggers.ts';
import type {
  FieldGuideContext,
  FieldGuideMilestoneId,
  FieldGuideTabId,
  StorageLike,
} from '../entries.ts';
import type { FieldGuideLiveHighlight } from '../live-discoveries.ts';
import type {
  PhotoFramingSubjectInput,
  PhotoObservationResult,
  SpeciesEvidenceState,
  UpcomingMigrationWindow,
} from '../species-evidence.ts';

export const STYLE_ID = 'aw-field-guide-style';
export const DEFAULT_SAMPLE_MS = 500;
export const FAUNA_GUIDE_EVENT_NAME = 'arcward:fauna-guide';
export const AUDIO_CAPTION_CUE_EVENT_NAME = 'arcward:audio-soundscape-cue';
export const PHOTO_SAVED_EVENT_NAME = 'arcward:photo-saved';

export const TAB_ORDER: readonly { readonly id: FieldGuideTabId; readonly label: string }[] = [
  { id: 'here', label: 'Here' },
  { id: 'biomes', label: 'Biomes' },
  { id: 'habitat', label: 'Habitat' },
  { id: 'species', label: 'Species' },
];

export interface AttachFieldGuideOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: StorageLike | null;
  readonly sampleMs?: number;
  readonly nowMs?: () => number;
  readonly ringKey?: string | null;
  readonly readGroundH?: (pos: Readonly<RingPos>) => number | undefined;
  readonly readDaylight?: () => number | undefined;
  readonly readPhotoSubjects?: () => readonly PhotoFramingSubjectInput[];
  readonly readUpcomingMigrations?: () => readonly UpcomingMigrationWindow[];
  readonly copyText?: (text: string) => Promise<void> | void;
  readonly mountHud?: boolean;
  readonly mountTrigger?: boolean;
  /** Open the Field Guide modal immediately upon attach (used by lazy click / `Alt+Shift+3`). */
  readonly startOpen?: boolean;
}

export interface FieldGuideController {
  readonly open: boolean;
  setOpen(next: boolean): void;
  toggleOpen(): boolean;
  getTab(): FieldGuideTabId;
  setTab(tab: FieldGuideTabId): void;
  getBiomeSearch(): string;
  setBiomeSearch(query: string): void;
  getFieldNoteText(): string;
  copyFieldNote(): Promise<boolean>;
  sampleNow(): FieldGuideContext;
  getContext(): FieldGuideContext;
  getLiveDiscoveries(): readonly FieldGuideLiveHighlight[];
  getDiscovered(): readonly FieldGuideMilestoneId[];
  getSpeciesEvidenceState?(): SpeciesEvidenceState;
  selectSpecies?(speciesKey: string): void;
  recordSpeciesPhoto?(opts: {
    readonly photoId: string;
    readonly candidates: readonly PhotoFramingSubjectInput[];
    readonly sector?: string;
    readonly timeS?: number;
    readonly thumbnailUrl?: string | null;
    readonly fovDeg?: number;
    readonly aspect?: number;
  }): PhotoObservationResult;
  updateSpeciesEcology?(opts: {
    readonly seasonQuarter?:
      | 'spring-bloom'
      | 'summer-peak'
      | 'autumn-drift'
      | 'winter-refuge'
      | null;
    readonly seasonPhaseDeg?: number | null;
    readonly seasonPeriodGameS?: number | null;
    readonly upcomingMigrations?: readonly UpcomingMigrationWindow[];
  }): SpeciesEvidenceState;
  resetDiscoveries(): void;
  stop(): void;
}

export interface FieldGuideDomRefs {
  hostEl: HTMLDivElement | null;
  pillBtn: HTMLButtonElement | null;
  dialogEl: HTMLDialogElement | null;
  subEl: HTMLParagraphElement | null;
  copyStatusEl: HTMLParagraphElement | null;
  bannerClassEl: HTMLSpanElement | null;
  bannerGenEl: HTMLSpanElement | null;
  bannerStripEl: HTMLSpanElement | null;
  tabButtons: Map<FieldGuideTabId, HTMLButtonElement>;
  tabPanels: Map<FieldGuideTabId, HTMLDivElement>;
  liveDiscoveriesTitleEl: HTMLHeadingElement | null;
  liveDiscoveriesListEl: HTMLDivElement | null;
  liveListEl: HTMLDivElement | null;
  allListEl: HTMLDivElement | null;
  checklistTitleEl: HTMLHeadingElement | null;
  milestonesEl: HTMLDivElement | null;
  biomeSearchInput: HTMLInputElement | null;
  biomeClearBtn: HTMLButtonElement | null;
  biomeCountEl: HTMLSpanElement | null;
  biomeEmptyEl: HTMLParagraphElement | null;
  activeBiomeTitleEl: HTMLHeadingElement | null;
  allBiomesTitleEl: HTMLHeadingElement | null;
  biomesActiveEl: HTMLDivElement | null;
  biomesAllEl: HTMLDivElement | null;
  habitatMetricsEl: HTMLDivElement | null;
  habitatRefsEl: HTMLDivElement | null;
  speciesPanelEl: HTMLDivElement | null;
  aiTranslateHandle: ChromeCapsTriggerHandle | null;
  releaseStyle: (() => void) | null;
}

export interface FieldGuideEventHost {
  readonly app: {
    readonly spec?: import('@arcward/core').RingSpec;
  };
  readonly doc: Document | null;
  readonly win: Window | null;
  readonly storage: StorageLike | null;
  readonly opts: AttachFieldGuideOptions;
  readonly nowMs: () => number;
  readonly seenLiveEvents: WeakSet<Event>;
  isStopped(): boolean;
  isOpen(): boolean;
  getDialogEl(): HTMLDialogElement | null;
  getLatest(): FieldGuideContext;
  getDiscovered(): readonly FieldGuideMilestoneId[];
  getSpeciesState(): SpeciesEvidenceState;
  setSpeciesStateRaw(next: SpeciesEvidenceState): void;
  persistSpeciesState(next: SpeciesEvidenceState): void;
  setDiscovered(next: FieldGuideMilestoneId[]): void;
  hydratePersistedWave40Discoveries(): void;
  getLastNearbyActiveSpecies(): { speciesId: number; speciesName?: string }[];
  setLastNearbyActiveSpecies(next: { speciesId: number; speciesName?: string }[]): void;
  appendLiveDiscovery(
    parsed: NonNullable<
      ReturnType<typeof import('../live-discoveries.ts').parseFieldGuideLiveDiscovery>
    >,
  ): void;
  getLiveDiscoveries(): readonly FieldGuideLiveHighlight[];
  setStormSeverity(next: string): void;
  setOpen(next: boolean): void;
  toggleOpen(): boolean;
  sampleNow(): FieldGuideContext;
  render(): void;
}
