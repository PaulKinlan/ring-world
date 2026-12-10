// Ring-wide player presence & sky-arch constellation overlay (`?flags=sky-arch-beacons`, #170):
// Completely dormant (hidden, zero DOM nodes, zero rAF) until activated via
// `SKY_ARCH_BEACONS_EVENT`. Renders up to 24 subtle screen-space light threads (horizon) and
// warm star-glints (overhead arch) via zero-allocation `projectRingPosInto`, a hover/focus/click
// beacon card with Explore-mode Jump to Sector, and a WCAG 2.2 AA privacy/filter popover.
import { emptyViewState } from '@arcward/core';
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, UiApi } from '../../types.ts';
import { type ProjectedMarker, projectRingPosInto } from '../waypoints/project.ts';
import {
  formatActivityLabel,
  formatAngularOffsetDeg,
  formatChordDistance,
  formatExplorerCount,
  formatVisibilityLabel,
  MAX_PRESENCE_MARKERS,
  MAX_PRESENCE_TEXT_LEN,
  SKY_ARCH_BEACONS_ACTION_EVENT,
  SKY_ARCH_BEACONS_EVENT,
  type SkyArchBeaconsActionDetail,
  type SkyArchBeaconsPanelDetail,
  type UiPresenceBeacon,
  type UiPresenceDistanceFilter,
  type UiPresenceVisibility,
} from './types.ts';

export const PRESENCE_STYLE_ID = 'aw-presence-style';

