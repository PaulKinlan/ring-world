import type { RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../../keyboard-guards.ts';
import type { CoExplorerActivityState } from '../activity.ts';
import type {
  LivePresenceClient,
  LivePresenceClientOptions,
  LivePresenceStatus,
  LivePresenceVisibility,
  LocalExplorerSample,
} from '../client.ts';
import type { CoExplorerRosterEntry, PresenceStripClassification } from '../coexplore.ts';
import type { PresenceMoveMode } from '../wire.ts';
import { LIVE_PRESENCE_HOTKEY_CODE } from './styles.ts';

export interface AttachLivePresenceOptions
  extends Omit<LivePresenceClientOptions, 'ringKey' | 'circumferenceM' | 'sharedMode'> {
  /** Override pathname detection (tests). Default `location.pathname`. */
  readonly pathname?: string;
  /** Override query string for `/r/` <-> `/w/` toggle & invite builder. Default `location.search`. */
  readonly search?: string;
  /** Override URL hash for `/r/` <-> `/w/` toggle & invite builder. Default `location.hash`. */
  readonly hash?: string;
  /** Override `Document` for pill & event dispatch. Default `globalThis.document`. */
  readonly doc?: Document | null;
  /** Override `Window` for timers & hotkeys. Default `globalThis.window`. */
  readonly win?: Window | null;
  /** Override navigation handler for `/r/` <-> `/w/` mode switching (tests). */
  readonly navigate?: (relativeUrl: string) => void;
  /** Override clipboard copy handler for 1-click `/w/` invite URL (tests). */
  readonly copyText?: (text: string) => Promise<boolean> | boolean;
  /** Disable automatic timer ticks in deterministic unit tests (default `false`). */
  readonly manualTickOnly?: boolean;
  /** Open the Solo `/r/` or Shared `/w/` pill immediately upon attach (used by lazy `Alt+Shift+P` activation). */
  readonly startVisible?: boolean;
  /** Keep resting trigger visibility allowed (bare `/` passes `false` until opened via hotkey or Tools). */
  readonly mountTrigger?: boolean;
}

export interface LivePresenceController {
  readonly client: LivePresenceClient;
  status(): LivePresenceStatus;
  setVisibility(visibility: LivePresenceVisibility): void;
  setHideAgents(hide: boolean): void;
  isRosterOpen(): boolean;
  toggleRoster(): boolean;
  getModeToggleUrl(): string | null;
  getInviteUrl(): string | null;
  getAgentCliJoinCommand(): string | null;
  getActivity(): CoExplorerActivityState;
  getStripClassification(): PresenceStripClassification;
  getRoster(): readonly CoExplorerRosterEntry[];
  handleWakeup(): void;
  tickNow(): void;
  stop(): void;
}

/** Computes `ringKey(spec)` safely, returning `''` for invalid or missing specs. */
export function safeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

/** Resolves explicit or current `location.pathname`. */
export function resolvePathname(explicit: string | undefined): string {
  if (typeof explicit === 'string') return explicit;
  try {
    return globalThis.location?.pathname ?? '/';
  } catch {
    return '/';
  }
}

/** Resolves explicit or current `location.search`. */
export function resolveSearch(explicit: string | undefined, win: Window | null): string {
  if (typeof explicit === 'string') return explicit;
  try {
    return win?.location?.search ?? globalThis.location?.search ?? '';
  } catch {
    return '';
  }
}

/** Resolves explicit or current `location.hash`. */
export function resolveHash(explicit: string | undefined, win: Window | null): string {
  if (typeof explicit === 'string') return explicit;
  try {
    return win?.location?.hash ?? globalThis.location?.hash ?? '';
  } catch {
    return '';
  }
}

/** Resolves explicit or current `location.origin`, defaulting to `https://arcward.app`. */
export function resolveOrigin(explicit: string | undefined, win: Window | null): string {
  if (typeof explicit === 'string' && explicit.trim()) return explicit;
  try {
    return win?.location?.origin ?? globalThis.location?.origin ?? 'https://arcward.app';
  } catch {
    return 'https://arcward.app';
  }
}

function readMoveMode(rawMode: unknown): PresenceMoveMode {
  if (
    rawMode === 'walk' ||
    rawMode === 'glide' ||
    rawMode === 'fly' ||
    rawMode === 'flycycle' ||
    rawMode === 'ship'
  ) {
    return rawMode;
  }
  return 'walk';
}

/** Invokes a callback inside an error-isolating boundary. */
export function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate listener/DOM/callback throws during boot, update, and teardown.
  }
}

