// ?flags=oneill-cylinder (#2219 Option A + HUD v2):
// Interactive O'Neill cylinder habitat switcher (Closed Cylinder, Deep Cylinder, Topopolis, Open Ring)
// backed by closed analytic end-cap discs in SkyPass & HifiSkyPass (`ends: 'caps'`), with expandable
// Option B strip readout, 1-click Land Strip 1/2/3 & Zero-G Axis Vista warps, and preset links.
// `#5106`-clean: zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`.
import { PROTOCOL_VERSION, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  buildOneillCylinderRingSpec,
  ONEILL_CYLINDER_FLAG,
  ONEILL_CYLINDER_PRESETS,
  type OneillCylinderPresetAliasId,
  type OneillCylinderPresetId,
} from '@arcward/render';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { timeForT } from '../world.ts';
import {
  buildAxisVistaWarpPose,
  buildLandStripWarpPose,
  buildOneillHudReadout,
  buildOneillPresetUrl,
  canonicalOneillPresetId,
  ONEILL_HUD_PRESET_LINKS,
  type OneillHudReadout,
} from './model.ts';
import { registerCylinderController } from './registry.ts';

export type CylinderSelection = OneillCylinderPresetId | 'open';

export interface OneillCylinderController {
  readonly selection: CylinderSelection;
  readonly inspectorOpen: boolean;
  select(next: CylinderSelection | OneillCylinderPresetAliasId): void;
  setInspectorOpen(open: boolean): void;
  warpToLandStrip(stripNumber: 1 | 2 | 3): boolean;
  warpToAxisVista(): boolean;
  readTelemetry(): OneillHudReadout;
  stop(): void;
}

const STYLE_ID = 'aw-oneill-cylinder-style';
const INSPECTOR_ID = 'aw-oneill-inspector';
const REFRESH_MS = 500;

const styleRefCounts = new WeakMap<Document, number>();

