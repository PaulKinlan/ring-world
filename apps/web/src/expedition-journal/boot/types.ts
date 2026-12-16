import type { RingPos, RingSpec } from '@arcward/core';
import type { App } from '../../app.ts';
import type { ChromeCapsTriggerHandle } from '../../chrome-caps/ui-triggers.ts';
import type { createJournalLiveEventTracker } from '../live-hooks.ts';
import type {
  ExpeditionJournalEntry,
  ExpeditionMilestoneId,
  ExpeditionRecord,
  JournalFilterMode,
  loadJournalStore,
} from '../model.ts';

export const STYLE_ID = 'aw-expedition-journal-style';
export const DIALOG_ID = 'aw-expedition-journal-dialog';
export const SAMPLE_MS = 250;
export const SAVE_DEBOUNCE_MS = 1500;
export const COPY_FEEDBACK_MS = 2600;

export interface ExpeditionJournalController {
  readonly open: boolean;
  readonly record: ExpeditionRecord;
  readonly ringKey: string;
  readonly entries: readonly ExpeditionJournalEntry[];
  readonly filter: JournalFilterMode;
  readonly searchQuery: string;
  setOpen(open: boolean): void;
  sampleNow(nowMs?: number): ExpeditionRecord;
  addEntry(note?: string, nowMs?: number): ExpeditionJournalEntry | null;
  togglePin(id: string): boolean;
  removeEntry(id: string): boolean;
  setFilter(filter: JournalFilterMode): void;
  setSearchQuery(query: string): void;
  getMarkdownLogText(): string;
  copyTravelogue(): Promise<string | null>;
  copyMarkdownLog(): Promise<string | null>;
  resetRecord(): void;
  stop(): void;
}

export interface AttachExpeditionJournalOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Storage | null;
  readonly sampleMs?: number;
  readonly copyText?: (text: string) => Promise<void>;
  readonly now?: () => number;
  readonly mountTrigger?: boolean;
}

export interface JournalDom {
  readonly host: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly dialog: HTMLDialogElement;
  readonly stampGenEl: HTMLElement;
  readonly stampHabitatEl: HTMLElement;
  readonly stampStripEl: HTMLElement;
  readonly walkEl: HTMLElement;
  readonly flightEl: HTMLElement;
  readonly altEl: HTMLElement;
  readonly speedEl: HTMLElement;
  readonly timeEl: HTMLElement;
  readonly gravCard: HTMLElement;
  readonly gravEl: HTMLElement;
  readonly noteInput: HTMLInputElement;
  readonly searchInput: HTMLInputElement;
  readonly searchClearBtn: HTMLButtonElement;
  readonly filterButtons: Map<JournalFilterMode, HTMLButtonElement>;
  readonly filterCountEl: HTMLElement;
  readonly entryListEl: HTMLElement;
  readonly entryEmptyEl: HTMLElement;
  readonly copyLogBtn: HTMLButtonElement;
  readonly exportBtn: HTMLButtonElement;
  readonly actionsEl: HTMLElement;
  readonly milestoneBadges: Map<ExpeditionMilestoneId, HTMLElement>;
  readonly statusEl: HTMLElement;
  readonly remove: () => void;
}

export interface MountJournalHandlers {
  readonly mountTrigger?: boolean;
  readonly onToggleOpen: () => void;
  readonly onClose: () => void;
  readonly onCopy: () => void;
  readonly onCopyMarkdownLog: () => void;
  readonly onExport: () => void;
  readonly onReset: () => void;
  readonly onAddEntry: (note: string) => void;
  readonly onSearchChange: (query: string) => void;
  readonly onFilterChange: (filter: JournalFilterMode) => void;
  readonly onTogglePin: (id: string) => void;
  readonly onDeleteEntry: (id: string) => void;
}

export interface JournalBootState {
  stopped: boolean;
  open: boolean;
  activeSpec: RingSpec | undefined;
  currentKey: string;
  store: ReturnType<typeof loadJournalStore>;
  record: ExpeditionRecord;
  entries: ExpeditionJournalEntry[];
  filter: JournalFilterMode;
  searchQuery: string;
  entrySeq: number;
  prevPos: RingPos | null;
  prevSampleMs: number | null;
  dirty: boolean;
  saveFailed: boolean;
  saveTimer: ReturnType<typeof setTimeout> | null;
  copyFeedbackTimer: ReturnType<typeof setTimeout> | null;
  readonly liveEventTracker: ReturnType<typeof createJournalLiveEventTracker>;
  readonly seenLiveEvents: WeakSet<Event>;
  dom: JournalDom | null;
  aiSummaryHandle: ChromeCapsTriggerHandle | null;
}

export function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate DOM, storage, or listener errors cleanly.
  }
}

export function readPoseSample(app: App): {
  pos: RingPos;
  mode: string;
  timeS: number;
  look: [number, number];
} {
  try {
    const cur = app?.readCurrentView?.();
    const live = app?.readLiveView?.();
    const pos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const mode = typeof cur?.mode === 'string' ? cur.mode : 'walk';
    const timeS = typeof cur?.timeS === 'number' && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    const rawLook = live?.look ?? cur?.look;
    const look: [number, number] =
      Array.isArray(rawLook) && rawLook.length >= 2 ? [rawLook[0], rawLook[1]] : [0, 0];
    return { pos, mode, timeS, look };
  } catch {
    return { pos: { ts0: 0, s: 0, u: 0, h: 0 }, mode: 'walk', timeS: 0, look: [0, 0] };
  }
}
