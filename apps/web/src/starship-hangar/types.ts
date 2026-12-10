// Contracts and constants for the Arcward Starship Hangar & Orbital Flight Deck (?flags=starship-hangar, #3112).
import type { CraftTier, RingPos } from '@arcward/core';

/** Feature flag token enabling the Arcward Starship Hangar & Orbital Flight Deck. */
export const STARSHIP_HANGAR_FLAG = 'starship-hangar';

/** Collision-free hotkey (`Alt+Shift+;`) toggling the Hangar Deck dialog. */
export const STARSHIP_HANGAR_HOTKEY_CODE = 'Semicolon';
export const STARSHIP_HANGAR_HOTKEY_LABEL = 'Alt+Shift+;';

/** CustomEvent dispatched on `window` whenever hangar deck state or craft selection changes. */
export const STARSHIP_HANGAR_EVENT = 'arcward:starship-hangar';

/** Atmospheric sea-level reference speed of sound (m/s) for Mach-cone telemetry. */
export const SEA_LEVEL_SOUND_SPEED_MPS = 340.3;

/** Minimum relative atmospheric density required for acoustic Mach-cone telemetry. */
export const MIN_MACH_AIR_DENSITY = 0.02;

export type HangarMachRegime = 'vacuum' | 'subsonic' | 'transonic' | 'mach-cone' | 'hypersonic';

export type HangarBookmarkCategory = 'orbital-gate' | 'shade-square' | 'rim-spire';

export type HangarBookmarkFilter = 'all' | HangarBookmarkCategory;

export interface HangarCraftOption {
  readonly tier: CraftTier;
  readonly label: string;
  readonly shortLabel: string;
  readonly role: string;
  readonly speedBand: string;
  readonly ceilingLabel: string;
  readonly launchMode: 'walk' | 'fly';
}

export interface HangarTelemetrySnapshot {
  readonly tier: CraftTier;
  readonly mounted: boolean;
  readonly speedMps: number;
  readonly soundSpeedMps: number;
  readonly machNumber: number;
  readonly machRegime: HangarMachRegime;
  readonly machConeActive: boolean;
  readonly overdriveTier: 0 | 1 | 2 | 3;
  readonly boostActive: boolean;
  readonly energy: number;
  readonly heat: number;
  readonly overheated: boolean;
  readonly effectiveG: number;
  readonly altAglM: number;
  readonly airDensity: number;
  readonly source: 'live-overdrive' | 'live-craft' | 'sim-view';
}

export interface HangarBookmark {
  readonly id: string;
  readonly title: string;
  readonly category: HangarBookmarkCategory;
  readonly subtitle: string;
  readonly altitudeM: number;
  readonly headingDeg: number;
  readonly pitchDeg: number;
  readonly recommendedTier: CraftTier;
  readonly pos: RingPos;
  readonly untouchedUrl: string;
  readonly sharedUrl: string;
}

export interface HangarDeckState {
  readonly open: boolean;
  readonly collapsed: boolean;
  readonly selectedTier: CraftTier;
  readonly filter: HangarBookmarkFilter;
  readonly searchQuery: string;
  readonly telemetry: HangarTelemetrySnapshot;
  readonly bookmarks: readonly HangarBookmark[];
  readonly lastBookmarkId: string | null;
}

export interface HangarEventDetail {
  readonly open: boolean;
  readonly collapsed: boolean;
  readonly selectedTier: CraftTier;
  readonly lastBookmarkId: string | null;
}

export interface StarshipHangarController {
  readonly open: boolean;
  readonly collapsed: boolean;
  readonly selectedTier: CraftTier;
  readonly telemetry: HangarTelemetrySnapshot;
  readonly bookmarks: readonly HangarBookmark[];
  setOpen(next: boolean): void;
  setCollapsed(next: boolean): void;
  selectCraftTier(tier: CraftTier): void;
  setFilter(filter: HangarBookmarkFilter): void;
  setSearchQuery(query: string): void;
  jumpToBookmark(id: string): boolean;
  copyBookmarkUrl(id: string, variant: 'untouched' | 'shared'): Promise<string | null>;
  refreshTelemetry(): HangarTelemetrySnapshot;
  snapshot(): HangarDeckState;
  stop(): void;
}

export interface AttachStarshipHangarOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly initialOpen?: boolean;
  readonly initialCollapsed?: boolean;
  readonly copyText?: (text: string) => Promise<void> | void;
}