export const ONEILL_CYLINDER_CSS = `
.aw-oneill-pill {
  position: fixed;
  top: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 999px;
  background: rgba(10, 16, 26, 0.9);
  border: 1px solid rgba(180, 224, 255, 0.28);
  color: #edf6ff;
  font: 500 12px/1.2 system-ui, -apple-system, sans-serif;
  backdrop-filter: blur(8px);
  pointer-events: auto;
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.35);
}
.aw-oneill-pill[hidden],
.aw-oneill-popover[hidden],
.aw-oneill-note[hidden] {
  display: none;
}
html.aw-clean .aw-oneill-pill,
body.aw-clean .aw-oneill-pill,
.aw-clean .aw-oneill-pill,
.aw-ui.aw-clean .aw-oneill-pill,
body:has(.aw-ui.aw-clean) .aw-oneill-pill,
html.aw-clean .aw-oneill-popover,
body.aw-clean .aw-oneill-popover,
.aw-clean .aw-oneill-popover,
.aw-ui.aw-clean .aw-oneill-popover,
body:has(.aw-ui.aw-clean) .aw-oneill-popover {
  display: none;
}
.aw-oneill-label {
  padding: 0 4px;
  color: #b9d4ee;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  font-size: 10px;
  font-weight: 700;
}
.aw-oneill-btn {
  appearance: none;
  border: 1px solid rgba(180, 224, 255, 0.26);
  background: rgba(24, 38, 56, 0.88);
  color: #edf6ff;
  border-radius: 999px;
  padding: 4px 10px;
  font: inherit;
  cursor: pointer;
}
.aw-oneill-btn:hover:not(:disabled) {
  background: rgba(38, 60, 88, 0.96);
  border-color: #8cd2ff;
}
.aw-oneill-btn:focus-visible,
.aw-oneill-action:focus-visible,
.aw-oneill-link:focus-visible,
.aw-oneill-close:focus-visible {
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-oneill-btn[aria-pressed="true"],
.aw-oneill-inspect-btn[aria-expanded="true"] {
  background: #145374;
  border-color: #7dd3fc;
  color: #f8fafc;
  font-weight: 700;
}
.aw-oneill-popover {
  position: fixed;
  top: 108px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-popover, 50);
  width: min(460px, calc(100dvw - 24px));
  max-height: min(72dvh, calc(100dvh - 128px));
  box-sizing: border-box;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px 14px;
  border-radius: 14px;
  background: rgba(10, 16, 26, 0.95);
  border: 1px solid rgba(180, 224, 255, 0.34);
  color: #edf6ff;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  backdrop-filter: blur(12px);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.52);
  display: flex;
  flex-direction: column;
  gap: 10px;
  pointer-events: auto;
}
.aw-oneill-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-oneill-pop-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.aw-oneill-pop-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: #edf6ff;
}
.aw-oneill-habitat-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  background: #143652;
  border: 1px solid rgba(140, 210, 255, 0.44);
  color: #e6f4ff;
  font-size: 11px;
  font-weight: 700;
}
.aw-oneill-close {
  appearance: none;
  padding: 3px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182638;
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
}
.aw-oneill-close:hover {
  background: #243952;
}
.aw-oneill-telemetry {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.aw-oneill-stat {
  padding: 7px 9px;
  border-radius: 9px;
  background: #121e2e;
  border: 1px solid rgba(180, 224, 255, 0.2);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-oneill-stat-k {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.aw-oneill-stat-v {
  font-size: 12px;
  font-weight: 700;
  color: #edf6ff;
}
.aw-oneill-strip-badge {
  display: inline-flex;
  align-items: center;
  width: fit-content;
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 700;
  background: #182638;
  color: #edf6ff;
}
.aw-oneill-strip-badge[data-strip-kind="land"] {
  background: #144532;
  color: #e6fff3;
}
.aw-oneill-strip-badge[data-strip-kind="window"] {
  background: #143d63;
  color: #e6f4ff;
}
.aw-oneill-strip-badge[data-strip-kind="continuous"] {
  background: #27374d;
  color: #edf6ff;
}
.aw-oneill-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-oneill-section-label {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.aw-oneill-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-oneill-action {
  appearance: none;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182638;
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-oneill-action:hover:not(:disabled) {
  background: #243952;
  border-color: #8cd2ff;
}
.aw-oneill-action--accent {
  background: #0d5478;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-oneill-action--accent:hover:not(:disabled) {
  background: #116894;
}
.aw-oneill-action:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}
.aw-oneill-link {
  display: inline-flex;
  align-items: center;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.32);
  background: #162436;
  color: #e6f4ff;
  text-decoration: none;
  font: inherit;
  font-weight: 600;
}
.aw-oneill-link:hover {
  background: #223854;
  border-color: #8cd2ff;
}
.aw-oneill-link[aria-current="page"] {
  background: #145374;
  border-color: #7dd3fc;
  color: #f8fafc;
  font-weight: 700;
}
.aw-oneill-note,
.aw-oneill-status {
  font-size: 11px;
  color: #c4dcf2;
}
@media (max-width: 680px) {
  .aw-oneill-pill {
    max-width: calc(100dvw - 20px);
    overflow-x: auto;
    box-sizing: border-box;
  }
  .aw-oneill-popover {
    left: 10px;
    right: 10px;
    transform: none;
    width: auto;
    max-width: calc(100dvw - 20px);
    max-height: calc(100dvh - 120px);
  }
  .aw-oneill-btn,
  .aw-oneill-action,
  .aw-oneill-link,
  .aw-oneill-close {
    min-height: 36px;
  }
}
@media (forced-colors: active) {
  .aw-oneill-popover, .aw-oneill-stat, .aw-oneill-strip-badge,
  .aw-oneill-strip-badge[data-strip-kind="land"], .aw-oneill-strip-badge[data-strip-kind="window"],
  .aw-oneill-strip-badge[data-strip-kind="continuous"], .aw-oneill-habitat-badge {
    forced-color-adjust: auto; background: Canvas; color: CanvasText; border: 1px solid CanvasText; box-shadow: none;
  }
  .aw-oneill-pill {
    forced-color-adjust: auto; background: ButtonFace; color: ButtonText; border: 1px solid ButtonText; box-shadow: none;
  }
  .aw-oneill-label,
  .aw-oneill-pop-title,
  .aw-oneill-stat-k,
  .aw-oneill-stat-v,
  .aw-oneill-section-label,
  .aw-oneill-note,
  .aw-oneill-status {
    forced-color-adjust: auto;
    color: CanvasText;
  }
  .aw-oneill-btn,
  .aw-oneill-btn:hover:not(:disabled),
  .aw-oneill-btn:focus-visible,
  .aw-oneill-action,
  .aw-oneill-action:hover:not(:disabled),
  .aw-oneill-action:focus-visible,
  .aw-oneill-link,
  .aw-oneill-link:hover,
  .aw-oneill-link:focus-visible,
  .aw-oneill-close,
  .aw-oneill-close:hover,
  .aw-oneill-close:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-oneill-btn[aria-pressed="true"],
  .aw-oneill-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-oneill-btn[aria-pressed="true"]:focus-visible,
  .aw-oneill-inspect-btn[aria-expanded="true"],
  .aw-oneill-inspect-btn[aria-expanded="true"]:hover:not(:disabled),
  .aw-oneill-inspect-btn[aria-expanded="true"]:focus-visible,
  .aw-oneill-link[aria-current="page"],
  .aw-oneill-link[aria-current="page"]:hover,
  .aw-oneill-link[aria-current="page"]:focus-visible,
  .aw-oneill-action--accent,
  .aw-oneill-action--accent:hover:not(:disabled),
  .aw-oneill-action--accent:focus-visible {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-oneill-btn:disabled,
  .aw-oneill-btn:disabled:hover,
  .aw-oneill-action:disabled,
  .aw-oneill-action:disabled:hover,
  .aw-oneill-action.aw-oneill-action--accent:disabled,
  .aw-oneill-action.aw-oneill-action--accent:disabled:hover {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-oneill-btn:focus-visible,
  .aw-oneill-action:focus-visible,
  .aw-oneill-link:focus-visible,
  .aw-oneill-close:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-oneill-btn,
  .aw-oneill-action,
  .aw-oneill-link,
  .aw-oneill-close {
    transition: none;
  }
}
`;

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate DOM or teardown exceptions.
  }
}

function acquireStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => {};
  let owned = false;
  try {
    const prev = styleRefCounts.get(doc) ?? 0;
    styleRefCounts.set(doc, prev + 1);
    owned = true;
    const existing = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
    if (!existing) {
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = ONEILL_CYLINDER_CSS;
      doc.head.appendChild(style);
    }
  } catch {
    // Ignore style injection errors on minimal stubs.
  }
  return () => {
    if (!owned) return;
    owned = false;
    try {
      const next = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
      if (next === 0) {
        styleRefCounts.delete(doc);
        const el = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
        el?.remove?.();
      } else {
        styleRefCounts.set(doc, next);
      }
    } catch {
      // Ignore style cleanup errors.
    }
  };
}

function isAriaEditableRole(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as { getAttribute?: (name: string) => string | null };
  if (typeof el.getAttribute !== 'function') return false;
  try {
    const role = el.getAttribute('role');
    return role === 'textbox' || role === 'searchbox' || role === 'combobox';
  } catch {
    return false;
  }
}

function isOneillEditableNode(node: unknown): boolean {
  try {
    return isEditableKeyTarget(node as EventTarget | null | undefined) || isAriaEditableRole(node);
  } catch {
    return false;
  }
}

function isOneillEditableEvent(ev: KeyboardEvent, doc: Document | null | undefined): boolean {
  if (isOneillEditableNode(ev.target)) return true;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      for (let i = 0; i < path.length; i++) {
        if (isOneillEditableNode(path[i])) return true;
      }
    } catch {
      // Ignore synthetic composedPath errors.
    }
  }
  if (doc) {
    try {
      if (isOneillEditableNode(doc.activeElement)) return true;
    } catch {
      // Ignore synthetic activeElement errors.
    }
  }
  return false;
}

function hasOneillOpenModal(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') != null;
  } catch {
    return false;
  }
}

function isOneillCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore stub errors.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore stub errors.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean, .aw-clean') != null) return true;
    } catch {
      // Ignore stub errors.
    }
  }
  return false;
}

function shouldHandleOneillEscape(ev: KeyboardEvent, doc: Document | null | undefined): boolean {
  if (!ev || !doc) return false;
  if (ev.code !== 'Escape') return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (isOneillEditableEvent(ev, doc)) return false;
  if (hasOneillOpenModal(doc)) return false;
  if (isOneillCleanViewActive(doc)) return false;
  return true;
}

/** Parses optional `?cylinder=` / `?preset=` / `?bands=` query override (defaults to `'deep-cylinder'`). */
export function resolveInitialCylinderSelection(search: string | undefined): CylinderSelection {
  if (!search) return 'deep-cylinder';
  try {
    const params = new URLSearchParams(search);
    const raw = (params.get('cylinder') ?? params.get('preset'))?.trim().toLowerCase();
    if (raw === 'open') return 'open';
    const bands = Number(params.get('bands'));
    const canonical = canonicalOneillPresetId(raw);
    if (canonical === 'closed-cylinder') {
      return Number.isFinite(bands) && bands >= 2 ? 'banded-cylinder' : 'closed-cylinder';
    }
    if (canonical) return canonical;
    if (Number.isFinite(bands) && bands >= 2) return 'banded-cylinder';
  } catch {
    // Ignore malformed query strings and fall back to Deep Cylinder.
  }
  return 'deep-cylinder';
}

