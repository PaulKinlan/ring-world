// Internal state, DOM ref, and public controller contracts for `?flags=ring-atlas` (`#6926`).
import type { AtlasJourneyController, JourneyUiHost } from '../journey-ui.ts';
import type {
  AtlasLandmarkEntry,
  AtlasLandmarkFilter,
  AtlasTeleportResult,
  BookmarkImportResult,
  RingAtlasBookmark,
  RingAtlasStatus,
} from '../types.ts';

export interface RingAtlasController {
  readonly open: boolean;
  setOpen(open: boolean): void;
  toggleOpen(): boolean;
  getBookmarks(): RingAtlasBookmark[];
  saveCurrentBookmark(label?: string): RingAtlasBookmark | null;
  deleteBookmark(id: string): boolean;
  teleportToCoord(s: number, u: number): AtlasTeleportResult;
  recenterOnExplorer(): void;
  getCurrentCoordShareUrl(): string;
  getLandmarks(): AtlasLandmarkEntry[];
  setLandmarkFilter(filter: AtlasLandmarkFilter): void;
  setLandmarkQuery(query: string): void;
  copyPinLink(pin?: {
    readonly s: number;
    readonly u: number;
    readonly h?: number;
    readonly label?: string;
  }): Promise<string | null>;
  exportJson(): string;
  importJson(rawJson: string): BookmarkImportResult;
  status(): RingAtlasStatus;
  readonly journey?: AtlasJourneyController | null;
  stop(): void;
}

export interface AttachRingAtlasOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly pathname?: string;
  readonly origin?: string;
  readonly now?: () => number;
  readonly navigate?: (url: string) => void;
  readonly copyText?: (text: string) => Promise<void> | void;
  readonly onTeleport?: (result: AtlasTeleportResult) => void;
  readonly mountHud?: boolean;
  readonly mountTrigger?: boolean;
  readonly journeyEnvFactory?: JourneyUiHost['envFactory'];
  readonly journeyAvailability?: JourneyUiHost['getAvailabilityOverride'];
  readonly journeyYieldStep?: () => Promise<void>;
}

export interface AtlasTargetCoord {
  readonly s: number;
  readonly u: number;
  readonly h?: number;
  readonly label?: string;
}

export interface AtlasExplorerPose {
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly mode: 'walk' | 'fly';
}

export interface AtlasDomRefs {
  triggerBtn: HTMLButtonElement | null;
  dialogEl: HTMLDialogElement | null;
  genBadgeEl: HTMLSpanElement | null;
  habitatBadgeEl: HTMLSpanElement | null;
  mapSvgEl: Element | null;
  mapLegendEl: HTMLDivElement | null;
  mapSectorSummaryEl: HTMLDivElement | null;
  mapReadoutEl: HTMLSpanElement | null;
  landmarkFilterBtns: Map<AtlasLandmarkFilter, HTMLButtonElement>;
  landmarkSearchEl: HTMLInputElement | null;
  landmarkCountEl: HTMLSpanElement | null;
  landmarkListEl: HTMLDivElement | null;
  featuredGridEl: HTMLDivElement | null;
  bookmarkListEl: HTMLDivElement | null;
  labelInputEl: HTMLInputElement | null;
  jsonAreaEl: HTMLTextAreaElement | null;
  statusLineEl: HTMLDivElement | null;
}
