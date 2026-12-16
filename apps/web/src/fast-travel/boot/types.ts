import type {
  ArrivalProfileId,
  FastTravelBookmark,
  FastTravelCategoryId,
  FastTravelHistoryEntry,
  FastTravelPose,
  HeightSampler,
  ParsedWarpImport,
  ScenicDestination,
} from '../model.ts';

export interface FastTravelWarpOptions {
  readonly applyProfile?: boolean;
  readonly recordHistory?: boolean;
}

export interface FastTravelController {
  readonly open: boolean;
  readonly swooping: boolean;
  readonly arrivalProfile: ArrivalProfileId;
  readonly category: FastTravelCategoryId;
  readonly searchQuery: string;
  readonly destinations: readonly ScenicDestination[];
  readonly curatedDestinations: readonly ScenicDestination[];
  readonly stripShortcuts: readonly ScenicDestination[];
  readonly axisVistaShortcut: ScenicDestination | null;
  readonly liveDestinations: readonly ScenicDestination[];
  readonly history: readonly FastTravelHistoryEntry[];
  readonly bookmarks: readonly FastTravelBookmark[];
  setOpen(next: boolean): void;
  setArrivalProfile(profile: ArrivalProfileId): void;
  setCategory(category: FastTravelCategoryId): void;
  setSearchQuery(query: string): void;
  refreshDestinations(): Promise<readonly ScenicDestination[]>;
  warpTo(target: FastTravelPose, label?: string, opts?: FastTravelWarpOptions): void;
  importAndWarp(rawInput: string): ParsedWarpImport | null;
  warpBack(): boolean;
  jumpBackTo(historyId: string): boolean;
  cancelWarp(): void;
  copyCurrentCoords(): void;
  saveCurrentBookmark(name?: string): FastTravelBookmark | null;
  deleteBookmark(id: string): void;
  stop(): void;
}

export interface AttachFastTravelOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly nowMs?: () => number;
  readonly reducedMotion?: boolean;
  readonly swoopDurationMs?: number;
  readonly sampleHeightM?: HeightSampler;
  readonly copyText?: (text: string) => Promise<void> | void;
}