function buildSelectionSpec(base: RingSpec, sel: CylinderSelection): RingSpec {
  if (sel === 'open') return base;
  // Native O'Neill cylinder circumference (`20,480 m` Closed Cylinder, `49,152 m` Deep Cylinder):
  // backed end-to-end by dynamic CDLOD root levels (#2669), live WorldGenerator dispatch (#2535),
  // and Option B window-strip cutouts across terrain, skirt, water, trees, and groundcover.
  return buildOneillCylinderRingSpec(base, sel);
}

function axialCameraPose(sel: CylinderSelection): {
  readonly sFrac?: number;
  readonly u: number;
  readonly h: number;
  readonly look: readonly [number, number];
} {
  if (sel === 'deep-cylinder') {
    return { u: 0, h: 4_800, look: [Math.PI / 2, 0.06] };
  }
  if (sel === 'topopolis') {
    // Mid-height over the central river lanes, looking down the +u axis toward the far barrier.
    return { u: 0, h: 20_000, look: [Math.PI / 2, 0.08] };
  }
  if (sel === 'banded-cylinder') {
    // Center in Land Strip 0 (sNorm = 1/12) looking down the +u axis slightly upward so the
    // +W/2 end-cap, flanking deep-space window strips, 45° solar mirrors, and overhead land
    // strips all frame symmetrically.
    return { sFrac: 1 / 12, u: -2_000, h: 1_400, look: [Math.PI / 2, 0.14] };
  }
  return { u: 0, h: 2_200, look: [Math.PI / 2, 0.06] };
}

export interface AttachOneillCylinderOptions {
  /** Skips the pill and inspector, leaving only the controller (the ring picker drives it). */
  readonly headless?: boolean;
  /** The selection to start in. Default: the `?cylinder=` query, else the default cylinder preset. */
  readonly initialSelection?: CylinderSelection;
  readonly document?: Document;
  readonly win?: Window;
  readonly search?: string;
  readonly pathname?: string;
}