/** Reads the local player pose sample from `app.readLiveView` / `app.readCurrentView`. */
export function readAppSample(
  app: Pick<App, 'readLiveView' | 'readCurrentView'> | null | undefined,
): LocalExplorerSample | null {
  if (!app) return null;
  let view: { pos?: LocalExplorerSample['pos']; look?: readonly number[]; mode?: unknown } | null =
    null;
  if (typeof app.readLiveView === 'function') {
    try {
      view = app.readLiveView() ?? null;
    } catch {
      view = null;
    }
  }
  if (!view?.pos && typeof app.readCurrentView === 'function') {
    try {
      view = app.readCurrentView() ?? null;
    } catch {
      view = null;
    }
  }
  if (!view?.pos || typeof view.pos !== 'object' || Array.isArray(view.pos)) return null;
  const look = view.look;
  const yaw = Array.isArray(look) && Number.isFinite(look[0]) ? look[0] : 0;
  const pitch = Array.isArray(look) && Number.isFinite(look[1]) ? look[1] : 0;
  return {
    pos: view.pos,
    yaw,
    pitch,
    mode: readMoveMode((view as { mode?: unknown }).mode),
  };
}

/** Removes all children from an element, supporting both native DOM and lightweight test stubs. */
export function clearElementChildren(el: HTMLElement): void {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren();
    return;
  }
  while (el.lastChild && typeof el.removeChild === 'function') {
    el.removeChild(el.lastChild);
  }
  const stub = el as unknown as { children?: unknown[] };
  if (Array.isArray(stub.children)) {
    stub.children.length = 0;
  }
}

/** Copies text via `navigator.clipboard.writeText`, falling back to a temporary textarea copy. */
export async function copyTextWithFallback(
  win: Window | null,
  doc: Document | null,
  text: string,
): Promise<boolean> {
  try {
    if (typeof win?.navigator?.clipboard?.writeText === 'function') {
      await win.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard API unavailable; fall back to textarea execCommand.
  }
  if (
    doc &&
    typeof doc.createElement === 'function' &&
    doc.body &&
    typeof doc.body.appendChild === 'function' &&
    typeof doc.execCommand === 'function'
  ) {
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    doc.body.appendChild(ta);
    try {
      ta.select();
      return Boolean(doc.execCommand('copy'));
    } catch {
      return false;
    } finally {
      ta.remove();
    }
  }
  return false;
}

/** Returns true while Clean View (`?clean=1` / `.aw-clean`) is active on `doc`. */
export function isCleanViewActive(doc: Document | null): boolean {
  if (doc?.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc?.body?.classList?.contains('aw-clean')) return true;
  try {
    if (doc?.querySelector?.('.aw-ui.aw-clean') != null) return true;
    if (doc?.querySelector?.('.aw-clean') != null) return true;
  } catch {
    // Ignore stub doc errors.
  }
  return false;
}

/** Guards `Alt+Shift+P` against IME, repeat, editables, open modals, and Clean View. */
export function shouldToggleLivePresencePill(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e) return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== LIVE_PRESENCE_HOTKEY_CODE) return false;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i] ?? null)) return false;
        }
      }
    } catch {
      // Ignore composedPath throws on synthetic keyboard events.
    }
  }
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc?.activeElement ?? null)) {
    return false;
  }
  try {
    if (hasOpenModalDialog(doc)) return false;
  } catch {
    // Ignore stub doc errors.
  }
  if (isCleanViewActive(doc ?? null)) return false;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return false;
    } catch {
      // Ignore stub doc errors.
    }
  }
  return true;
}
