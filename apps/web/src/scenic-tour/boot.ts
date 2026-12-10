// Lazy-loaded `?flags=scenic-tour` controller & minimal WCAG 2.2 AA Tour Bar:
// Drives a 5-stop world-aware scenic flyover for Open Ringworlds & O'Neill Cylinders with
// smooth Catmull-Rom spline camera motion, instant player take-over on WASD/drag/tap,
// discrete reduced-motion viewpoint stepping, strict `/w/` AG3 read-only guard,
// collision-free `Alt+Shift+U` hotkey, and capture-phase `Escape` close.
import type { Ground, RingPos, RingSpec } from '@arcward/core';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  createScenicTourDirector,
  SCENIC_TOUR_PACE_LABELS,
  SCENIC_TOUR_PACES,
  type ScenicTourDirector,
  type ScenicTourPace,
  type ScenicTourPauseReason,
  type ScenicTourPose,
  type ScenicTourSnapshot,
} from './director.ts';
import {
  buildScenicTourRoute,
  buildScenicTourShareUrl,
  formatScenicLegDistance,
  SCENIC_ALTITUDE_PROFILE_LABELS,
  SCENIC_ALTITUDE_PROFILES,
  SCENIC_TOUR_HOTKEY_CODE,
  type ScenicAltitudeProfile,
  type ScenicTourRoute,
} from './routes.ts';

export const SCENIC_TOUR_STATUS_EVENT = 'arcward:scenic-tour-status';
export const SCENIC_TOUR_TICK_MS = 60;

const STYLE_ID = 'aw-scenic-tour-styles';
const TAKEOVER_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

const styleRefCounts = new WeakMap<Document, number>();

export interface ScenicTourController {
  readonly open: boolean;
  readonly playing: boolean;
  readonly pace: ScenicTourPace;
  readonly altitudeProfile: ScenicAltitudeProfile;
  readonly isSharedWorld: boolean;
  readonly route: ScenicTourRoute | null;
  setOpen(next: boolean): void;
  setPace(pace: ScenicTourPace): void;
  setAltitudeProfile(profile: ScenicAltitudeProfile): void;
  getTourShareUrl(): string | null;
  copyTourLink(): Promise<boolean>;
  play(): boolean;
  pause(reason?: ScenicTourPauseReason): void;
  togglePlay(): boolean;
  next(): void;
  prev(): void;
  goTo(index: number): void;
  step(dtS?: number): void;
  snapshot(): ScenicTourSnapshot | null;
  stop(): void;
}

export interface AttachScenicTourOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly pathname?: string;
  readonly baseHref?: string;
  readonly tickMs?: number;
  readonly autoStartLoop?: boolean;
  readonly initialOpen?: boolean;
  readonly reducedMotion?: boolean;
  readonly pace?: ScenicTourPace;
  readonly altitudeProfile?: ScenicAltitudeProfile;
  readonly ground?: Ground | null;
  readonly route?: ScenicTourRoute;
  readonly copyText?: (text: string) => Promise<void> | void;
}

export function isSharedWorldPath(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false;
  return pathname === '/w' || pathname.startsWith('/w/');
}

const NO_ACTIVE_DOC = {} as Document;

export function isScenicCleanViewActive(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Minimal DOM stubs may throw on classList access.
  }
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('.aw-ui.aw-clean') != null || doc.querySelector('.aw-clean') != null;
  } catch {
    return false;
  }
}

const isCleanViewActive = isScenicCleanViewActive;

function hasOpenModalOrAriaDialog(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Ignore errors from incomplete test Document mocks.
  }
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('[aria-modal="true"]:not([hidden])') !== null;
  } catch {
    return false;
  }
}

function isEditableRoleElement(target: EventTarget | null | undefined): boolean {
  if (!target || typeof (target as Element).getAttribute !== 'function') return false;
  try {
    const role = (target as Element).getAttribute('role')?.toLowerCase();
    return role === 'textbox' || role === 'searchbox' || role === 'combobox';
  } catch {
    return false;
  }
}

