// Internal runtime contracts for the split starship-hangar boot modules.
import type { CraftTier, RingSpec } from '@arcward/core';
import type { FlightOverdriveHudDetail, UiCraftState } from '@arcward/ui';
import type { App } from '../../app.ts';
import type { HangarBookmark, HangarBookmarkFilter, HangarTelemetrySnapshot } from '../types.ts';

export interface HangarDom {
  readonly host: HTMLElement;
  readonly collapseBtn: HTMLButtonElement;
  readonly openBtn: HTMLButtonElement;
  readonly cardBody: HTMLDivElement;
  readonly cardCraftValue: HTMLSpanElement;
  readonly cardMachValue: HTMLSpanElement;
  readonly cardMachBadge: HTMLSpanElement;
  readonly cardOverdriveBadge: HTMLSpanElement;
  readonly dialog: HTMLDialogElement;
  readonly closeBtn: HTMLButtonElement;
  readonly craftButtons: ReadonlyMap<CraftTier, HTMLButtonElement>;
  readonly dlgSpeedValue: HTMLSpanElement;
  readonly dlgMachValue: HTMLSpanElement;
  readonly dlgOverdriveValue: HTMLSpanElement;
  readonly dlgAltValue: HTMLSpanElement;
  readonly dlgGLoadValue: HTMLSpanElement;
  readonly dlgHeatValue: HTMLSpanElement;
  readonly capBar: HTMLDivElement;
  readonly capFill: HTMLDivElement;
  readonly capText: HTMLSpanElement;
  readonly filterButtons: ReadonlyMap<HangarBookmarkFilter, HTMLButtonElement>;
  readonly searchInput: HTMLInputElement;
  readonly bookmarkList: HTMLUListElement;
  readonly emptyMessage: HTMLParagraphElement;
  readonly statusLine: HTMLParagraphElement;
}

export interface HangarDomHandlers {
  readonly onToggleCollapse: () => void;
  readonly onToggleOpen: () => void;
  readonly onClose: () => void;
  readonly onSelectCraft: (tier: CraftTier) => void;
  readonly onSelectFilter: (filter: HangarBookmarkFilter) => void;
  readonly onSearchInput: (query: string) => void;
  readonly onBookmarkListClick: (ev: Event) => void;
  readonly onNativeClose: () => void;
  readonly onDialogBackdropClick: (ev: MouseEvent) => void;
}

export interface HangarRuntimeState {
  stopped: boolean;
  open: boolean;
  collapsed: boolean;
  activeSpec: RingSpec | undefined;
  latestCraft: UiCraftState | null;
  latestOverdrive: FlightOverdriveHudDetail | null;
  selectedTier: CraftTier;
  filter: HangarBookmarkFilter;
  searchQuery: string;
  lastBookmarkId: string | null;
  bookmarks: readonly HangarBookmark[];
  telemetry: HangarTelemetrySnapshot;
  releaseStyle: (() => void) | null;
  dom: HangarDom | null;
}

export interface HangarControllerContext {
  readonly app: App;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly copyText: (text: string) => Promise<void> | void;
  readonly state: HangarRuntimeState;
}

export const FILTER_OPTIONS: readonly {
  readonly id: HangarBookmarkFilter;
  readonly label: string;
}[] = [
  { id: 'all', label: 'All' },
  { id: 'orbital-gate', label: 'Orbital Gates' },
  { id: 'shade-square', label: 'Shade Squares' },
  { id: 'rim-spire', label: 'Rim Spires' },
];