export const PRESENCE_CSS = `
.aw-panel.aw-p-presence {
  position: relative;
  align-self: flex-start;
  width: auto;
  max-width: min(23em, calc(100dvw - 24px));
  padding: 0.4em 0.6em;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.45em;
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
}
.aw-panel.aw-p-presence[hidden],
.aw-ui.aw-clean .aw-panel.aw-p-presence,
.aw-ui.aw-clean .aw-presence-layer,
html.aw-clean .aw-panel.aw-p-presence,
html.aw-clean .aw-presence-layer,
body.aw-clean .aw-panel.aw-p-presence,
body.aw-clean .aw-presence-layer,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-presence,
body:has(.aw-ui.aw-clean) .aw-presence-layer,
.aw-clean .aw-panel.aw-p-presence,
.aw-clean .aw-presence-layer {
  display: none;
}
.aw-presence-flyout {
  display: flex;
  flex-direction: column;
  gap: 0.45em;
}
.aw-presence-flyout[hidden] { display: none; }
@media (min-width: 760px) {
  .aw-presence-flyout {
    position: absolute;
    top: 0;
    left: calc(100% + 8px);
    z-index: 20;
  }
}
.aw-presence-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: max(28px, 2.1em);
  font-weight: 600;
}
.aw-presence-count {
  font-size: 0.88em;
  color: var(--aw-accent);
  font-variant-numeric: tabular-nums;
}
.aw-presence-popover {
  display: flex;
  flex-direction: column;
  gap: 0.58em;
  width: min(21.5em, calc(100dvw - 32px));
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  padding: 0.68em 0.78em;
  border-radius: var(--aw-radius);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  border: 1px solid var(--aw-control-line);
  color: var(--aw-text);
}
.aw-presence-popover[hidden] { display: none; }
.aw-presence-group {
  display: flex;
  flex-direction: column;
  gap: 0.3em;
  border: 0;
  margin: 0;
  padding: 0;
}
.aw-presence-group legend {
  font-size: 0.74em;
  font-weight: 650;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-dim);
  margin-bottom: 0.16em;
}
.aw-presence-btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.32em;
}
.aw-ui button.aw-presence-chip {
  min-height: 28px;
  padding: 0.22em 0.56em;
  font-size: 0.82em;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: var(--aw-control-bg);
  color: var(--aw-text);
  cursor: pointer;
}
.aw-ui button.aw-presence-chip[aria-pressed="true"] {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  font-weight: 650;
}
.aw-presence-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  z-index: 0;
}
.aw-presence-layer[hidden] { display: none; }
@keyframes aw-arch-glint {
  0%, 100% { transform: scale(1); opacity: 0.86; }
  50% { transform: scale(1.22); opacity: 1; }
}
.aw-ui button.aw-presence-beacon {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  min-width: 24px;
  min-height: 24px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  box-shadow: none;
  cursor: pointer;
  will-change: transform;
}
.aw-ui button.aw-presence-beacon:hover {
  background: rgb(255 200 114 / 0.14);
}
.aw-ui button.aw-presence-beacon[hidden] { display: none; }
.aw-ui button.aw-presence-beacon:focus-visible {
  outline: 2px solid var(--aw-accent);
  outline-offset: 2px;
  border-radius: 999px;
}
.aw-presence-glint {
  display: block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  transform: rotate(45deg);
  background: #ffc872;
  box-shadow: 0 0 10px rgb(255 200 114 / 0.82);
  animation: aw-arch-glint 3.4s ease-in-out infinite;
}
.aw-presence-beacon[data-arch="false"] .aw-presence-glint {
  width: 3px;
  height: 18px;
  border-radius: 999px;
  transform: none;
  background: linear-gradient(180deg, rgb(143 211 255 / 0.95), rgb(143 211 255 / 0.15));
  box-shadow: 0 0 8px rgb(143 211 255 / 0.65);
  animation: none;
}
.aw-presence-beacon[data-rally="true"] .aw-presence-glint {
  outline: 2px solid #f3f6fb;
  outline-offset: 2px;
}
.aw-presence-card {
  display: flex;
  flex-direction: column;
  gap: 0.36em;
  width: min(21.5em, calc(100dvw - 32px));
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  padding: 0.6em 0.72em;
  border-radius: var(--aw-radius);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  border: 1px solid var(--aw-control-line);
  color: var(--aw-text);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-presence-popover,
:where(body:has(.aw-toast.aw-show)) .aw-presence-popover,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-presence-card,
:where(body:has(.aw-toast.aw-show)) .aw-presence-card {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-presence-popover,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-presence-popover,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-presence-card,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-presence-card {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-presence-popover,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-presence-card {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-presence-popover,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-presence-card {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-presence-popover,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-presence-popover,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-presence-card,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-presence-card {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-presence-popover,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-presence-card {
  max-height: calc(100dvh - 328px);
}
.aw-presence-card[hidden] { display: none; }
.aw-presence-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-presence-card-title {
  margin: 0;
  font-size: 0.94em;
  font-weight: 650;
  color: var(--aw-text);
}
.aw-presence-card-meta {
  margin: 0;
  font-size: 0.84em;
  color: var(--aw-dim);
}
.aw-presence-card-actions {
  display: flex;
  align-items: center;
  gap: 0.4em;
}
.aw-ui button.aw-presence-jump {
  min-height: 28px;
  padding: 0.22em 0.62em;
  font-size: 0.82em;
  font-weight: 650;
  border-color: var(--aw-accent);
  background: var(--aw-accent-bg);
  color: var(--aw-text);
}
.aw-ui button.aw-presence-jump[hidden] { display: none; }
.aw-ui button.aw-presence-toggle:focus-visible,
.aw-ui button.aw-presence-chip:focus-visible,
.aw-ui button.aw-presence-jump:focus-visible,
.aw-presence-card button:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-presence,
  .aw-p-presence *,
  .aw-presence-layer,
  .aw-presence-layer *,
  .aw-presence-glint,
  .aw-presence-beacon {
    animation: none;
    transition: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-presence,
  .aw-presence-popover,
  .aw-presence-card {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid Highlight;
  }
  .aw-ui button.aw-presence-toggle,
  .aw-ui button.aw-presence-toggle:hover:not(:disabled),
  .aw-ui button.aw-presence-chip,
  .aw-ui button.aw-presence-chip:hover:not(:disabled),
  .aw-ui button.aw-presence-jump,
  .aw-ui button.aw-presence-jump:hover:not(:disabled),
  .aw-presence-card button,
  .aw-presence-card button:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-presence-chip[aria-pressed="true"],
  .aw-ui button.aw-presence-chip[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border: 2px solid Highlight;
  }
  .aw-ui button.aw-presence-toggle:disabled,
  .aw-ui button.aw-presence-chip:disabled,
  .aw-ui button.aw-presence-jump:disabled,
  .aw-presence-card button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-presence-count {
    color: inherit;
  }
  .aw-ui button.aw-presence-beacon:hover {
    background: Highlight;
    border: 1px solid Highlight;
  }
  .aw-presence-glint,
  .aw-presence-beacon[data-arch="false"] .aw-presence-glint {
    background: Highlight;
    box-shadow: none;
  }
  .aw-ui button.aw-presence-toggle:focus-visible,
  .aw-ui button.aw-presence-chip:focus-visible,
  .aw-ui button.aw-presence-jump:focus-visible,
  .aw-presence-card button:focus-visible,
  .aw-ui button.aw-presence-beacon:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(PRESENCE_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = PRESENCE_STYLE_ID;
  style.textContent = PRESENCE_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(PRESENCE_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function releaseControlsForOverlay(api: UiApi, doc: Document): void {
  try {
    if (api.exitPointerLock) {
      api.exitPointerLock();
    } else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      doc.exitPointerLock();
    }
  } catch {
    // ignore pointer lock exit failures
  }
  try {
    api.releaseGameInput?.();
  } catch {
    // ignore game input release failures
  }
}

function sanitizePresenceText(value: unknown, maxLen = MAX_PRESENCE_TEXT_LEN): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  let out = '';
  let prevSpace = true;
  for (let i = 0; i < value.length && out.length < maxLen; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20) {
      if (!prevSpace) {
        out += ' ';
        prevSpace = true;
      }
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += value.charAt(i);
    prevSpace = false;
  }
  return out.trim();
}

function isImeComposing(e: KeyboardEvent): boolean {
  return Boolean(e.isComposing || e.keyCode === 229);
}

function hasOpenModalDialog(doc: Document): boolean {
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return (
      doc.querySelector('dialog[open]') !== null ||
      doc.querySelector('[role="dialog"][aria-modal="true"]:not([hidden])') !== null
    );
  } catch {
    return false;
  }
}

function isValidVisibility(v: unknown): v is UiPresenceVisibility {
  return v === 'public' || v === 'friends' || v === 'stealth';
}

function isValidDistanceFilter(v: unknown): v is UiPresenceDistanceFilter {
  return v === 'all' || v === 'arch' || v === 'regional';
}

interface BeaconSlot {
  button: HTMLButtonElement;
  glint: HTMLSpanElement;
  beaconId: string;
  lastX: number;
  lastY: number;
  lastArch: string;
  lastRally: string;
  lastAria: string;
}

const DEFAULT_VERTICAL_FOV_RAD = 2 * Math.atan(Math.tan((80 * Math.PI) / 360) * (9 / 16));

const panel: Panel = {
  id: 'presence',
  area: 'top-left',
  order: 20,
  mount({ api, state, el, toast }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const viewScratch = emptyViewState();
    const poseScratch = {
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      yaw: 0,
      pitch: 0,
      fovRad: DEFAULT_VERTICAL_FOV_RAD,
    };
    const projScratch: ProjectedMarker = {
      x: 0,
      y: 0,
      distanceM: 0,
      offScreen: false,
      behind: false,
      arrowDeg: 0,
    };

    // Completely dormant until `?flags=sky-arch-beacons` activates via `SKY_ARCH_BEACONS_EVENT`.
    el.hidden = true;

    let active = false;
    let overlayVisible = true;
    let popoverOpen = false;
    let visibility: UiPresenceVisibility = 'stealth';
    let filter: UiPresenceDistanceFilter = 'all';
    let beacons: readonly UiPresenceBeacon[] = [];
    let totalExplorers = 0;
    let selectedId: string | null = null;
    let mountedDom = false;
    let styleAcquired = false;
    let destroyed = false;
    let suppressFocusSelect = false;
    let rafId = 0;
    let returnCardFocusEl: HTMLElement | null = null;
    let bridgeReadView: ((out: ReturnType<typeof emptyViewState>) => boolean) | undefined;

    const canFocus = (node: HTMLElement | null): node is HTMLElement =>
      Boolean(node?.isConnected && typeof node.focus === 'function' && !node.hidden);

    const focusBeaconReturnTarget = (target: HTMLElement | null) => {
      if (!canFocus(target)) return;
      suppressFocusSelect = true;
      try {
        target.focus();
      } finally {
        suppressFocusSelect = false;
      }
    };

    const readActiveView = (): boolean => {
      if (api.readViewSnapshot) {
        try {
          if (api.readViewSnapshot(viewScratch)) return true;
        } catch {
          // ignore host readViewSnapshot failures
        }
      }
      if (bridgeReadView) {
        try {
          if (bridgeReadView(viewScratch)) return true;
        } catch {
          // ignore bridge readView failures
        }
      }
      return false;
    };

    const hasViewReader = (): boolean => Boolean(api.readViewSnapshot || bridgeReadView);

    const slots: BeaconSlot[] = [];
    let layerEl: HTMLDivElement | null = null;
    let flyoutEl: HTMLDivElement | null = null;
    let toggleBtn: HTMLButtonElement | null = null;
    let countEl: HTMLSpanElement | null = null;
    let popoverEl: HTMLDivElement | null = null;
    let showBeaconsBtn: HTMLButtonElement | null = null;
    const visButtons = new Map<UiPresenceVisibility, HTMLButtonElement>();
    const filterButtons = new Map<UiPresenceDistanceFilter, HTMLButtonElement>();
    let cardEl: HTMLElement | null = null;
    let cardTitleEl: HTMLParagraphElement | null = null;
    let cardMetaEl: HTMLParagraphElement | null = null;
    let jumpBtn: HTMLButtonElement | null = null;

    const dispatchAction = (detail: SkyArchBeaconsActionDetail): void => {
      if (destroyed) return;
      try {
        doc.dispatchEvent(
          new CustomEvent<SkyArchBeaconsActionDetail>(SKY_ARCH_BEACONS_ACTION_EVENT, { detail }),
        );
      } catch {
        // ignore host dispatch failures
      }
    };

    const syncFlyoutVisibility = (): void => {
      if (!flyoutEl) return;
      const showPopover = active && popoverOpen;
      const showCard = active && overlayVisible && selectedId !== null && cardEl?.hidden === false;
      flyoutEl.hidden = !showPopover && !showCard;
    };

    const findSelected = (): UiPresenceBeacon | null => {
      if (!selectedId) return null;
      for (let i = 0; i < beacons.length; i++) {
        const b = beacons[i];
        if (b && typeof b === 'object' && !Array.isArray(b) && b.id === selectedId) return b;
      }
      return null;
    };

    const syncControls = (): void => {
      if (countEl) setText(countEl, String(totalExplorers));
      if (toggleBtn) setAttr(toggleBtn, 'aria-expanded', String(popoverOpen));
      if (popoverEl) popoverEl.hidden = !popoverOpen;
      if (showBeaconsBtn) {
        setAttr(showBeaconsBtn, 'aria-pressed', String(overlayVisible));
        setText(showBeaconsBtn, overlayVisible ? 'Beacons: On (U)' : 'Beacons: Hidden (U)');
      }
      for (const [mode, btn] of visButtons) {
        setAttr(btn, 'aria-pressed', String(mode === visibility));
      }
      for (const [f, btn] of filterButtons) {
        setAttr(btn, 'aria-pressed', String(f === filter));
      }
      if (layerEl) {
        layerEl.hidden = !active || !overlayVisible;
      }
      syncFlyoutVisibility();
    };

    const renderCard = (): void => {
      if (!cardEl || !cardTitleEl || !cardMetaEl || !jumpBtn) return;
      if (!active || !overlayVisible) {
        cardEl.hidden = true;
        syncFlyoutVisibility();
        return;
      }
      const item = findSelected();
      if (!item) {
        selectedId = null;
        cardEl.hidden = true;
        syncFlyoutVisibility();
        return;
      }
      cardEl.hidden = false;
      const cleanSector = sanitizePresenceText(item.sector) || 'Unknown sector';
      setText(cardTitleEl, `${formatExplorerCount(item.count)} · ${cleanSector}`);
      setText(
        cardMetaEl,
        `${formatAngularOffsetDeg(item.phiRad)} · ${formatChordDistance(item.chordDistanceM)} · ${formatActivityLabel(item.primaryActivity)}`,
      );
      jumpBtn.hidden = !item.canJump;
      syncFlyoutVisibility();
    };

    const stopLoop = (): void => {
      if (rafId !== 0 && win) {
        const id = rafId;
        rafId = 0;
        try {
          win.cancelAnimationFrame(id);
        } catch {
          // ignore host cancelAnimationFrame failures
        }
      }
    };

    const hideAllSlots = (): void => {
      for (const slot of slots) {
        slot.button.hidden = true;
        slot.beaconId = '';
      }
    };

    const projectAll = (): void => {
      const count = Math.min(beacons.length, MAX_PRESENCE_MARKERS);
      if (!active || !overlayVisible || count === 0 || !readActiveView()) {
        hideAllSlots();
        return;
      }
      const width = layerEl?.clientWidth || win?.innerWidth || 1280;
      const height = layerEl?.clientHeight || win?.innerHeight || 720;
      poseScratch.pos.ts0 = viewScratch.ts0;
      poseScratch.pos.s = viewScratch.s;
      poseScratch.pos.u = viewScratch.u;
      poseScratch.pos.h = viewScratch.h;
      poseScratch.yaw = viewScratch.yaw;
      poseScratch.pitch = viewScratch.pitch;
      poseScratch.fovRad = viewScratch.fovRad;

      const radiusM = state.ring.radiusM;
      const circumferenceM = state.ring.circumferenceM;

      for (let i = 0; i < count; i++) {
        const b = beacons[i];
        const slot = slots[i];
        if (!slot) continue;
        if (!b || typeof b !== 'object' || Array.isArray(b)) {
          slot.button.hidden = true;
          slot.beaconId = '';
          continue;
        }
        projectRingPosInto(
          poseScratch,
          b.repPos,
          radiusM,
          circumferenceM,
          width,
          height,
          projScratch,
          18,
        );
        if (
          projScratch.behind ||
          projScratch.offScreen ||
          !Number.isFinite(projScratch.x) ||
          !Number.isFinite(projScratch.y)
        ) {
          slot.button.hidden = true;
          slot.beaconId = '';
          continue;
        }
        slot.button.hidden = false;
        const cleanId = sanitizePresenceText(b.id);
        if (cleanId !== slot.beaconId) {
          slot.beaconId = cleanId;
          setAttr(slot.button, 'data-beacon-id', cleanId);
        }
        const archStr = String(Boolean(b.isOverheadArch));
        if (archStr !== slot.lastArch) {
          slot.lastArch = archStr;
          setAttr(slot.button, 'data-arch', archStr);
        }
        const rallyStr = String(Boolean(b.hasRally));
        if (rallyStr !== slot.lastRally) {
          slot.lastRally = rallyStr;
          setAttr(slot.button, 'data-rally', rallyStr);
        }
        const cleanSector = sanitizePresenceText(b.sector) || 'Unknown sector';
        const aria = `${formatExplorerCount(b.count)} at ${cleanSector}, ${formatChordDistance(b.chordDistanceM)}`;
        if (aria !== slot.lastAria) {
          slot.lastAria = aria;
          setAttr(slot.button, 'aria-label', aria);
        }
        if (
          !(Math.abs(projScratch.x - slot.lastX) < 0.25) ||
          !(Math.abs(projScratch.y - slot.lastY) < 0.25)
        ) {
          slot.lastX = projScratch.x;
          slot.lastY = projScratch.y;
          slot.button.dataset.x = projScratch.x.toFixed(1);
          slot.button.dataset.y = projScratch.y.toFixed(1);
          slot.button.style.transform = `translate3d(${projScratch.x.toFixed(1)}px, ${projScratch.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
        }
      }

      for (let i = count; i < slots.length; i++) {
        const slot = slots[i];
        if (slot) {
          slot.button.hidden = true;
          slot.beaconId = '';
        }
      }
    };

    const scheduleFrame = (): void => {
      if (!win || typeof win.requestAnimationFrame !== 'function') return;
      try {
        rafId = win.requestAnimationFrame(frame);
      } catch {
        rafId = 0;
      }
    };

    const frame = (): void => {
      rafId = 0;
      if (destroyed || !active || !overlayVisible || beacons.length === 0) return;
      projectAll();
      if (!destroyed && active && overlayVisible && win && beacons.length > 0 && hasViewReader()) {
        scheduleFrame();
      }
    };

    const syncLoop = (): void => {
      if (destroyed || !active || !overlayVisible || beacons.length === 0 || !hasViewReader()) {
        stopLoop();
        return;
      }
      if (rafId === 0 && win) {
        scheduleFrame();
      }
    };

    const ensureDom = (): void => {
      if (mountedDom) return;
      mountedDom = true;
      if (!styleAcquired) {
        styleAcquired = true;
        acquireStyle(doc);
      }

      const frag = doc.createDocumentFragment();

      // 1. Subtle constellation projection layer: mount directly on `.aw-ui` (outside `.aw-panel`'s
      // `backdrop-filter` containing block) so `position: fixed; inset: 0` spans the full viewport.
      layerEl = h('div', {
        class: 'aw-presence-layer',
        role: 'region',
        'aria-label': 'Sky-arch presence constellations',
      });
      for (let i = 0; i < MAX_PRESENCE_MARKERS; i++) {
        const glint = h('span', { class: 'aw-presence-glint', 'aria-hidden': 'true' });
        const button = h(
          'button',
          {
            type: 'button',
            class: 'aw-presence-beacon',
            hidden: true,
            'data-arch': 'false',
            'data-rally': 'false',
          },
          glint,
        );
        const slot: BeaconSlot = {
          button,
          glint,
          beaconId: '',
          lastX: Number.NaN,
          lastY: Number.NaN,
          lastArch: 'false',
          lastRally: 'false',
          lastAria: '',
        };
        const selectSlot = (releaseControls = false) => {
          if (destroyed || !slot.beaconId) return;
          if (releaseControls) {
            returnCardFocusEl = button;
            releaseControlsForOverlay(api, doc);
          }
          selectedId = slot.beaconId;
          renderCard();
        };
        button.addEventListener('click', () => selectSlot(true));
        button.addEventListener('focus', () => {
          if (!suppressFocusSelect) selectSlot(false);
        });
        button.addEventListener('mouseenter', () => selectSlot(false));
        slots.push(slot);
        layerEl.append(button);
      }
      const uiRoot = el.closest('.aw-ui') ?? doc.body;
      uiRoot.prepend(layerEl);

      // 2. Corner presence pill + WCAG 2.2 AA privacy/filter popover
      countEl = h('span', { class: 'aw-presence-count' }, '0');
      toggleBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-presence-toggle',
          'aria-expanded': 'false',
          'aria-keyshortcuts': 'U',
        },
        'Presence',
        countEl,
      );
      toggleBtn.addEventListener('click', () => {
        if (destroyed) return;
        popoverOpen = !popoverOpen;
        if (popoverOpen) releaseControlsForOverlay(api, doc);
        syncControls();
      });

      showBeaconsBtn = h(
        'button',
        { type: 'button', class: 'aw-presence-chip', 'aria-pressed': 'true' },
        'Beacons: On (U)',
      );
      showBeaconsBtn.addEventListener('click', () => {
        dispatchAction({ type: 'toggleOverlay', visible: !overlayVisible });
      });

      const visRow = h('div', { class: 'aw-presence-btn-row' });
      const visModes: readonly UiPresenceVisibility[] = ['public', 'friends', 'stealth'];
      for (const mode of visModes) {
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-presence-chip',
            'data-visibility': mode,
            'aria-pressed': String(mode === visibility),
          },
          formatVisibilityLabel(mode),
        );
        btn.addEventListener('click', () => {
          dispatchAction({ type: 'setVisibility', visibility: mode });
        });
        visButtons.set(mode, btn);
        visRow.append(btn);
      }

      const filterRow = h('div', { class: 'aw-presence-btn-row' });
      const filters: readonly [UiPresenceDistanceFilter, string][] = [
        ['all', 'All ring'],
        ['arch', 'Overhead arch'],
        ['regional', 'Regional'],
      ];
      for (const [f, label] of filters) {
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-presence-chip',
            'data-filter': f,
            'aria-pressed': String(f === filter),
          },
          label,
        );
        btn.addEventListener('click', () => {
          dispatchAction({ type: 'setFilter', filter: f });
        });
        filterButtons.set(f, btn);
        filterRow.append(btn);
      }

      popoverEl = h(
        'div',
        {
          class: 'aw-presence-popover',
          hidden: true,
          role: 'region',
          'aria-label': 'Presence and privacy controls',
        },
        h(
          'fieldset',
          { class: 'aw-presence-group' },
          h('legend', {}, 'Overlay'),
          h('div', { class: 'aw-presence-btn-row' }, showBeaconsBtn),
        ),
        h('fieldset', { class: 'aw-presence-group' }, h('legend', {}, 'Your Privacy'), visRow),
        h(
          'fieldset',
          { class: 'aw-presence-group' },
          h('legend', {}, 'Distance Filter'),
          filterRow,
        ),
      );

      // 3. Compact hover/focus/click beacon card
      cardTitleEl = h('p', { class: 'aw-presence-card-title' });
      cardMetaEl = h('p', { class: 'aw-presence-card-meta' });
      const closeCardWithRestore = () => {
        if (destroyed) return;
        const focusWasInside = cardEl?.contains(doc.activeElement) ?? false;
        selectedId = null;
        renderCard();
        if (focusWasInside) {
          const target = canFocus(returnCardFocusEl) ? returnCardFocusEl : toggleBtn;
          returnCardFocusEl = null;
          focusBeaconReturnTarget(target);
        } else {
          returnCardFocusEl = null;
        }
      };

      const closeCardBtn = h(
        'button',
        { type: 'button', 'aria-label': 'Close beacon card' },
        'Close',
      );
      closeCardBtn.addEventListener('click', closeCardWithRestore);
      jumpBtn = h(
        'button',
        { type: 'button', class: 'aw-presence-jump', 'data-action': 'jump', hidden: true },
        'Jump to Sector',
      );
      jumpBtn.addEventListener('click', () => {
        if (destroyed) return;
        const item = findSelected();
        if (!item?.canJump) return;
        const cleanSector = sanitizePresenceText(item.sector) || 'sector';
        dispatchAction({
          type: 'jump',
          sector: cleanSector,
          repPos: item.repPos,
          isOverheadArch: item.isOverheadArch,
        });
        toast(`Jumping to ${cleanSector}`);
      });

      cardEl = h(
        'section',
        { class: 'aw-presence-card', hidden: true, 'aria-label': 'Selected presence beacon' },
        h('div', { class: 'aw-presence-card-head' }, cardTitleEl, closeCardBtn),
        cardMetaEl,
        h('div', { class: 'aw-presence-card-actions' }, jumpBtn),
      );

      flyoutEl = h('div', { class: 'aw-presence-flyout', hidden: true }, popoverEl, cardEl);
      frag.append(toggleBtn, flyoutEl);
      el.append(frag);
      syncControls();
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (destroyed || !active || isImeComposing(e) || e.code !== 'Escape' || e.defaultPrevented) {
        return;
      }
      if (hasOpenModalDialog(doc)) return;
      if (popoverOpen) {
        const focusWasInside = popoverEl?.contains(doc.activeElement) ?? false;
        popoverOpen = false;
        syncControls();
        if (focusWasInside && canFocus(toggleBtn)) toggleBtn.focus();
        e.preventDefault();
        return;
      }
      if (selectedId !== null) {
        const focusWasInside = cardEl?.contains(doc.activeElement) ?? false;
        selectedId = null;
        renderCard();
        if (focusWasInside) {
          const target = canFocus(returnCardFocusEl) ? returnCardFocusEl : toggleBtn;
          returnCardFocusEl = null;
          focusBeaconReturnTarget(target);
        }
        e.preventDefault();
      }
    };

    const onPresenceEvent = (evt: Event): void => {
      if (destroyed) return;
      const rawDetail = (evt as CustomEvent<SkyArchBeaconsPanelDetail | undefined>).detail;
      const detail =
        rawDetail && typeof rawDetail === 'object' && !Array.isArray(rawDetail)
          ? (rawDetail as unknown as Record<string, unknown>)
          : null;
      if (!detail || !Object.hasOwn(detail, 'active') || detail.active !== true) {
        active = false;
        beacons = [];
        selectedId = null;
        popoverOpen = false;
        bridgeReadView = undefined;
        stopLoop();
        if (mountedDom) {
          hideAllSlots();
          syncControls();
          renderCard();
        }
        el.hidden = true;
        return;
      }

      active = true;
      el.hidden = false;
      ensureDom();

      if (Object.hasOwn(detail, 'overlayVisible') && typeof detail.overlayVisible === 'boolean') {
        overlayVisible = detail.overlayVisible;
      }
      if (Object.hasOwn(detail, 'visibility') && isValidVisibility(detail.visibility)) {
        visibility = detail.visibility;
      }
      if (Object.hasOwn(detail, 'filter') && isValidDistanceFilter(detail.filter)) {
        filter = detail.filter;
      }
      if (Object.hasOwn(detail, 'beacons')) {
        beacons = Array.isArray(detail.beacons)
          ? (detail.beacons as readonly UiPresenceBeacon[])
          : [];
      }
      if (
        Object.hasOwn(detail, 'totalExplorers') &&
        typeof detail.totalExplorers === 'number' &&
        Number.isFinite(detail.totalExplorers)
      ) {
        totalExplorers = Math.max(0, Math.floor(detail.totalExplorers));
      }
      if (Object.hasOwn(detail, 'readView')) {
        bridgeReadView =
          typeof detail.readView === 'function'
            ? (detail.readView as (out: ReturnType<typeof emptyViewState>) => boolean)
            : undefined;
      }

      syncControls();
      renderCard();
      projectAll();
      syncLoop();
    };

    doc.addEventListener(SKY_ARCH_BEACONS_EVENT, onPresenceEvent);
    // Listen on both `el` (before `.aw-ui`'s overlay keydown handler calls `stopPropagation`)
    // and `doc` (for when focus sits on the canvas or a sky-arch beacon in `.aw-presence-layer`).
    el.addEventListener('keydown', onKeyDown);
    doc.addEventListener('keydown', onKeyDown);
    // Notify any already-booted `?flags=sky-arch-beacons` controller to replay its latest snapshot
    // if `mountUi` finished after the flag's dynamic import (prevents async startup race).
    dispatchAction({ type: 'ready' });

    return {
      render(changed) {
        if (destroyed || !active || !overlayVisible) return;
        if (changed.size > 0 && !changed.has('ring') && !changed.has('address')) return;
        projectAll();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        active = false;
        returnCardFocusEl = null;
        bridgeReadView = undefined;
        stopLoop();
        doc.removeEventListener(SKY_ARCH_BEACONS_EVENT, onPresenceEvent);
        el.removeEventListener('keydown', onKeyDown);
        doc.removeEventListener('keydown', onKeyDown);
        layerEl?.remove();
        layerEl = null;
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;