function isAnyEditableTarget(e: KeyboardEvent, doc?: Document): boolean {
  if (isEditableKeyTarget(e.target, NO_ACTIVE_DOC) || isEditableRoleElement(e.target)) return true;
  try {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : undefined;
    if (Array.isArray(path)) {
      for (const node of path) {
        if (node && (isEditableKeyTarget(node, NO_ACTIVE_DOC) || isEditableRoleElement(node))) {
          return true;
        }
      }
    }
  } catch {
    // Ignore errors on synthetic events without full composedPath support.
  }
  try {
    const activeEl = doc?.activeElement;
    if (
      activeEl &&
      (isEditableKeyTarget(activeEl, NO_ACTIVE_DOC) || isEditableRoleElement(activeEl))
    ) {
      return true;
    }
  } catch {
    // Ignore errors on minimal Document mocks.
  }
  return false;
}

export function shouldToggleScenicTourKey(e: KeyboardEvent, doc?: Document): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== SCENIC_TOUR_HOTKEY_CODE) return false;
  if (isAnyEditableTarget(e, doc)) return false;
  if (doc && (hasOpenModalOrAriaDialog(doc) || isCleanViewActive(doc))) return false;
  return true;
}

export function isPlayerTakeoverKey(e: KeyboardEvent): boolean {
  if (e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return false;
  if (isEditableKeyTarget(e.target, NO_ACTIVE_DOC) || isEditableRoleElement(e.target)) return false;
  return TAKEOVER_CODES.has(e.code);
}

function readPlayerPos(app: App): RingPos {
  try {
    const live = app.readLiveView?.();
    if (live?.pos) return live.pos;
  } catch {
    // Isolate live view read errors.
  }
  try {
    const cur = app.readCurrentView?.();
    if (cur?.pos) return cur.pos;
  } catch {
    // Isolate current view read errors.
  }
  return { ts0: 0, s: 0, u: 0, h: 12 };
}

function readReducedMotion(win: Window | undefined, override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  try {
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export const SCENIC_TOUR_CSS = `
.aw-st-root {
  position: fixed;
  left: 50%;
  bottom: 68px;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
  pointer-events: none;
}
.aw-st-root[data-open="true"],
.aw-st-root:has([data-open="true"]),
.aw-st-root:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
body:where(:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-st-root {
  bottom: 106px;
}
body:where(:has(.aw-toast.aw-show)) .aw-st-root {
  bottom: 112px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-st-root {
  bottom: 120px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-st-root {
  bottom: 156px;
}
body:where(:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-st-root {
  bottom: 168px;
}
body:where(:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-st-root {
  bottom: 204px;
}
html.aw-clean .aw-st-root,
body.aw-clean .aw-st-root,
.aw-clean .aw-st-root,
body:has(.aw-ui.aw-clean) .aw-st-root,
.aw-ui.aw-clean .aw-st-root {
  display: none;
}
.aw-st-bar,
.aw-st-pill {
  pointer-events: auto;
  background: rgba(11, 18, 32, 0.92);
  border: 1px solid rgba(118, 184, 255, 0.42);
  border-radius: 999px;
  color: #f0f6fc;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
}
.aw-st-bar {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  box-sizing: border-box;
  max-width: calc(100dvw - 24px);
}
@media (min-width: 981px) and (max-width: 1760px) {
  .aw-st-bar {
    flex-wrap: wrap;
    justify-content: center;
    border-radius: 18px;
    max-width: max(320px, calc(100dvw - 728px));
  }
}
@media (max-width: 980px) {
  .aw-st-bar {
    flex-wrap: wrap;
    justify-content: center;
    border-radius: 18px;
  }
}
.aw-st-bar[hidden],
.aw-st-pill[hidden],
.aw-st-sub[hidden],
.aw-st-copy-status[hidden] {
  display: none;
}
.aw-st-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 6px 14px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.aw-st-btn {
  min-height: 30px;
  min-width: 30px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(140, 185, 240, 0.36);
  background: rgba(20, 34, 58, 0.94);
  color: #f2f7ff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.aw-st-btn[aria-pressed="true"] {
  background: rgba(34, 92, 140, 0.96);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-st-copy-btn {
  background: #075985;
  border-color: rgba(126, 231, 255, 0.65);
  color: #f8fafc;
}
.aw-st-btn:hover,
.aw-st-pill:hover {
  background: rgba(28, 46, 78, 0.96);
  border-color: rgba(126, 200, 255, 0.78);
}
.aw-st-copy-btn:hover {
  background: #0369a1;
  border-color: #7ee7ff;
}
.aw-st-btn:focus-visible,
.aw-st-pill:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-st-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.aw-st-label {
  font-size: 12px;
  font-weight: 600;
  color: #eef6ff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 220px;
  font-variant-numeric: tabular-nums;
}
.aw-st-sub {
  pointer-events: auto;
  box-sizing: border-box;
  margin: 0;
  padding: 4px 12px;
  border-radius: 999px;
  background: rgba(11, 18, 32, 0.88);
  border: 1px solid rgba(118, 184, 255, 0.26);
  color: #cde0f5;
  font-size: 11px;
  text-align: center;
  max-width: min(560px, calc(100dvw - 28px));
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.aw-st-copy-status {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.aw-st-pace,
.aw-st-alt {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  border: 1px solid rgba(140, 185, 240, 0.28);
  background: rgba(8, 14, 24, 0.72);
}
.aw-st-pace-btn,
.aw-st-alt-btn {
  min-height: 26px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: #dbeafe;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.aw-st-pace-btn:hover,
.aw-st-alt-btn:hover {
  background: rgba(28, 46, 78, 0.9);
  color: #ffffff;
}
.aw-st-pace-btn[aria-pressed="true"],
.aw-st-alt-btn[aria-pressed="true"] {
  background: #075985;
  border-color: #7ee7ff;
  color: #f8fafc;
}
.aw-st-pace-btn:focus-visible,
.aw-st-alt-btn:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
@media (max-width: 600px) {
  .aw-st-btn,
  .aw-st-pace-btn,
  .aw-st-alt-btn {
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-st-btn,
  .aw-st-pill,
  .aw-st-pace-btn,
  .aw-st-alt-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-st-bar,
  .aw-st-pace,
  .aw-st-alt,
  .aw-st-sub {
    forced-color-adjust: auto;
    border: 1px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-st-pill,
  .aw-st-pill:hover:not(:disabled),
  .aw-st-btn,
  .aw-st-btn:hover:not(:disabled),
  .aw-st-copy-btn,
  .aw-st-copy-btn:hover:not(:disabled),
  .aw-st-pace-btn,
  .aw-st-pace-btn:hover:not(:disabled),
  .aw-st-alt-btn,
  .aw-st-alt-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-st-btn:disabled,
  .aw-st-btn:disabled:hover,
  .aw-st-copy-btn:disabled,
  .aw-st-copy-btn:disabled:hover,
  .aw-st-pace-btn:disabled,
  .aw-st-pace-btn:disabled:hover,
  .aw-st-alt-btn:disabled,
  .aw-st-alt-btn:disabled:hover {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-st-btn[aria-pressed="true"],
  .aw-st-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-st-btn[aria-pressed="true"]:focus-visible,
  .aw-st-pace-btn[aria-pressed="true"],
  .aw-st-pace-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-st-pace-btn[aria-pressed="true"]:focus-visible,
  .aw-st-alt-btn[aria-pressed="true"],
  .aw-st-alt-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-st-alt-btn[aria-pressed="true"]:focus-visible {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-st-label {
    color: inherit;
  }
  .aw-st-pill:focus-visible,
  .aw-st-btn:focus-visible,
  .aw-st-copy-btn:focus-visible,
  .aw-st-pace-btn:focus-visible,
  .aw-st-alt-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

function ensureStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = SCENIC_TOUR_CSS;
  (doc.head ?? doc.documentElement ?? doc.body)?.appendChild(style);
}

function releaseStyles(doc: Document): void {
  const next = (styleRefCounts.get(doc) ?? 0) - 1;
  if (next <= 0) {
    styleRefCounts.delete(doc);
    doc.getElementById(STYLE_ID)?.remove();
  } else {
    styleRefCounts.set(doc, next);
  }
}

function createButton(doc: Document, label: string, className: string): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  return btn;
}

function isDocHidden(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    return doc.hidden === true || doc.visibilityState === 'hidden';
  } catch {
    return false;
  }
}

export function attachScenicTour(
  app: App,
  opts: AttachScenicTourOptions = {},
): ScenicTourController {
  const safeOpts: AttachScenicTourOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const rawTickMs =
    typeof safeOpts.tickMs === 'number' && Number.isFinite(safeOpts.tickMs)
      ? Math.floor(safeOpts.tickMs)
      : SCENIC_TOUR_TICK_MS;
  const tickMs = Math.max(30, Math.min(60_000, rawTickMs));
  const autoStartLoop = safeOpts.autoStartLoop ?? true;

  const initialPathname =
    safeOpts.pathname ??
    (typeof win?.location?.pathname === 'string' ? win.location.pathname : '/r/');
  let sharedWorld = isSharedWorldPath(initialPathname);
  let activeSpec: RingSpec | undefined = app.spec;
  let tourOrigin: RingPos = readPlayerPos(app);
  let altitudeProfile: ScenicAltitudeProfile =
    safeOpts.altitudeProfile ?? safeOpts.route?.altitudeProfile ?? 'vista-cruise';
  let route: ScenicTourRoute | null =
    safeOpts.route ??
    (activeSpec
      ? buildScenicTourRoute(activeSpec, tourOrigin, {
          ground: safeOpts.ground,
          altitudeProfile,
        })
      : null);
  let open = safeOpts.initialOpen ?? true;
  let flyModeSent = false;
  let stopped = false;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  const director: ScenicTourDirector | null =
    route && activeSpec
      ? createScenicTourDirector(route, activeSpec, {
          reducedMotion: readReducedMotion(win, safeOpts.reducedMotion),
          pace: safeOpts.pace,
        })
      : null;

  function ensureFlyMode(): void {
    if (sharedWorld || !app.sim || flyModeSent) return;
    flyModeSent = true;
    try {
      app.sim.send({ v: 1, type: 'setMode', mode: 'fly' });
    } catch {
      // Ignore sim send throws during teardown.
    }
  }

  function applyPose(pose: ScenicTourPose): boolean {
    if (sharedWorld || !app.sim) return false;
    ensureFlyMode();
    try {
      app.sim.send({
        v: 1,
        type: 'teleport',
        pos: pose.pos,
        look: [pose.look[0], pose.look[1]],
      });
      return true;
    } catch {
      return false;
    }
  }

  function dispatchStatus(): void {
    if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    const snap = director?.snapshot() ?? null;
    try {
      doc.dispatchEvent(
        new CustomEvent(SCENIC_TOUR_STATUS_EVENT, {
          detail: {
            open,
            playing: snap?.playing ?? false,
            pace: snap?.pace ?? 'scenic',
            altitudeProfile,
            stopIndex: snap?.stopIndex ?? 0,
            stopCount: snap?.stopCount ?? 0,
            label: snap?.currentStop.label ?? '',
            legDistanceM: snap?.legDistanceM ?? 0,
            legEtaS: snap?.legEtaS ?? 0,
            title: route?.title ?? '',
            generatorId: route?.generatorId ?? '',
            sharedWorld,
          },
        }),
      );
    } catch {
      // Ignore event dispatch throws on custom document stubs.
    }
  }

  let root: HTMLDivElement | null = null;
  let bar: HTMLElement | null = null;
  let pill: HTMLButtonElement | null = null;
  let prevBtn: HTMLButtonElement | null = null;
  let playBtn: HTMLButtonElement | null = null;
  let nextBtn: HTMLButtonElement | null = null;
  let copyBtn: HTMLButtonElement | null = null;
  let closeBtn: HTMLButtonElement | null = null;
  let labelEl: HTMLSpanElement | null = null;
  let subEl: HTMLParagraphElement | null = null;
  let copyStatusEl: HTMLSpanElement | null = null;
  const paceButtons = new Map<ScenicTourPace, HTMLButtonElement>();
  const altButtons = new Map<ScenicAltitudeProfile, HTMLButtonElement>();

  function isInsideTourUi(target: EventTarget | null): boolean {
    if (!root || !target || typeof target !== 'object') return false;
    if (typeof root.contains === 'function') {
      try {
        return root.contains(target as Node);
      } catch {
        return false;
      }
    }
    return target === root;
  }

  function renderHud(): void {
    if (!root || !bar || !pill) return;
    const snap = director?.snapshot() ?? null;
    bar.hidden = !open;
    pill.hidden = open;
    pill.setAttribute('aria-expanded', open ? 'true' : 'false');

    if (prevBtn) prevBtn.disabled = !snap;
    if (nextBtn) nextBtn.disabled = !snap;
    if (copyBtn) copyBtn.disabled = !snap || !activeSpec;
    if (playBtn) {
      const canPlay = Boolean(snap && !sharedWorld && app.sim);
      playBtn.disabled = !canPlay;
      playBtn.setAttribute('aria-pressed', snap?.playing ? 'true' : 'false');
      playBtn.textContent = snap?.playing ? 'Pause' : 'Play';
      playBtn.title = sharedWorld
        ? 'Solo /r/ worlds only (AG3)'
        : snap?.playing
          ? 'Pause guided flyover'
          : 'Start guided flyover';
    }
    if (labelEl) {
      labelEl.textContent = snap
        ? `Stop ${snap.stopIndex + 1}/${snap.stopCount} · ${snap.currentStop.label}`
        : 'Scenic Tour';
    }
    const activePace = snap?.pace ?? 'scenic';
    for (const [paceId, btn] of paceButtons) {
      btn.setAttribute('aria-pressed', paceId === activePace ? 'true' : 'false');
    }
    for (const [profileId, btn] of altButtons) {
      btn.setAttribute('aria-pressed', profileId === altitudeProfile ? 'true' : 'false');
    }
    if (subEl) {
      subEl.hidden = !open || !snap;
      if (snap) {
        const paceLabel = SCENIC_TOUR_PACE_LABELS[snap.pace];
        const altLabel = SCENIC_ALTITUDE_PROFILE_LABELS[altitudeProfile];
        const legText = `Next ${formatScenicLegDistance(snap.legDistanceM)} · ETA ${snap.legEtaS}s`;
        if (sharedWorld) {
          subEl.textContent = `${snap.currentStop.subtitle} · ${legText} · Read-only preview on /w/ shared world (AG3)`;
        } else if (snap.pauseReason === 'player-takeover') {
          subEl.textContent = `${snap.currentStop.subtitle} · ${legText} · Paused for manual control`;
        } else if (snap.reducedMotion && snap.playing) {
          subEl.textContent = `${snap.currentStop.subtitle} · ${altLabel} · ${paceLabel} pace · ${legText} · Reduced-motion calm viewpoint mode`;
        } else {
          subEl.textContent = `${snap.currentStop.subtitle} · ${altLabel} · ${paceLabel} pace · ${legText}`;
        }
      }
    }
  }

  if (doc?.body) {
    ensureStyles(doc);
    root = doc.createElement('div');
    root.className = 'aw-st-root';
    root.dataset.panel = 'scenic-tour';

    subEl = doc.createElement('p');
    subEl.className = 'aw-st-sub';
    subEl.setAttribute('aria-live', 'polite');

    bar = doc.createElement('section');
    bar.className = 'aw-st-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Scenic Tour Controls');

    prevBtn = createButton(doc, 'Prev', 'aw-st-btn');
    prevBtn.setAttribute('aria-label', 'Previous scenic stop');
    prevBtn.addEventListener('click', () => controller.prev());

    playBtn = createButton(doc, 'Play', 'aw-st-btn');
    playBtn.addEventListener('click', () => controller.togglePlay());

    labelEl = doc.createElement('span');
    labelEl.className = 'aw-st-label';

    nextBtn = createButton(doc, 'Next', 'aw-st-btn');
    nextBtn.setAttribute('aria-label', 'Next scenic stop');
    nextBtn.addEventListener('click', () => controller.next());

    const altGroup = doc.createElement('div');
    altGroup.className = 'aw-st-alt';
    altGroup.setAttribute('role', 'group');
    altGroup.setAttribute('aria-label', 'Tour altitude profile');
    for (const profileId of SCENIC_ALTITUDE_PROFILES) {
      const aBtn = createButton(doc, SCENIC_ALTITUDE_PROFILE_LABELS[profileId], 'aw-st-alt-btn');
      aBtn.dataset.altProfile = profileId;
      aBtn.setAttribute('aria-pressed', profileId === altitudeProfile ? 'true' : 'false');
      aBtn.addEventListener('click', () => controller.setAltitudeProfile(profileId));
      altButtons.set(profileId, aBtn);
      altGroup.appendChild(aBtn);
    }

    const paceGroup = doc.createElement('div');
    paceGroup.className = 'aw-st-pace';
    paceGroup.setAttribute('role', 'group');
    paceGroup.setAttribute('aria-label', 'Tour pace');
    for (const paceId of SCENIC_TOUR_PACES) {
      const pBtn = createButton(doc, SCENIC_TOUR_PACE_LABELS[paceId], 'aw-st-pace-btn');
      pBtn.dataset.pace = paceId;
      pBtn.setAttribute(
        'aria-pressed',
        paceId === (director?.snapshot().pace ?? 'scenic') ? 'true' : 'false',
      );
      pBtn.addEventListener('click', () => controller.setPace(paceId));
      paceButtons.set(paceId, pBtn);
      paceGroup.appendChild(pBtn);
    }

    copyBtn = createButton(doc, 'Copy Link', 'aw-st-btn aw-st-copy-btn');
    copyBtn.dataset.action = 'copy-tour-link';
    copyBtn.setAttribute('aria-label', 'Copy shareable Scenic Tour link');
    copyBtn.addEventListener('click', () => {
      void controller.copyTourLink();
    });

    copyStatusEl = doc.createElement('span');
    copyStatusEl.className = 'aw-st-copy-status';
    copyStatusEl.dataset.stCopyStatus = 'true';
    copyStatusEl.setAttribute('role', 'status');
    copyStatusEl.setAttribute('aria-live', 'polite');

    closeBtn = createButton(doc, 'Hide', 'aw-st-btn');
    closeBtn.setAttribute('aria-label', 'Hide Scenic Tour bar');
    closeBtn.addEventListener('click', () => controller.setOpen(false));

    bar.append(prevBtn, playBtn, labelEl, nextBtn, altGroup, paceGroup, copyBtn, closeBtn);

    pill = createButton(doc, 'Scenic Tour · Alt+Shift+U', 'aw-st-pill');
    pill.addEventListener('click', () => controller.setOpen(true));

    root.append(subEl, bar, pill, copyStatusEl);
    doc.body.appendChild(root);
  }

  // Capture-phase keyboard handler: handles Escape close, Alt+Shift+U toggle, and instant WASD take-over.
  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (
      (e.key === 'Escape' || e.code === 'Escape') &&
      !e.altKey &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      open
    ) {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
      if (isAnyEditableTarget(e, doc) || hasOpenModalOrAriaDialog(doc) || isCleanViewActive(doc)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      controller.setOpen(false);
      pill?.focus?.();
      return;
    }
    if (shouldToggleScenicTourKey(e, doc)) {
      e.preventDefault();
      e.stopPropagation();
      controller.setOpen(!open);
      return;
    }
    if (director?.snapshot().playing && isPlayerTakeoverKey(e)) {
      controller.pause('player-takeover');
    }
  };

  const onPointerTakeover = (e: Event): void => {
    if (stopped || !director?.snapshot().playing) return;
    if (isInsideTourUi(e.target)) return;
    controller.pause('player-takeover');
  };

  win?.addEventListener('keydown', onKeyDown, true);
  win?.addEventListener('pointerdown', onPointerTakeover, true);
  win?.addEventListener('touchstart', onPointerTakeover, true);
  win?.addEventListener('wheel', onPointerTakeover, true);

  let mql: MediaQueryList | null = null;
  const onMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    director?.setReducedMotion(ev.matches);
    renderHud();
  };
  if (typeof safeOpts.reducedMotion !== 'boolean' && typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      mql.addEventListener?.('change', onMotionChange);
    } catch {
      mql = null;
    }
  }

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app.onRingChange?.((next: AppRingUpdate) => {
      if (stopped || !next?.spec) return;
      activeSpec = next.spec;
      tourOrigin = next.spawn;
      flyModeSent = false;
      sharedWorld = isSharedWorldPath(
        typeof win?.location?.pathname === 'string' ? win.location.pathname : initialPathname,
      );
      route = buildScenicTourRoute(next.spec, next.spawn, {
        ground: safeOpts.ground,
        altitudeProfile,
      });
      director?.setRoute(route, next.spec);
      renderHud();
      dispatchStatus();
    });
  } catch {
    unsubRing = undefined;
  }

  async function writeClipboardText(text: string): Promise<boolean> {
    if (typeof safeOpts.copyText === 'function') {
      try {
        await safeOpts.copyText(text);
        return true;
      } catch {
        return false;
      }
    }
    const nav = win?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
    if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
      try {
        await nav.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback below.
      }
    }
    if (doc?.body && typeof doc.execCommand === 'function') {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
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

  const timerId =
    autoStartLoop && win && typeof win.setInterval === 'function'
      ? win.setInterval(() => {
          if (stopped || isDocHidden(doc)) return;
          controller.step(tickMs / 1000);
        }, tickMs)
      : null;
  if (timerId !== null) {
    (timerId as unknown as { unref?: () => void }).unref?.();
  }

  const controller: ScenicTourController = {
    get open(): boolean {
      return open;
    },
    get playing(): boolean {
      return director?.snapshot().playing ?? false;
    },
    get pace(): ScenicTourPace {
      return director?.snapshot().pace ?? 'scenic';
    },
    get altitudeProfile(): ScenicAltitudeProfile {
      return altitudeProfile;
    },
    get isSharedWorld(): boolean {
      return sharedWorld;
    },
    get route(): ScenicTourRoute | null {
      return route;
    },

    setOpen(next: boolean): void {
      if (stopped) return;
      open = Boolean(next);
      if (!open && director?.snapshot().playing) {
        director.pause('closed');
      } else if (open) {
        app.exitPointerLock?.();
      }
      renderHud();
      dispatchStatus();
    },

    setPace(nextPace: ScenicTourPace): void {
      if (stopped || !director) return;
      director.setPace(nextPace);
      renderHud();
      dispatchStatus();
    },

    setAltitudeProfile(nextProfile: ScenicAltitudeProfile): void {
      if (stopped) return;
      if (
        nextProfile !== 'ridge-skim' &&
        nextProfile !== 'vista-cruise' &&
        nextProfile !== 'high-panorama'
      ) {
        return;
      }
      altitudeProfile = nextProfile;
      if (activeSpec) {
        route = buildScenicTourRoute(activeSpec, tourOrigin, {
          ground: safeOpts.ground,
          altitudeProfile,
        });
        director?.setRoute(route, activeSpec, { preserveProgress: true });
        if (director?.snapshot().playing) {
          applyPose(director.snapshot().pose);
        }
      }
      renderHud();
      dispatchStatus();
    },

    getTourShareUrl(): string | null {
      const snap = director?.snapshot();
      if (!snap || !activeSpec) return null;
      return buildScenicTourShareUrl(activeSpec, snap.currentStop, {
        baseHref:
          safeOpts.baseHref ??
          (typeof win?.location?.href === 'string' && win.location.href.startsWith('http')
            ? win.location.href
            : undefined),
        pathname:
          typeof win?.location?.pathname === 'string' && win.location.pathname.startsWith('/')
            ? win.location.pathname
            : initialPathname,
        stopIndex: snap.stopIndex,
        pace: snap.pace,
        altitudeProfile,
      });
    },

    async copyTourLink(): Promise<boolean> {
      if (stopped) return false;
      const url = controller.getTourShareUrl();
      if (!url) return false;
      const ok = await writeClipboardText(url);
      if (stopped) return false;
      if (copyStatusEl) {
        copyStatusEl.textContent = ok
          ? `Copied Scenic Tour link for Stop ${(director?.snapshot().stopIndex ?? 0) + 1}`
          : 'Could not copy Scenic Tour link';
      }
      if (copyBtn) {
        copyBtn.textContent = ok ? 'Copied' : 'Copy Failed';
        if (copyResetTimer !== null) clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          copyResetTimer = null;
          if (!stopped && copyBtn) copyBtn.textContent = 'Copy Link';
        }, 1800);
        (copyResetTimer as unknown as { unref?: () => void }).unref?.();
      }
      return ok;
    },

    play(): boolean {
      if (stopped || !director || sharedWorld || !app.sim) return false;
      const ok = director.play();
      if (ok) {
        applyPose(director.snapshot().pose);
      }
      renderHud();
      dispatchStatus();
      return ok;
    },

    pause(reason: ScenicTourPauseReason = 'manual'): void {
      if (stopped || !director) return;
      director.pause(reason);
      renderHud();
      dispatchStatus();
    },

    togglePlay(): boolean {
      if (stopped || !director || sharedWorld || !app.sim) return false;
      const nowPlaying = director.togglePlay();
      if (nowPlaying) {
        applyPose(director.snapshot().pose);
      }
      renderHud();
      dispatchStatus();
      return nowPlaying;
    },

    next(): void {
      if (stopped || !director) return;
      const pose = director.next();
      applyPose(pose);
      renderHud();
      dispatchStatus();
    },

    prev(): void {
      if (stopped || !director) return;
      const pose = director.prev();
      applyPose(pose);
      renderHud();
      dispatchStatus();
    },

    goTo(index: number): void {
      if (stopped || !director) return;
      const pose = director.goTo(index);
      applyPose(pose);
      renderHud();
      dispatchStatus();
    },

    step(dtS = tickMs / 1000): void {
      if (stopped || !director || sharedWorld) return;
      const before = director.snapshot();
      if (!before.playing) return;
      const prevIdx = before.stopIndex;
      const pose = director.step(dtS);
      const after = director.snapshot();
      // In reduced-motion mode, only teleport when stepping onto a new stop.
      if (!after.reducedMotion || after.stopIndex !== prevIdx) {
        applyPose(pose);
      }
      if (after.stopIndex !== prevIdx) {
        renderHud();
        dispatchStatus();
      }
    },

    snapshot(): ScenicTourSnapshot | null {
      return director?.snapshot() ?? null;
    },

    stop(): void {
      if (stopped) return;
      stopped = true;
      director?.pause('closed');
      if (copyResetTimer !== null) {
        clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      if (timerId !== null && win) {
        try {
          win.clearInterval(timerId);
        } catch {
          // Ignore timer teardown errors.
        }
      }
      try {
        win?.removeEventListener('keydown', onKeyDown, true);
        win?.removeEventListener('pointerdown', onPointerTakeover, true);
        win?.removeEventListener('touchstart', onPointerTakeover, true);
        win?.removeEventListener('wheel', onPointerTakeover, true);
      } catch {
        // Ignore window teardown errors.
      }
      try {
        mql?.removeEventListener?.('change', onMotionChange);
      } catch {
        // Ignore media query teardown errors.
      }
      try {
        unsubRing?.();
      } catch {
        // Ignore ring-change disposer throws.
      }
      paceButtons.clear();
      altButtons.clear();
      try {
        root?.remove();
      } catch {
        // Ignore DOM removal errors.
      }
      root = null;
      if (doc) {
        try {
          releaseStyles(doc);
        } catch {
          // Ignore style release errors.
        }
      }
    },
  };

  renderHud();
  dispatchStatus();
  return controller;
}
