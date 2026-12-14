// App-level controller & WCAG 2.2 AA M4 Shared Worlds `/w/` co-exploration pill + roster drawer
// for `?flags=live-presence` (Multiplayer Phase-2 Live Presence: `RingPresenceDO` + Level-5
// `RegionShardDO` + `ExplorerAvatarsPass` + seamless `/r/` <-> `/w/` toggle + Human/AI co-explorer
// roster + 1-click `/w/` invite URL). Remembers shared visibility choices, enforces `/r/` zero-network
// silence, zero `innerHTML`, `#5106`-clean CSS, and collision-free `Alt+Shift+P` toggle.
import type { RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { isSharedWorldPathname } from '../shared-world/types.ts';
import {
  BUILDING_ENCLOSURE_EVENT,
  COEXPLORER_ACTIVITY_EVENTS,
  type CoExplorerActivityBadge,
  type CoExplorerActivityKind,
  type CoExplorerActivityState,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  createCoExplorerActivityTracker,
  DIG_SALVAGE_YIELD_EVENT,
  FAUNA_CALL_EVENT,
  SYSTEM_SPACE_RENDER_EVENT,
  TRANSIT_RELAY_REPAIRED_EVENT,
  TRANSIT_RIDE_EVENT,
} from './activity.ts';
import {
  createLivePresenceClient,
  type ExplorerAvatarsPayload,
  type LivePresenceClient,
  type LivePresenceClientOptions,
  type LivePresenceStatus,
  type LivePresenceVisibility,
  type LocalExplorerSample,
} from './client.ts';
import {
  buildAgentCliJoinCommand,
  buildSharedWorldInviteUrl,
  buildWorldModeToggleUrl,
  type CoExplorerRosterEntry,
  classifyPresenceOneillStrip,
  formatCoExplorerRoster,
  isSafeRelativeWorldUrl,
  isStrictCliRingKey,
  type PresenceStripClassification,
  type PresenceStripSurface,
  resolvePresenceOptionBPairCount,
  resolveStrictCliRingKey,
} from './coexplore.ts';
import {
  formatLivePresenceHealth,
  type LivePresenceHealthDisplay,
  type LivePresenceHealthTone,
} from './health.ts';
import type { PresenceMoveMode } from './wire.ts';

export {
  BUILDING_ENCLOSURE_EVENT,
  buildAgentCliJoinCommand,
  buildSharedWorldInviteUrl,
  buildWorldModeToggleUrl,
  COEXPLORER_ACTIVITY_EVENTS,
  type CoExplorerActivityBadge,
  type CoExplorerActivityKind,
  type CoExplorerActivityState,
  type CoExplorerRosterEntry,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  classifyPresenceOneillStrip,
  DIG_SALVAGE_YIELD_EVENT,
  FAUNA_CALL_EVENT,
  formatCoExplorerRoster,
  formatLivePresenceHealth,
  isSafeRelativeWorldUrl,
  isStrictCliRingKey,
  type LivePresenceHealthDisplay,
  type LivePresenceHealthTone,
  type PresenceStripClassification,
  type PresenceStripSurface,
  resolvePresenceOptionBPairCount,
  resolveStrictCliRingKey,
  SYSTEM_SPACE_RENDER_EVENT,
  TRANSIT_RELAY_REPAIRED_EVENT,
  TRANSIT_RIDE_EVENT,
};

/** CustomEvent dispatched on `document` whenever live presence status updates. */
export const LIVE_PRESENCE_EVENT = 'arcward:live-presence';
/** CustomEvent dispatched on `document` for `ExplorerAvatarsPass` (`#2435`) remote human + AI poses. */
export const EXPLORER_AVATARS_EVENT = 'arcward:explorer-avatars';
/** Collision-free hotkey (`Alt+Shift+P`) toggling the live-presence privacy/sovereignty pill. */
export const LIVE_PRESENCE_HOTKEY_CODE = 'KeyP';

export const LIVE_PRESENCE_STYLE_ID = 'aw-live-presence-style';
const TICK_INTERVAL_MS = 67; // ~15 Hz ceiling matching craft cadence

export const LIVE_PRESENCE_CSS = `
.aw-live-presence {
  box-sizing: border-box;
  position: fixed;
  left: 50%;
  top: 60px;
  transform: translateX(-50%);
  max-width: calc(100vw - 24px);
  max-width: calc(100dvw - 24px);
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 999px;
  border: 1px solid rgba(190, 214, 245, 0.38);
  background: #0b111d;
  background-color: #0b111d;
  color: #f3f7ff;
  font: 500 12px/1.2 system-ui, -apple-system, sans-serif;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.42);
}
.aw-live-presence:has(.aw-live-presence__drawer:not([hidden])) {
  z-index: 50; /* HUD ladder: open non-modal drawer (#4734) */
}
:where(body:has(.aw-oneill-pill:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-first-light:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-webmcp-pill:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-sd-host:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-se-root:not([hidden]))) .aw-live-presence {
  top: 108px;
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-webmcp-pill:not([hidden]))) .aw-live-presence,
:where(body:has(.aw-first-light:not([hidden])):has(.aw-webmcp-pill:not([hidden]))) .aw-live-presence {
  top: 152px;
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-webmcp-pill:not([hidden]))) .aw-live-presence {
  top: 196px;
}
@media (max-width: 600px) {
  .aw-live-presence {
    border-radius: 14px;
    padding: 5px 8px;
  }
}
.aw-live-presence[hidden],
html.aw-clean .aw-live-presence,
body.aw-clean .aw-live-presence,
body:has(.aw-ui.aw-clean) .aw-live-presence,
.aw-clean .aw-live-presence {
  display: none;
}
.aw-live-presence__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #8aa0bc;
  flex-shrink: 0;
}
.aw-live-presence__dot[data-state="public"] {
  background: #4be39a;
}
.aw-live-presence__label {
  white-space: nowrap;
  color: #dce7fa;
}
.aw-live-presence__health {
  white-space: nowrap;
  padding-left: 6px;
  border-left: 1px solid rgba(186, 210, 244, 0.26);
  color: #a7d8ff;
  font-variant-numeric: tabular-nums;
}
.aw-live-presence__health[hidden] {
  display: none;
}
.aw-live-presence__health[data-health="excellent"] {
  color: #7cf0b4;
}
.aw-live-presence__health[data-health="good"],
.aw-live-presence__health[data-health="connecting"] {
  color: #a7d8ff;
}
.aw-live-presence__health[data-health="degraded"] {
  color: #ffd479;
}
.aw-live-presence__health[data-health="reconnecting"],
.aw-live-presence__health[data-health="offline"] {
  color: #ffb3b8;
}
.aw-live-presence__btn {
  appearance: none;
  border: 1px solid rgba(186, 210, 244, 0.42);
  border-radius: 999px;
  padding: 3px 8px;
  background: #17243b;
  background-color: #17243b;
  color: #f5f9ff;
  font: 600 11.5px/1.2 inherit;
  cursor: pointer;
  white-space: nowrap;
}
.aw-live-presence__btn:hover:not(:disabled) {
  background: #213454;
  background-color: #213454;
  border-color: #a7d8ff;
}
.aw-live-presence__btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.aw-live-presence__btn[aria-pressed="true"] {
  background: #164e3f;
  background-color: #164e3f;
  border-color: #70e8b2;
  color: #f4fff9;
}
.aw-live-presence__btn[aria-pressed="true"]:hover:not(:disabled) {
  background: #1c624f;
  background-color: #1c624f;
  border-color: #9bf3ca;
}
.aw-live-presence__btn--primary {
  background: #075985;
  background-color: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-live-presence__btn--primary:hover:not(:disabled) {
  background: #0c6b9e;
  background-color: #0c6b9e;
  border-color: #bae6fd;
}
.aw-live-presence__btn:focus-visible {
  outline: 2px solid #8ec5ff;
  outline-offset: 2px;
}
.aw-live-presence__drawer {
  box-sizing: border-box;
  position: absolute;
  top: calc(100% + 8px);
  left: 50%;
  right: auto;
  transform: translateX(-50%);
  width: min(296px, calc(100vw - 24px));
  width: min(296px, calc(100dvw - 24px));
  max-height: calc(100vh - 220px);
  max-height: calc(100dvh - 220px);
  overflow-y: auto;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid rgba(167, 216, 255, 0.44);
  background: #0d1422;
  background-color: #0d1422;
  color: #f3f7ff;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.62);
}
.aw-live-presence__drawer[hidden] {
  display: none;
}
.aw-live-presence__drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.aw-live-presence__drawer-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #93e5ff;
}
.aw-live-presence__drawer-meta {
  margin: 0 0 8px;
  font-size: 11.5px;
  color: #cbd7ea;
}
.aw-live-presence__activity {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin: 0 0 8px;
}
.aw-live-presence__activity[hidden] {
  display: none;
}
.aw-live-presence__activity-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid #4e7aa6;
  background: #12233a;
  background-color: #12233a;
  color: #e6f4ff;
  font-size: 11px;
  font-weight: 600;
}
.aw-live-presence__roster {
  list-style: none;
  margin: 0 0 8px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.aw-live-presence__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid #26354d;
  background: #121c2e;
  background-color: #121c2e;
  font-size: 11.5px;
}
.aw-live-presence__row-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.aw-live-presence__row-name {
  font-weight: 600;
  color: #f4f7fc;
  white-space: nowrap;
}
.aw-live-presence__row-dist {
  color: #cbd7ea;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.aw-live-presence__badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  border: 1px solid #4d6487;
  background: #172338;
  background-color: #172338;
  color: #f3f7ff;
}
.aw-live-presence__badge--agent {
  background: #3d270a;
  background-color: #3d270a;
  border-color: #f5b963;
  color: #ffe8c2;
}
.aw-live-presence__badge--human {
  background: #113b2c;
  background-color: #113b2c;
  border-color: #6ce5ad;
  color: #dbffec;
}
.aw-live-presence__empty {
  margin: 0 0 8px;
  font-size: 11.5px;
  color: #cbd7ea;
}
.aw-live-presence__drawer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-live-presence__copy-status {
  margin: 6px 0 0;
  min-height: 1.15em;
  font-size: 11.5px;
  color: #86e0a2;
}
@media (prefers-reduced-motion: reduce) {
  .aw-live-presence,
  .aw-live-presence__btn,
  .aw-live-presence__drawer {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-live-presence,
  .aw-live-presence__drawer,
  .aw-live-presence__row,
  .aw-live-presence__activity-chip,
  .aw-live-presence__badge,
  .aw-live-presence__badge--agent,
  .aw-live-presence__badge--human {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
  }
  .aw-live-presence__btn,
  .aw-live-presence__btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    background-color: ButtonFace;
    color: ButtonText;
  }
  .aw-live-presence__btn[aria-pressed="true"],
  .aw-live-presence__btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-live-presence__btn--primary,
  .aw-live-presence__btn--primary:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid Highlight;
    background: Highlight;
    background-color: Highlight;
    color: HighlightText;
  }
  .aw-live-presence__btn:disabled,
  .aw-live-presence__btn--primary:disabled {
    forced-color-adjust: auto;
    border: 1px solid GrayText;
    background: ButtonFace;
    background-color: ButtonFace;
    color: GrayText;
    opacity: 1;
  }
  .aw-live-presence__health {
    border-left-color: ButtonText;
    color: CanvasText;
  }
  .aw-live-presence__drawer-title,
  .aw-live-presence__drawer-meta,
  .aw-live-presence__copy-status,
  .aw-live-presence__empty,
  .aw-live-presence__row-name,
  .aw-live-presence__row-dist {
    color: CanvasText;
  }
  .aw-live-presence__btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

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

function safeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function resolvePathname(explicit: string | undefined): string {
  if (typeof explicit === 'string') return explicit;
  try {
    return globalThis.location?.pathname ?? '/';
  } catch {
    return '/';
  }
}

function resolveSearch(explicit: string | undefined, win: Window | null): string {
  if (typeof explicit === 'string') return explicit;
  try {
    return win?.location?.search ?? globalThis.location?.search ?? '';
  } catch {
    return '';
  }
}

function resolveHash(explicit: string | undefined, win: Window | null): string {
  if (typeof explicit === 'string') return explicit;
  try {
    return win?.location?.hash ?? globalThis.location?.hash ?? '';
  } catch {
    return '';
  }
}

function resolveOrigin(explicit: string | undefined, win: Window | null): string {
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

const VISIBILITY_KEY = 'arcward.live-visibility.v1';

function savedVisibility(win: Window | null): LivePresenceVisibility | undefined {
  try {
    const value = win?.localStorage?.getItem(VISIBILITY_KEY);
    if (value == null) return undefined;
    return value === 'public' ? 'public' : 'stealth';
  } catch {
    // An unreadable preference may be a request to hide.
    return 'stealth';
  }
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate listener/DOM/callback throws during boot, update, and teardown.
  }
}

function readAppSample(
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

function clearElementChildren(el: HTMLElement): void {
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

async function copyTextWithFallback(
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
  if (doc?.documentElement?.classList?.contains('aw-clean')) return false;
  if (doc?.body?.classList?.contains('aw-clean')) return false;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return false;
      if (doc.querySelector('.aw-ui.aw-clean') != null) return false;
      if (doc.querySelector('.aw-clean') != null) return false;
    } catch {
      // Ignore stub doc errors.
    }
  }
  return true;
}

const livePresenceStyleRefs = new WeakMap<
  Document,
  { count: number; el: HTMLStyleElement | null }
>();

function acquireLivePresenceStyle(doc: Document): void {
  const existing = livePresenceStyleRefs.get(doc);
  if (existing) {
    existing.count += 1;
    return;
  }
  let el: HTMLStyleElement | null = null;
  if (!doc.getElementById?.(LIVE_PRESENCE_STYLE_ID) && doc.head) {
    el = doc.createElement('style');
    el.id = LIVE_PRESENCE_STYLE_ID;
    el.textContent = LIVE_PRESENCE_CSS;
    doc.head.appendChild(el);
  }
  livePresenceStyleRefs.set(doc, { count: 1, el });
}

function releaseLivePresenceStyle(doc: Document): void {
  const existing = livePresenceStyleRefs.get(doc);
  if (!existing) return;
  existing.count -= 1;
  if (existing.count <= 0) {
    livePresenceStyleRefs.delete(doc);
    if (existing.el) {
      existing.el.remove?.();
    } else {
      doc.getElementById?.(LIVE_PRESENCE_STYLE_ID)?.remove?.();
    }
  }
}

export function attachLivePresence(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachLivePresenceOptions = {},
): LivePresenceController {
  const safeOpts: AttachLivePresenceOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const pathname = resolvePathname(safeOpts.pathname);
  const sharedMode = isSharedWorldPathname(pathname);
  const doc = safeOpts.doc !== undefined ? safeOpts.doc : (globalThis.document ?? null);
  const win = safeOpts.win !== undefined ? safeOpts.win : (globalThis.window ?? null);
  const rawNowFn = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  const nowFn = (): number => {
    try {
      const t = rawNowFn();
      return typeof t === 'number' && Number.isFinite(t) ? t : Date.now();
    } catch {
      return Date.now();
    }
  };
  const readSampleFn =
    typeof safeOpts.readSample === 'function' ? safeOpts.readSample : () => readAppSample(app);

  let pillEl: HTMLElement | null = null;
  let dotEl: HTMLElement | null = null;
  let labelEl: HTMLElement | null = null;
  let healthEl: HTMLElement | null = null;
  let visBtn: HTMLButtonElement | null = null;
  let agentsBtn: HTMLButtonElement | null = null;
  let modeToggleBtn: HTMLButtonElement | null = null;
  let rosterBtn: HTMLButtonElement | null = null;
  let drawerEl: HTMLElement | null = null;
  let drawerMetaEl: HTMLElement | null = null;
  let activityStripEl: HTMLElement | null = null;
  let rosterListEl: HTMLUListElement | null = null;
  let emptyEl: HTMLElement | null = null;
  let copyInviteBtn: HTMLButtonElement | null = null;
  let copyCliJoinBtn: HTMLButtonElement | null = null;
  let drawerModeBtn: HTMLButtonElement | null = null;
  let copyStatusEl: HTMLElement | null = null;
  let styleAcquired = false;
  let pillVisible = sharedMode || Boolean(safeOpts.startVisible);
  let rosterOpen = false;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  let currentSpec: RingSpec | null | undefined = app?.spec;
  let currentCircumferenceM = app?.spec?.circumferenceM ?? 0;
  let currentRingSlug = safeRingKey(app?.spec);
  let stopped = false;

  const activityTracker = createCoExplorerActivityTracker();
  const seenActivityEvents = new WeakSet<Event>();

  const dispatchCustom = (name: string, detail: unknown): void => {
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
    } catch {
      // Isolate headless/stub document errors.
    }
  };

  const getModeToggleUrl = (): string | null =>
    buildWorldModeToggleUrl({
      pathname,
      search: resolveSearch(safeOpts.search, win),
      hash: resolveHash(safeOpts.hash, win),
      ringKey: currentRingSlug || app?.spec?.name || null,
      targetMode: sharedMode ? 'solo' : 'shared',
    });

  const getInviteUrl = (): string | null =>
    buildSharedWorldInviteUrl({
      origin: resolveOrigin(safeOpts.origin, win),
      pathname,
      search: resolveSearch(safeOpts.search, win),
      hash: resolveHash(safeOpts.hash, win),
      ringKey: currentRingSlug || app?.spec?.name || null,
    });

  const getAgentCliJoinCommand = (): string | null =>
    buildAgentCliJoinCommand({
      origin: resolveOrigin(safeOpts.origin, win),
      pathname,
      search: resolveSearch(safeOpts.search, win),
      ringName: currentSpec?.name ?? app?.spec?.name ?? null,
      ends: currentSpec?.ends ?? null,
      bands: currentSpec?.bands ?? null,
      generator: currentSpec?.generator ?? null,
    });

  const getActivity = (): CoExplorerActivityState => activityTracker.snapshot();

  const getStripClassification = (): PresenceStripClassification =>
    classifyPresenceOneillStrip(readSampleFn()?.pos ?? null, {
      ends: currentSpec?.ends,
      bands: currentSpec?.bands,
      generator: currentSpec?.generator,
      circumferenceM: currentCircumferenceM,
    });

  const getRoster = (): readonly CoExplorerRosterEntry[] => {
    const sample = readSampleFn();
    return formatCoExplorerRoster(
      client.actors(),
      sample?.pos ?? null,
      currentCircumferenceM,
      nowFn(),
      {
        ends: currentSpec?.ends,
        bands: currentSpec?.bands,
        generator: currentSpec?.generator,
        circumferenceM: currentCircumferenceM,
      },
    );
  };

  const renderDrawer = (st: LivePresenceStatus): void => {
    if (!drawerEl || !drawerMetaEl || !rosterListEl || !emptyEl) return;
    drawerEl.hidden = !rosterOpen;
    if (rosterBtn) {
      rosterBtn.setAttribute('aria-expanded', rosterOpen ? 'true' : 'false');
    }
    if (!rosterOpen) return;

    const reg = st.activeRegion ? `(${st.activeRegion.rs}, ${st.activeRegion.ru})` : 'offline';
    const strip = getStripClassification();
    const stripSuffix = strip.badgeLabel ? ` · ${strip.badgeLabel}` : '';
    const modeSummary = st.sharedMode
      ? `Shared /w/ · Region ${reg} · ${st.connectedShards} shard(s) · Ring: ${st.ringHumans}H ${st.ringAgents}AI${stripSuffix}`
      : `Solo /r/ (zero network) — switch to Shared /w/ to co-explore with humans & AI agents.${stripSuffix}`;
    drawerMetaEl.textContent = modeSummary;

    if (activityStripEl) {
      const activity = activityTracker.snapshot();
      clearElementChildren(activityStripEl);
      if (activity.badges.length === 0) {
        activityStripEl.hidden = true;
      } else {
        activityStripEl.hidden = false;
        if (doc && typeof doc.createElement === 'function') {
          for (const b of activity.badges) {
            const chip = doc.createElement('span');
            chip.className = 'aw-live-presence__activity-chip';
            chip.setAttribute('data-activity-kind', b.kind);
            chip.title = b.detail;
            chip.textContent = `${b.label}: ${b.detail}`;
            activityStripEl.appendChild(chip);
          }
        }
      }
    }

    if (copyCliJoinBtn) {
      copyCliJoinBtn.disabled = getAgentCliJoinCommand() === null;
    }

    const roster = getRoster();
    clearElementChildren(rosterListEl);
    if (roster.length === 0) {
      emptyEl.hidden = false;
      emptyEl.textContent = !st.sharedMode
        ? 'Presence paused on private /r/. Click Enter /w/ to join the shared world.'
        : st.unavailable
          ? 'Live presence unavailable — exploring solo.'
          : 'No nearby explorers in this 2 km region yet — copy the /w/ invite link or connect an MCP agent.';
      return;
    }

    emptyEl.hidden = true;
    if (!doc || typeof doc.createElement !== 'function') return;
    for (const entry of roster) {
      const li = doc.createElement('li');
      li.className = 'aw-live-presence__row';
      li.setAttribute('data-actor-kind', entry.actorKind);
      if (entry.stripSurface) {
        li.setAttribute('data-option-b-strip', entry.stripSurface);
      }

      const main = doc.createElement('span');
      main.className = 'aw-live-presence__row-main';

      const badge = doc.createElement('span');
      badge.className =
        entry.actorKind === 'agent'
          ? 'aw-live-presence__badge aw-live-presence__badge--agent'
          : 'aw-live-presence__badge aw-live-presence__badge--human';
      badge.textContent = entry.actorKind === 'agent' ? 'AI' : 'Human';

      const name = doc.createElement('span');
      name.className = 'aw-live-presence__row-name';
      const stripTag =
        entry.stripSurface === 'window-strip'
          ? ' · Window'
          : entry.stripSurface === 'land-strip'
            ? ' · Land'
            : '';
      name.textContent = `${entry.displayName} · ${entry.modeLabel}${stripTag}`;

      const dist = doc.createElement('span');
      dist.className = 'aw-live-presence__row-dist';
      dist.textContent = `${entry.distanceLabel} ${entry.cardinal} ${entry.bearingDeg}°`;

      main.appendChild(badge);
      main.appendChild(name);
      li.appendChild(main);
      li.appendChild(dist);
      rosterListEl.appendChild(li);
    }
  };

  const renderPill = (st: LivePresenceStatus): void => {
    if (!pillEl || !dotEl || !labelEl || !healthEl || !visBtn || !agentsBtn) return;
    pillEl.hidden = !pillVisible;
    dotEl.setAttribute('data-state', st.visibility);
    if (!st.sharedMode) {
      labelEl.textContent = 'Solo /r/ (offline)';
    } else if (st.visibility === 'stealth') {
      const total = st.nearbyHumans + st.nearbyAgents;
      labelEl.textContent = total > 0 ? `Stealth · ${total} nearby` : 'Stealth';
    } else {
      labelEl.textContent = `Public · ${st.nearbyHumans}H ${st.nearbyAgents}AI`;
    }
    const health = formatLivePresenceHealth(st);
    if (!health.text) {
      healthEl.hidden = true;
      if (healthEl.textContent !== '') healthEl.textContent = '';
      healthEl.removeAttribute('data-health');
      healthEl.title = health.title;
    } else {
      healthEl.hidden = false;
      healthEl.setAttribute('data-health', health.tone);
      healthEl.title = health.title;
      if (healthEl.textContent !== health.text) healthEl.textContent = health.text;
    }
    visBtn.textContent = st.visibility === 'public' ? 'Hide me' : 'Go Public';
    visBtn.disabled = !st.sharedMode || st.unavailable;
    agentsBtn.textContent = st.hideAgents ? 'AI Hidden' : 'AI Visible';
    agentsBtn.setAttribute('aria-pressed', st.hideAgents ? 'false' : 'true');
    if (modeToggleBtn) {
      const toggleLabel = st.sharedMode ? 'Solo /r/' : 'Enter /w/';
      modeToggleBtn.textContent = toggleLabel;
      modeToggleBtn.disabled = getModeToggleUrl() === null;
    }
    if (drawerModeBtn) {
      drawerModeBtn.textContent = st.sharedMode ? 'Switch to Solo /r/' : 'Enter Shared /w/';
      drawerModeBtn.disabled = getModeToggleUrl() === null;
    }
    if (rosterBtn) {
      const nearbyTotal = st.nearbyHumans + st.nearbyAgents;
      rosterBtn.textContent = nearbyTotal > 0 ? `Roster (${nearbyTotal})` : 'Roster';
    }
    renderDrawer(st);
  };

  const client = createLivePresenceClient({
    ...safeOpts,
    ringKey: currentRingSlug,
    circumferenceM: currentCircumferenceM,
    sharedMode,
    initialVisibility:
      safeOpts.initialVisibility ?? (sharedMode ? savedVisibility(win) : undefined),
    readSample: readSampleFn,
    onAvatarsChange: (payload: ExplorerAvatarsPayload) => {
      safeCall(() => safeOpts.onAvatarsChange?.(payload));
      // When the dedicated `net` Web Worker already fed poses directly to `ExplorerAvatarsPass`,
      // skip the redundant main-thread DOM CustomEvent + object-mapping hop.
      if (!payload.fedDirectToRender) {
        const avatars = payload.actors.map((a) => ({
          id: `${a.actorKind}:${a.entityId}`,
          actorKind: a.actorKind,
          form: a.mode === 'flycycle' || a.mode === 'ship' ? a.mode : 'explorer',
          pos: a.pos,
          yawRad: a.yaw,
          pitchRad: a.pitch,
          velS: a.vx,
          velU: a.vy,
          velH: a.vz,
        }));
        dispatchCustom(EXPLORER_AVATARS_EVENT, {
          ringKey: payload.ringKey,
          hideAgents: payload.hideAgents,
          clear: avatars.length === 0,
          avatars,
          actors: payload.actors,
        });
      }
      if (rosterOpen) renderDrawer(client.status());
    },
    onStatusChange: (status: LivePresenceStatus) => {
      renderPill(status);
      safeCall(() => safeOpts.onStatusChange?.(status));
      dispatchCustom(LIVE_PRESENCE_EVENT, status);
    },
  });

  const onVisClick = (): void => {
    if (stopped || !sharedMode) return;
    const next = client.status().visibility === 'public' ? 'stealth' : 'public';
    client.setVisibility(next);
    safeCall(() => win?.localStorage.setItem(VISIBILITY_KEY, next));
  };

  const onAgentsClick = (): void => {
    if (stopped) return;
    client.setHideAgents(!client.status().hideAgents);
  };

  const onModeToggleClick = (): void => {
    if (stopped) return;
    const url = getModeToggleUrl();
    if (!url || !isSafeRelativeWorldUrl(url)) return;
    if (safeOpts.navigate) {
      safeCall(() => safeOpts.navigate?.(url));
      return;
    }
    try {
      win?.location?.assign(url);
    } catch {
      // Ignore navigation errors in headless tests.
    }
  };

  const toggleRoster = (): boolean => {
    if (stopped) return false;
    rosterOpen = !rosterOpen;
    renderDrawer(client.status());
    return rosterOpen;
  };

  const onRosterClick = (): void => {
    toggleRoster();
  };

  const onCopyInviteClick = async (): Promise<void> => {
    if (stopped) return;
    const inviteUrl = getInviteUrl();
    if (!inviteUrl) return;
    let ok = false;
    try {
      ok = Boolean(
        safeOpts.copyText
          ? await Promise.resolve(safeOpts.copyText(inviteUrl))
          : await copyTextWithFallback(win, doc, inviteUrl),
      );
    } catch {
      ok = false;
    }
    if (stopped || !copyStatusEl) return;
    copyStatusEl.textContent = ok
      ? `Copied Shared /w/ invite URL to clipboard.`
      : `Clipboard unavailable — share ${inviteUrl}`;
    if (copyResetTimer !== null) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      if (!stopped && copyStatusEl) copyStatusEl.textContent = '';
    }, 3_500);
  };

  const onCopyCliJoinClick = async (): Promise<void> => {
    if (stopped) return;
    const cmd = getAgentCliJoinCommand();
    if (!cmd) return;
    let ok = false;
    try {
      ok = Boolean(
        safeOpts.copyText
          ? await Promise.resolve(safeOpts.copyText(cmd))
          : await copyTextWithFallback(win, doc, cmd),
      );
    } catch {
      ok = false;
    }
    if (stopped || !copyStatusEl) return;
    copyStatusEl.textContent = ok
      ? 'Copied AI Agent CLI join command to clipboard.'
      : `Clipboard unavailable — run ${cmd}`;
    if (copyResetTimer !== null) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      if (!stopped && copyStatusEl) copyStatusEl.textContent = '';
    }, 3_500);
  };

  const onActivityEvent = (ev: Event): void => {
    if (stopped || !ev || seenActivityEvents.has(ev)) return;
    seenActivityEvents.add(ev);
    const detail = (ev as CustomEvent<unknown>).detail;
    if (activityTracker.applyEvent(ev.type, detail, nowFn())) {
      if (rosterOpen) renderDrawer(client.status());
    }
  };

  const onCopyInviteButtonClick = (): void => {
    void onCopyInviteClick();
  };
  const onCopyCliJoinButtonClick = (): void => {
    void onCopyCliJoinClick();
  };

  // Mount accessible zero-innerHTML privacy, mode-toggle & co-explorer roster pill when DOM is available.
  if (doc && typeof doc.createElement === 'function' && doc.body) {
    acquireLivePresenceStyle(doc);
    styleAcquired = true;

    pillEl = doc.createElement('aside');
    pillEl.className = 'aw-live-presence';
    pillEl.setAttribute('role', 'region');
    pillEl.setAttribute('aria-label', 'Live presence privacy controls');
    pillEl.setAttribute('data-panel', 'live-presence');

    dotEl = doc.createElement('span');
    dotEl.className = 'aw-live-presence__dot';
    dotEl.setAttribute('aria-hidden', 'true');

    labelEl = doc.createElement('span');
    labelEl.className = 'aw-live-presence__label';
    labelEl.setAttribute('aria-live', 'polite');

    healthEl = doc.createElement('span');
    healthEl.className = 'aw-live-presence__health';
    healthEl.setAttribute('role', 'status');
    healthEl.setAttribute('aria-live', 'polite');
    healthEl.setAttribute('aria-atomic', 'true');
    healthEl.setAttribute('data-role', 'link-health');

    visBtn = doc.createElement('button');
    visBtn.type = 'button';
    visBtn.className = 'aw-live-presence__btn';
    visBtn.setAttribute('data-role', 'visibility-toggle');
    visBtn.addEventListener('click', onVisClick);

    agentsBtn = doc.createElement('button');
    agentsBtn.type = 'button';
    agentsBtn.className = 'aw-live-presence__btn';
    agentsBtn.setAttribute('data-role', 'agents-toggle');
    agentsBtn.addEventListener('click', onAgentsClick);

    modeToggleBtn = doc.createElement('button');
    modeToggleBtn.type = 'button';
    modeToggleBtn.className = 'aw-live-presence__btn';
    modeToggleBtn.setAttribute('data-role', 'mode-toggle');
    modeToggleBtn.addEventListener('click', onModeToggleClick);

    rosterBtn = doc.createElement('button');
    rosterBtn.type = 'button';
    rosterBtn.className = 'aw-live-presence__btn';
    rosterBtn.setAttribute('data-role', 'roster-toggle');
    rosterBtn.setAttribute('aria-expanded', 'false');
    rosterBtn.addEventListener('click', onRosterClick);

    drawerEl = doc.createElement('section');
    drawerEl.className = 'aw-live-presence__drawer';
    drawerEl.setAttribute('data-role', 'roster-drawer');
    drawerEl.setAttribute('aria-label', 'Nearby Human and AI Co-Explorers');
    drawerEl.hidden = true;

    const drawerHead = doc.createElement('div');
    drawerHead.className = 'aw-live-presence__drawer-head';
    const drawerTitle = doc.createElement('h3');
    drawerTitle.className = 'aw-live-presence__drawer-title';
    drawerTitle.textContent = 'Shared World Co-Explorers';
    drawerHead.appendChild(drawerTitle);

    drawerMetaEl = doc.createElement('p');
    drawerMetaEl.className = 'aw-live-presence__drawer-meta';
    drawerMetaEl.setAttribute('data-role', 'roster-meta');

    activityStripEl = doc.createElement('div');
    activityStripEl.className = 'aw-live-presence__activity';
    activityStripEl.setAttribute('data-role', 'activity-strip');
    activityStripEl.setAttribute('aria-label', 'Live M3/M4/M5/M6 co-explorer activity');
    activityStripEl.hidden = true;

    rosterListEl = doc.createElement('ul');
    rosterListEl.className = 'aw-live-presence__roster';
    rosterListEl.setAttribute('data-role', 'roster-list');

    emptyEl = doc.createElement('p');
    emptyEl.className = 'aw-live-presence__empty';

    const drawerActions = doc.createElement('div');
    drawerActions.className = 'aw-live-presence__drawer-actions';

    copyInviteBtn = doc.createElement('button');
    copyInviteBtn.type = 'button';
    copyInviteBtn.className = 'aw-live-presence__btn aw-live-presence__btn--primary';
    copyInviteBtn.setAttribute('data-role', 'copy-invite');
    copyInviteBtn.textContent = 'Copy /w/ Invite Link';
    copyInviteBtn.addEventListener('click', onCopyInviteButtonClick);

    copyCliJoinBtn = doc.createElement('button');
    copyCliJoinBtn.type = 'button';
    copyCliJoinBtn.className = 'aw-live-presence__btn';
    copyCliJoinBtn.setAttribute('data-role', 'copy-cli-join');
    copyCliJoinBtn.textContent = 'Copy AI Agent CLI Join';
    copyCliJoinBtn.disabled = getAgentCliJoinCommand() === null;
    copyCliJoinBtn.addEventListener('click', onCopyCliJoinButtonClick);

    drawerModeBtn = doc.createElement('button');
    drawerModeBtn.type = 'button';
    drawerModeBtn.className = 'aw-live-presence__btn';
    drawerModeBtn.setAttribute('data-role', 'drawer-mode-toggle');
    drawerModeBtn.addEventListener('click', onModeToggleClick);

    drawerActions.appendChild(copyInviteBtn);
    drawerActions.appendChild(copyCliJoinBtn);
    drawerActions.appendChild(drawerModeBtn);

    copyStatusEl = doc.createElement('p');
    copyStatusEl.className = 'aw-live-presence__copy-status';
    copyStatusEl.setAttribute('role', 'status');
    copyStatusEl.setAttribute('aria-live', 'polite');
    copyStatusEl.setAttribute('data-role', 'copy-status');

    drawerEl.appendChild(drawerHead);
    drawerEl.appendChild(drawerMetaEl);
    drawerEl.appendChild(activityStripEl);
    drawerEl.appendChild(rosterListEl);
    drawerEl.appendChild(emptyEl);
    drawerEl.appendChild(drawerActions);
    drawerEl.appendChild(copyStatusEl);

    pillEl.appendChild(dotEl);
    pillEl.appendChild(labelEl);
    pillEl.appendChild(healthEl);
    pillEl.appendChild(visBtn);
    pillEl.appendChild(agentsBtn);
    pillEl.appendChild(modeToggleBtn);
    pillEl.appendChild(rosterBtn);
    pillEl.appendChild(drawerEl);
    doc.body.appendChild(pillEl);
    renderPill(client.status());
  }

  const isCleanViewActive = (): boolean => {
    if (doc?.documentElement?.classList?.contains('aw-clean')) return true;
    if (doc?.body?.classList?.contains('aw-clean')) return true;
    try {
      if (doc?.querySelector?.('.aw-ui.aw-clean') != null) return true;
      if (doc?.querySelector?.('.aw-clean') != null) return true;
    } catch {
      // Ignore stub doc errors.
    }
    return false;
  };

  const onCaptureKeyDown = (ev: Event): void => {
    if (stopped || !rosterOpen) return;
    const ke = ev as KeyboardEvent;
    if (
      ke.defaultPrevented ||
      ke.repeat ||
      ke.isComposing ||
      ke.keyCode === 229 ||
      ke.altKey ||
      ke.shiftKey ||
      ke.ctrlKey ||
      ke.metaKey
    ) {
      return;
    }
    if (ke.code !== 'Escape' && ke.key !== 'Escape') return;
    if (hasOpenModalDialog(doc)) return;
    try {
      if (doc?.querySelector?.('dialog[open], [aria-modal="true"]:not([hidden])') != null) {
        return;
      }
    } catch {
      // Ignore stub doc errors.
    }
    ke.preventDefault?.();
    ke.stopPropagation?.();
    rosterOpen = false;
    renderDrawer(client.status());
    if (!isCleanViewActive()) {
      rosterBtn?.focus?.();
    }
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped) return;
    if (!shouldToggleLivePresencePill(ev as KeyboardEvent, doc)) return;
    (ev as KeyboardEvent).preventDefault?.();
    pillVisible = !pillVisible;
    if (!pillVisible) rosterOpen = false;
    renderPill(client.status());
  };

  const seenLifecycleEvents = new WeakSet<Event>();
  const dedupeLifecycle = (ev?: Event): boolean => {
    if (!ev || typeof ev !== 'object') return false;
    if (seenLifecycleEvents.has(ev)) return true;
    seenLifecycleEvents.add(ev);
    return false;
  };

  const onVisibilityChange = (ev?: Event): void => {
    if (stopped || dedupeLifecycle(ev)) return;
    if (doc?.visibilityState === 'visible') {
      client.handleWakeup();
    }
  };

  const onOnline = (ev?: Event): void => {
    if (stopped || dedupeLifecycle(ev)) return;
    client.handleWakeup();
  };

  const onOffline = (ev?: Event): void => {
    if (stopped || dedupeLifecycle(ev)) return;
    client.handleOffline();
  };

  const onOpenPresence = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    if (!pillVisible) {
      pillVisible = true;
      rosterOpen = true;
    } else {
      rosterOpen = !rosterOpen;
    }
    const status = client.status();
    renderPill(status);
    renderDrawer(status);
  };

  safeCall(() => win?.addEventListener?.('keydown', onCaptureKeyDown, true));
  safeCall(() => win?.addEventListener?.('keydown', onKeyDown));
  safeCall(() => doc?.addEventListener?.('arcward:open-live-presence', onOpenPresence));
  safeCall(() => win?.addEventListener?.('online', onOnline, { passive: true }));
  safeCall(() => win?.addEventListener?.('offline', onOffline, { passive: true }));
  safeCall(() =>
    doc?.addEventListener?.('visibilitychange', onVisibilityChange, { passive: true }),
  );
  for (const eventName of COEXPLORER_ACTIVITY_EVENTS) {
    safeCall(() => doc?.addEventListener?.(eventName, onActivityEvent, { passive: true }));
    safeCall(() => win?.addEventListener?.(eventName, onActivityEvent, { passive: true }));
  }

  let unsubRing: (() => void) | null = null;
  if (typeof app?.onRingChange === 'function') {
    try {
      unsubRing = app.onRingChange((update: AppRingUpdate) => {
        if (stopped) return;
        currentSpec = update?.spec;
        currentRingSlug = safeRingKey(update?.spec);
        currentCircumferenceM = update?.spec?.circumferenceM ?? 0;
        activityTracker.reset();
        client.setRing(currentRingSlug, currentCircumferenceM);
        renderPill(client.status());
      });
    } catch {
      unsubRing = null;
    }
  }

  let timerId: ReturnType<typeof setInterval> | null = null;
  if (!safeOpts.manualTickOnly && sharedMode) {
    client.tick();
    timerId = setInterval(() => {
      if (stopped || doc?.visibilityState === 'hidden') return;
      client.tick();
    }, TICK_INTERVAL_MS);
  }

  return {
    client,
    status: () => client.status(),
    setVisibility: (v) => client.setVisibility(v),
    setHideAgents: (h) => client.setHideAgents(h),
    isRosterOpen: () => rosterOpen,
    toggleRoster,
    getModeToggleUrl,
    getInviteUrl,
    getAgentCliJoinCommand,
    getActivity,
    getStripClassification,
    getRoster,
    handleWakeup: () => client.handleWakeup(),
    tickNow: () => client.tick(),
    stop(): void {
      if (stopped) return;
      stopped = true;
      activityTracker.reset();
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
      if (copyResetTimer !== null) {
        clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      if (unsubRing) {
        try {
          unsubRing();
        } catch {
          // Ignore teardown errors.
        }
        unsubRing = null;
      }
      safeCall(() => win?.removeEventListener?.('keydown', onCaptureKeyDown, true));
      safeCall(() => win?.removeEventListener?.('keydown', onKeyDown));
      safeCall(() => doc?.removeEventListener?.('arcward:open-live-presence', onOpenPresence));
      safeCall(() => win?.removeEventListener?.('online', onOnline));
      safeCall(() => win?.removeEventListener?.('offline', onOffline));
      safeCall(() => doc?.removeEventListener?.('visibilitychange', onVisibilityChange));
      for (const eventName of COEXPLORER_ACTIVITY_EVENTS) {
        safeCall(() => doc?.removeEventListener?.(eventName, onActivityEvent));
        safeCall(() => win?.removeEventListener?.(eventName, onActivityEvent));
      }
      safeCall(() => visBtn?.removeEventListener('click', onVisClick));
      safeCall(() => agentsBtn?.removeEventListener('click', onAgentsClick));
      safeCall(() => modeToggleBtn?.removeEventListener('click', onModeToggleClick));
      safeCall(() => drawerModeBtn?.removeEventListener('click', onModeToggleClick));
      safeCall(() => rosterBtn?.removeEventListener('click', onRosterClick));
      safeCall(() => copyInviteBtn?.removeEventListener('click', onCopyInviteButtonClick));
      safeCall(() => copyCliJoinBtn?.removeEventListener('click', onCopyCliJoinButtonClick));
      safeCall(() => pillEl?.remove?.());
      if (styleAcquired && doc) {
        styleAcquired = false;
        safeCall(() => releaseLivePresenceStyle(doc));
      }
      pillEl = null;
      dotEl = null;
      labelEl = null;
      healthEl = null;
      visBtn = null;
      agentsBtn = null;
      modeToggleBtn = null;
      rosterBtn = null;
      drawerEl = null;
      drawerMetaEl = null;
      activityStripEl = null;
      rosterListEl = null;
      emptyEl = null;
      copyInviteBtn = null;
      copyCliJoinBtn = null;
      drawerModeBtn = null;
      copyStatusEl = null;
      client.stop();
    },
  };
}