/** Attaches the O'Neill cylinder habitat switcher and expandable HUD v2 inspector. */
export function attachOneillCylinder(
  app: App,
  opts: AttachOneillCylinderOptions = {},
): OneillCylinderController {
  const doc = opts.headless
    ? undefined
    : opts.document !== undefined
      ? opts.document
      : globalThis.document;
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const search = opts.search ?? win?.location?.search ?? globalThis.location?.search ?? '';
  const pathname = opts.pathname ?? win?.location?.pathname ?? globalThis.location?.pathname ?? '/';

  let stopped = false;
  let inspectorOpen = false;
  let selection: CylinderSelection =
    opts.initialSelection ?? resolveInitialCylinderSelection(search);
  let baseSpec: RingSpec | undefined = app?.spec;
  let lastWarpedPos: RingPos | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;

  const buttons = new Map<CylinderSelection, HTMLButtonElement>();
  const presetLinks = new Map<OneillCylinderPresetId, HTMLAnchorElement>();
  const warpBtns: HTMLButtonElement[] = [];
  const removers: Array<() => void> = [];

  let pill: HTMLDivElement | null = null;
  let inspectBtn: HTMLButtonElement | null = null;
  let popover: HTMLDivElement | null = null;
  let habitatBadgeEl: HTMLElement | null = null;
  let stripValueEl: HTMLElement | null = null;
  let radiusValueEl: HTMLElement | null = null;
  let lengthValueEl: HTMLElement | null = null;
  let gravityValueEl: HTMLElement | null = null;
  let openRingNoteEl: HTMLElement | null = null;
  let statusEl: HTMLElement | null = null;
  let releaseStyle: (() => void) | null = null;

  const readLivePos = (): RingPos | null => {
    try {
      const live = app?.readLiveView?.();
      if (live?.pos) return live.pos;
    } catch {
      // Ignore view reader failures.
    }
    try {
      const cur = app?.readCurrentView?.();
      if (cur?.pos) return cur.pos;
    } catch {
      // Ignore view reader failures.
    }
    return lastWarpedPos;
  };

  const readTelemetry = (): OneillHudReadout => buildOneillHudReadout(app?.spec, readLivePos());

  const setStatus = (msg: string): void => {
    if (statusEl) statusEl.textContent = msg;
  };

  const syncTelemetryDom = (): void => {
    if (stopped || !popover) return;
    const readout = readTelemetry();
    if (habitatBadgeEl) habitatBadgeEl.textContent = readout.habitatClass;
    if (stripValueEl) {
      stripValueEl.textContent = readout.stripLabel;
      stripValueEl.dataset.stripKind = readout.stripKind;
    }
    if (radiusValueEl) radiusValueEl.textContent = readout.radiusLabel;
    if (lengthValueEl) lengthValueEl.textContent = readout.lengthLabel;
    if (gravityValueEl) gravityValueEl.textContent = readout.gravityLabel;
    if (openRingNoteEl) openRingNoteEl.hidden = readout.isCylinder;
    for (const btn of warpBtns) {
      btn.disabled = !readout.isCylinder;
    }
    for (const [id, link] of presetLinks) {
      if (id === selection) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    }
  };

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const stopRefreshLoop = (): void => {
    if (refreshTimer !== null) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  };

  const startRefreshLoop = (): void => {
    if (stopped || isDocHidden() || refreshTimer !== null) return;
    refreshTimer = setInterval(() => {
      if (!stopped && inspectorOpen && !isDocHidden()) syncTelemetryDom();
    }, REFRESH_MS);
    (refreshTimer as unknown as { unref?: () => void }).unref?.();
  };

  const syncButtons = (): void => {
    for (const [id, btn] of buttons) {
      btn.setAttribute('aria-pressed', id === selection ? 'true' : 'false');
    }
    if (inspectBtn) {
      inspectBtn.setAttribute('aria-expanded', inspectorOpen ? 'true' : 'false');
      inspectBtn.textContent = inspectorOpen ? 'Inspector ▴' : 'Inspector ▾';
    }
    if (popover) {
      popover.hidden = !inspectorOpen;
    }
  };

  const setInspectorOpen = (next: boolean): void => {
    if (stopped) return;
    inspectorOpen = Boolean(next);
    syncButtons();
    if (inspectorOpen) {
      syncTelemetryDom();
      startRefreshLoop();
    } else {
      stopRefreshLoop();
    }
  };

  const applySelection = (rawNext: CylinderSelection | OneillCylinderPresetAliasId): void => {
    if (stopped || !app || typeof app !== 'object') return;
    const next: CylinderSelection | undefined =
      rawNext === 'open' ? 'open' : canonicalOneillPresetId(rawNext);
    if (!next) return;
    if (next !== 'open' && !Object.hasOwn(ONEILL_CYLINDER_PRESETS, next)) {
      return;
    }
    selection = next;
    lastWarpedPos = null;
    syncButtons();
    if (!baseSpec && app.spec) baseSpec = app.spec;
    const base = baseSpec;
    if (!base || !app.address || typeof app.updateRing !== 'function') {
      syncTelemetryDom();
      return;
    }

    const spec = buildSelectionSpec(base, next);
    let currentView: ReturnType<NonNullable<App['readCurrentView']>> = null;
    try {
      currentView = app.readCurrentView?.() ?? null;
    } catch {
      currentView = null;
    }
    const pose = axialCameraPose(next);
    const sAbs = pose.sFrac !== undefined ? spec.circumferenceM * pose.sFrac : undefined;
    const spawn =
      next === 'open' && currentView !== null
        ? { ...currentView.pos }
        : {
            ts0: sAbs !== undefined ? Math.floor(sAbs / TILE_BASE_M) : (currentView?.pos.ts0 ?? 0),
            s: sAbs !== undefined ? sAbs % TILE_BASE_M : (currentView?.pos.s ?? 0),
            u: pose.u,
            h: pose.h,
          };
    const look = next === 'open' && currentView !== null ? currentView.look : pose.look;
    const dayFrac = app.address.t ?? 0.42;
    const timeS = timeForT(spec, spawn, dayFrac, app.flags);
    const mode = next === 'open' ? (currentView?.mode ?? 'fly') : 'fly';

    app.updateRing({
      spec,
      address: app.address,
      spawn,
      look,
      timeS,
      altM: spawn.h,
      mode,
      fromClass: app.spec?.ringClass ?? base.ringClass,
      toClass: spec.ringClass,
      keepView: false,
    });
    if (next !== 'open') {
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    }
    lastWarpedPos = spawn;
    const presetLabel =
      next === 'open' ? 'Open Ring' : (ONEILL_CYLINDER_PRESETS[next]?.label ?? next);
    setStatus(`Switched habitat to ${presetLabel}.`);
    syncTelemetryDom();
  };

  const sendWarpPose = (pose: {
    readonly pos: RingPos;
    readonly look: readonly [number, number];
    readonly label: string;
  }): boolean => {
    if (stopped || !app?.sim || typeof app.sim.send !== 'function') return false;
    app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    app.sim.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: pose.pos,
      look: [pose.look[0], pose.look[1]],
    });
    lastWarpedPos = pose.pos;
    setStatus(`Warped to ${pose.label}.`);
    syncTelemetryDom();
    return true;
  };

  const warpToLandStrip = (stripNumber: 1 | 2 | 3): boolean => {
    if (stopped || !app?.spec) return false;
    const pose = buildLandStripWarpPose(app.spec, stripNumber, readLivePos());
    if (!pose) {
      setStatus('Select an O’Neill cylinder preset to warp to a land strip.');
      return false;
    }
    return sendWarpPose(pose);
  };

  const warpToAxisVista = (): boolean => {
    if (stopped || !app?.spec) return false;
    const pose = buildAxisVistaWarpPose(app.spec, readLivePos());
    if (!pose) {
      setStatus('Select an O’Neill cylinder preset to warp to the zero-G axis.');
      return false;
    }
    return sendWarpPose(pose);
  };

  const focusInspectOutsideCleanView = (): void => {
    if (isOneillCleanViewActive(doc)) return;
    safeCall(() => inspectBtn?.focus?.());
  };

  if (doc?.body && typeof doc.createElement === 'function') {
    releaseStyle = acquireStyle(doc);

    // 1. Existing `.aw-oneill-pill` preserved at `top: 64px` with exact class name & [hidden] contract.
    const root = doc.createElement('div');
    root.className = 'aw-oneill-pill';
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'O’Neill cylinder habitat preset');
    root.dataset.flag = ONEILL_CYLINDER_FLAG;

    const label = doc.createElement('span');
    label.className = 'aw-oneill-label';
    label.textContent = 'Cylinder';
    root.appendChild(label);

    const choices: ReadonlyArray<readonly [CylinderSelection, string, string]> = [
      [
        'banded-cylinder',
        ONEILL_CYLINDER_PRESETS['banded-cylinder'].label,
        ONEILL_CYLINDER_PRESETS['banded-cylinder'].summary,
      ],
      [
        'closed-cylinder',
        ONEILL_CYLINDER_PRESETS['closed-cylinder'].label,
        ONEILL_CYLINDER_PRESETS['closed-cylinder'].summary,
      ],
      [
        'deep-cylinder',
        ONEILL_CYLINDER_PRESETS['deep-cylinder'].label,
        ONEILL_CYLINDER_PRESETS['deep-cylinder'].summary,
      ],
      [
        'topopolis',
        ONEILL_CYLINDER_PRESETS.topopolis.label,
        ONEILL_CYLINDER_PRESETS.topopolis.summary,
      ],
      ['open', 'Open Ring', 'Restore the original open ring with rim walls'],
    ];

    for (const [id, text, title] of choices) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-oneill-btn';
      btn.textContent = text;
      btn.title = title;
      btn.dataset.cylinder = id;
      btn.setAttribute('aria-pressed', id === selection ? 'true' : 'false');
      const onClick = () => applySelection(id);
      btn.addEventListener('click', onClick);
      removers.push(() => btn.removeEventListener('click', onClick));
      buttons.set(id, btn);
      root.appendChild(btn);
    }

    const toggleBtn = doc.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'aw-oneill-btn aw-oneill-inspect-btn';
    toggleBtn.dataset.action = 'toggle-inspector';
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.setAttribute('aria-controls', INSPECTOR_ID);
    toggleBtn.textContent = 'Inspector ▾';
    const onToggleInspector = () => setInspectorOpen(!inspectorOpen);
    toggleBtn.addEventListener('click', onToggleInspector);
    removers.push(() => toggleBtn.removeEventListener('click', onToggleInspector));
    root.appendChild(toggleBtn);
    inspectBtn = toggleBtn;

    // 2. Expandable Inspector Popover anchored cleanly below `.aw-oneill-pill`.
    const pop = doc.createElement('div');
    pop.id = INSPECTOR_ID;
    pop.className = 'aw-oneill-popover';
    pop.setAttribute('role', 'region');
    pop.setAttribute('aria-label', 'O’Neill cylinder inspector');
    pop.hidden = true;

    const head = doc.createElement('div');
    head.className = 'aw-oneill-pop-head';
    const titleWrap = doc.createElement('div');
    titleWrap.className = 'aw-oneill-pop-title-wrap';
    const titleEl = doc.createElement('h3');
    titleEl.className = 'aw-oneill-pop-title';
    titleEl.textContent = 'O’Neill Cylinder Inspector';
    const habBadge = doc.createElement('span');
    habBadge.className = 'aw-oneill-habitat-badge';
    habBadge.dataset.oneillHabitat = 'true';
    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(habBadge);

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-oneill-close';
    closeBtn.dataset.action = 'close-inspector';
    closeBtn.setAttribute('aria-label', 'Close O’Neill cylinder inspector');
    closeBtn.textContent = 'Close';
    const onClose = () => {
      setInspectorOpen(false);
      focusInspectOutsideCleanView();
    };
    closeBtn.addEventListener('click', onClose);
    removers.push(() => closeBtn.removeEventListener('click', onClose));

    head.appendChild(titleWrap);
    head.appendChild(closeBtn);
    pop.appendChild(head);

    // Live Option B strip & cylinder telemetry grid
    const telemetryGrid = doc.createElement('div');
    telemetryGrid.className = 'aw-oneill-telemetry';
    telemetryGrid.dataset.oneillTelemetry = 'true';

    const makeStat = (
      keyLabel: string,
      valueAttr: string,
      isBadge = false,
    ): { box: HTMLElement; val: HTMLElement } => {
      const box = doc.createElement('div');
      box.className = 'aw-oneill-stat';
      const k = doc.createElement('span');
      k.className = 'aw-oneill-stat-k';
      k.textContent = keyLabel;
      const val = doc.createElement('span');
      val.className = isBadge ? 'aw-oneill-strip-badge' : 'aw-oneill-stat-v';
      val.setAttribute(valueAttr, 'true');
      box.appendChild(k);
      box.appendChild(val);
      return { box, val };
    };

    const stripStat = makeStat('Option B Strip', 'data-oneill-strip', true);
    const gravityStat = makeStat('Effective Spin g(h)', 'data-oneill-gravity');
    const radiusStat = makeStat('Cylinder Radius R', 'data-oneill-radius');
    const lengthStat = makeStat('Cylinder Length W', 'data-oneill-length');

    telemetryGrid.appendChild(stripStat.box);
    telemetryGrid.appendChild(gravityStat.box);
    telemetryGrid.appendChild(radiusStat.box);
    telemetryGrid.appendChild(lengthStat.box);
    pop.appendChild(telemetryGrid);

    // 1-Click Quick-Warp section
    const warpSection = doc.createElement('div');
    warpSection.className = 'aw-oneill-section';
    warpSection.dataset.oneillSection = 'warps';
    const warpLabel = doc.createElement('span');
    warpLabel.className = 'aw-oneill-section-label';
    warpLabel.textContent = 'Quick Cylinder Warps (Fly Mode)';
    const warpRow = doc.createElement('div');
    warpRow.className = 'aw-oneill-row';
    warpRow.setAttribute('role', 'group');
    warpRow.setAttribute('aria-label', 'O’Neill quick warps');

    const landNums: readonly (1 | 2 | 3)[] = [1, 2, 3];
    for (const num of landNums) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-oneill-action';
      btn.dataset.warp = `land-${num}`;
      btn.textContent = `Land Strip ${num}`;
      const onWarp = () => {
        warpToLandStrip(num);
      };
      btn.addEventListener('click', onWarp);
      removers.push(() => btn.removeEventListener('click', onWarp));
      warpBtns.push(btn);
      warpRow.appendChild(btn);
    }

    const axisBtn = doc.createElement('button');
    axisBtn.type = 'button';
    axisBtn.className = 'aw-oneill-action aw-oneill-action--accent';
    axisBtn.dataset.warp = 'axis-vista';
    axisBtn.textContent = 'Zero-G Axis Vista (0.72 R)';
    const onAxis = () => {
      warpToAxisVista();
    };
    axisBtn.addEventListener('click', onAxis);
    removers.push(() => axisBtn.removeEventListener('click', onAxis));
    warpBtns.push(axisBtn);
    warpRow.appendChild(axisBtn);

    const openNote = doc.createElement('div');
    openNote.className = 'aw-oneill-note';
    openNote.dataset.oneillNote = 'open-ring';
    openNote.textContent = 'Select an O’Neill cylinder preset to use cylinder warps.';
    openNote.hidden = true;

    warpSection.appendChild(warpLabel);
    warpSection.appendChild(warpRow);
    warpSection.appendChild(openNote);
    pop.appendChild(warpSection);

    // Shareable Habitat Preset Switcher Links
    const linksSection = doc.createElement('div');
    linksSection.className = 'aw-oneill-section';
    linksSection.dataset.oneillSection = 'preset-links';
    const linksLabel = doc.createElement('span');
    linksLabel.className = 'aw-oneill-section-label';
    linksLabel.textContent = 'Habitat Preset Switcher Links';
    const linksRow = doc.createElement('div');
    linksRow.className = 'aw-oneill-row';
    linksRow.setAttribute('role', 'group');
    linksRow.setAttribute('aria-label', 'Habitat preset links');

    for (const desc of ONEILL_HUD_PRESET_LINKS) {
      const a = doc.createElement('a');
      a.className = 'aw-oneill-link';
      a.dataset.presetLink = desc.id;
      a.href = buildOneillPresetUrl(desc.id, search, pathname);
      a.title = desc.summary;
      a.textContent = desc.label;
      const onLinkClick = (ev: MouseEvent) => {
        if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
        ev.preventDefault();
        applySelection(desc.id);
      };
      a.addEventListener('click', onLinkClick as EventListener);
      removers.push(() => a.removeEventListener('click', onLinkClick as EventListener));
      presetLinks.set(desc.id, a);
      linksRow.appendChild(a);
    }

    linksSection.appendChild(linksLabel);
    linksSection.appendChild(linksRow);
    pop.appendChild(linksSection);

    // Polite status line
    const status = doc.createElement('div');
    status.className = 'aw-oneill-status';
    status.dataset.oneillStatus = 'true';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = 'Ready · Select a strip warp or cylinder preset.';
    pop.appendChild(status);

    doc.body.appendChild(root);
    doc.body.appendChild(pop);

    pill = root;
    popover = pop;
    habitatBadgeEl = habBadge;
    stripValueEl = stripStat.val;
    radiusValueEl = radiusStat.val;
    lengthValueEl = lengthStat.val;
    gravityValueEl = gravityStat.val;
    openRingNoteEl = openNote;
    statusEl = status;

    syncTelemetryDom();
  }

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !inspectorOpen || !doc) return;
    if (!shouldHandleOneillEscape(ev, doc)) return;
    ev.preventDefault();
    setInspectorOpen(false);
    focusInspectOutsideCleanView();
  };
  win?.addEventListener('keydown', onKeyDown as EventListener, true);

  let unsubRing: (() => void) | null = null;
  if (typeof app?.onRingChange === 'function') {
    try {
      unsubRing = app.onRingChange(() => {
        if (!stopped) syncTelemetryDom();
      });
    } catch {
      unsubRing = null;
    }
  }

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (isDocHidden()) {
      stopRefreshLoop();
    } else if (inspectorOpen) {
      syncTelemetryDom();
      startRefreshLoop();
    }
  };
  if (doc && typeof doc.addEventListener === 'function') {
    try {
      doc.addEventListener('visibilitychange', onVisibilityChange);
      removers.push(() => {
        try {
          doc.removeEventListener('visibilitychange', onVisibilityChange);
        } catch {
          // Isolate teardown errors.
        }
      });
    } catch {
      // Isolate non-standard document mocks.
    }
  }

  const started = app?.started;
  if (started && typeof started.then === 'function') {
    void started.then(
      (ok) => {
        if (stopped || !ok) return;
        if (!baseSpec && app.spec) baseSpec = app.spec;
        if (selection !== 'open') applySelection(selection);
      },
      () => {
        // Isolate rejected app.started so it never produces an unhandled rejection.
      },
    );
  } else if (baseSpec && selection !== 'open') {
    applySelection(selection);
  }

  let unregister: () => void = () => {};
  const controller: OneillCylinderController = {
    get selection() {
      return selection;
    },
    get inspectorOpen() {
      return inspectorOpen;
    },
    select(next) {
      applySelection(next);
    },
    setInspectorOpen,
    warpToLandStrip,
    warpToAxisVista,
    readTelemetry,
    stop() {
      if (stopped) return;
      stopped = true;
      unregister();
      inspectorOpen = false;
      stopRefreshLoop();
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));
      safeCall(() => unsubRing?.());
      unsubRing = null;
      for (const fn of removers) safeCall(fn);
      removers.length = 0;
      safeCall(() => popover?.remove());
      safeCall(() => pill?.remove());
      safeCall(() => releaseStyle?.());
      popover = null;
      pill = null;
      inspectBtn = null;
      habitatBadgeEl = null;
      stripValueEl = null;
      radiusValueEl = null;
      lengthValueEl = null;
      gravityValueEl = null;
      openRingNoteEl = null;
      statusEl = null;
      releaseStyle = null;
      buttons.clear();
      presetLinks.clear();
      warpBtns.length = 0;
    },
  };
  unregister = registerCylinderController(app, controller);
  return controller;
}
