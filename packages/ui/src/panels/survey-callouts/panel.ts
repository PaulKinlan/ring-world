// Diegetic projected world-space survey callouts panel (`?flags=ui-survey-callouts`,
// task `ui-survey-callouts`, #166 Part 2):
// Completely dormant (hidden, 0 DOM nodes, 0 rAF callbacks) unless activated via
// `SURVEY_CALLOUTS_EVENT` or `SURVEY_CALLOUTS_DATASET_KEY`. When active, projects up to
// `MAX_SURVEY_CALLOUTS = 3` recent non-sky survey pins into viewport coordinates using
// float64 cylindrical math (`projectRingPosInto`), separates overlapping on-screen pills
// without allocating, isolates experimental HTML-in-canvas behind `html-in-canvas.ts`,
// inherits Part 1's adaptive `--aw-bg-alpha` WCAG 2.2 AA contrast floor, and stops its
// rAF loop immediately when hidden, empty, in `.aw-clean`, or destroyed.
import { emptyViewState, type ViewState } from '@arcward/core';
import { obs } from '@arcward/obs';
import { h, setAttr, setText } from '../../dom.ts';
import { formatLength } from '../../format.ts';
import type { Panel } from '../../types.ts';
import {
  DEFAULT_MARKER_MARGIN_PX,
  type ProjectedMarker,
  projectRingPosInto,
} from '../waypoints/project.ts';
import {
  type CalloutIconKind,
  type CalloutRect,
  calloutIconKind,
  resolveCalloutOverlaps,
  shouldUpdateTransform,
} from './callout.ts';
import { type CalloutMountAdapter, createCalloutMountAdapter } from './html-in-canvas.ts';
import {
  type CalloutRenderMode,
  MAX_SURVEY_CALLOUTS,
  normalizeSurveyCalloutsDetail,
  SURVEY_CALLOUTS_DATASET_KEY,
  SURVEY_CALLOUTS_EVENT,
  SURVEY_CALLOUTS_READY_EVENT,
  type SurveyCalloutPin,
  type SurveyCalloutsDetail,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const SURVEY_CALLOUTS_CSS = `
.aw-panel.aw-p-survey-callouts {
  position: fixed;
  inset: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  backdrop-filter: none;
  box-shadow: none;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  z-index: 2;
}
.aw-panel.aw-p-survey-callouts[hidden] { display: none; }
.aw-panel.aw-p-survey-callouts:empty { display: none; }
.aw-clean .aw-panel.aw-p-survey-callouts,
html.aw-clean .aw-panel.aw-p-survey-callouts,
body.aw-clean .aw-panel.aw-p-survey-callouts,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-survey-callouts,
.aw-ui.aw-clean .aw-panel.aw-p-survey-callouts,
.aw-clean .aw-sc-root,
html.aw-clean .aw-sc-root,
body.aw-clean .aw-sc-root,
body:has(.aw-ui.aw-clean) .aw-sc-root,
.aw-ui.aw-clean .aw-sc-root {
  display: none;
}
.aw-sc-root {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
}
.aw-sc-root[data-render-mode="html-in-canvas"] {
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: calc(0.8125rem * clamp(0.75, var(--aw-scale, 1), 2));
  line-height: 1.38;
  color: var(--aw-text, #f3f6fb);
}
.aw-sc-pin {
  position: absolute;
  left: 0;
  top: 0;
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.14em;
  max-width: 19em;
  padding: 0.3em 0.62em;
  border-radius: 0.56em;
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
  border: 1px solid var(--aw-line, rgb(255 255 255 / 0.24));
  color: var(--aw-text, #f3f6fb);
  font-size: 0.86em;
  line-height: 1.28;
  white-space: nowrap;
  box-shadow: 0 2px 10px rgb(0 0 0 / 0.48);
  will-change: transform;
}
.aw-sc-pin[hidden] { display: none; }
.aw-sc-pin[data-primary="true"] {
  border-color: var(--aw-accent, #ffc872);
}
.aw-sc-pin[data-arch="true"]:not([data-primary="true"]) {
  border-color: rgb(162 214 255 / 0.72);
}
.aw-sc-pin[data-offscreen="true"] {
  border-color: var(--aw-accent, #ffc872);
}
.aw-sc-tick {
  position: absolute;
  left: 50%;
  top: 100%;
  width: 2px;
  height: 0.56em;
  transform: translateX(-50%);
  border-radius: 1px;
  background: var(--aw-accent, #ffc872);
  opacity: 0.85;
}
.aw-sc-pin[data-offscreen="true"] .aw-sc-tick { display: none; }
.aw-sc-row {
  display: inline-flex;
  align-items: center;
  gap: 0.38em;
  max-width: 100%;
}
.aw-sc-icon,
.aw-sc-arrow {
  flex: 0 0 auto;
  width: 0.92em;
  height: 0.92em;
  color: var(--aw-accent, #ffc872);
}
.aw-sc-icon[hidden],
.aw-sc-arrow[hidden] { display: none; }
.aw-sc-kind {
  flex: 0 0 auto;
  font-size: 0.84em;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--aw-accent, #ffc872);
}
.aw-sc-title {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  color: var(--aw-text, #f3f6fb);
}
.aw-sc-dist {
  flex: 0 0 auto;
  font-size: 0.92em;
  color: var(--aw-dim, #c3ccdc);
  font-variant-numeric: tabular-nums;
}
.aw-sc-new {
  flex: 0 0 auto;
  font-size: 0.78em;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--aw-accent, #ffc872);
}
.aw-sc-new[hidden] { display: none; }
.aw-sc-hint {
  font-size: 0.86em;
  color: var(--aw-dim, #c3ccdc);
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.aw-sc-hint[hidden] { display: none; }
@media (prefers-reduced-motion: reduce) {
  .aw-sc-pin,
  .aw-sc-arrow,
  .aw-sc-tick {
    transition: none;
    animation: none;
  }
}
@media (prefers-reduced-transparency: reduce) {
  .aw-sc-pin {
    background: #0a0d14;
  }
}
@media (prefers-contrast: more) {
  .aw-sc-pin {
    background: #0a0d14;
    border-width: 2px;
    border-color: var(--aw-text, #f3f6fb);
  }
}
@media (forced-colors: active) {
  .aw-sc-pin {
    background: Canvas;
    color: CanvasText;
    border-color: Highlight;
    box-shadow: none;
  }
  .aw-sc-icon,
  .aw-sc-arrow,
  .aw-sc-kind,
  .aw-sc-new {
    color: Highlight;
  }
  .aw-sc-tick {
    background: Highlight;
  }
  .aw-sc-title,
  .aw-sc-dist,
  .aw-sc-hint {
    color: CanvasText;
  }
}
`;
const CSS = SURVEY_CALLOUTS_CSS;

const ICON_PATHS: Readonly<Record<CalloutIconKind, string>> = {
  // Ground: horizon reticle diamond
  ground: 'M6 1.5 L10.5 6 L6 10.5 L1.5 6 Z',
  // Arch: overhead ring arc
  arch: 'M1.5 9.5 A4.5 4.5 0 0 1 10.5 9.5 L8.8 9.5 A2.8 2.8 0 0 0 3.2 9.5 Z',
  // Water: wave droplet
  water: 'M6 1.2 C8.8 4.6 10 6.8 10 8.2 A4 4 0 0 1 2 8.2 C2 6.8 3.2 4.6 6 1.2 Z',
  // Landmark: mountain peak / spire
  landmark: 'M6 1.2 L10.8 10.2 L1.2 10.2 Z',
};

function makeKindIconSvg(doc: Document): { svg: SVGSVGElement; path: SVGPathElement } {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-sc-icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ICON_PATHS.ground);
  path.setAttribute('fill', 'currentColor');
  svg.append(path);
  return { svg, path };
}

function makeArrowSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-sc-arrow');
  svg.setAttribute('aria-hidden', 'true');
  // Points right (+x) at arrowDeg = 0 so CSS rotate(arrowDeg deg) matches atan2(dy, dx).
  const poly = doc.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '10.5,6 2.5,1.8 4.4,6 2.5,10.2');
  poly.setAttribute('fill', 'currentColor');
  svg.append(poly);
  return svg;
}

interface CalloutSlot {
  root: HTMLDivElement;
  iconSvg: SVGSVGElement;
  iconPath: SVGPathElement;
  arrow: SVGSVGElement;
  kindEl: HTMLSpanElement;
  titleEl: HTMLSpanElement;
  distEl: HTMLSpanElement;
  newEl: HTMLSpanElement;
  hintEl: HTMLSpanElement;
  lastId: string;
  lastTitle: string;
  lastKind: string;
  lastIcon: CalloutIconKind;
  lastDist: string;
  lastHint: string;
  lastPrimary: boolean;
  lastNew: boolean;
  lastArch: boolean;
  lastOff: boolean;
  lastAriaLabel: string;
  lastX: number;
  lastY: number;
  lastDeg: number;
  halfW: number;
  halfH: number;
  sizeDirty: boolean;
  visibleThisFrame: boolean;
}

function isDatasetEnabled(doc: Document): boolean {
  const raw = doc.documentElement?.dataset?.[SURVEY_CALLOUTS_DATASET_KEY];
  return raw === '1' || raw === 'true';
}

const panel: Panel = {
  id: 'survey-callouts',
  area: 'top-left',
  order: 99,
  mount({ api, state, el }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;

    // Pre-allocated per-frame scratch buffers (zero heap allocations during rAF).
    const viewScratch = emptyViewState();
    const poseScratch = {
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
    };
    const projScratch: ProjectedMarker[] = Array.from({ length: MAX_SURVEY_CALLOUTS }, () => ({
      x: 0,
      y: 0,
      distanceM: 0,
      offScreen: false,
      behind: false,
      arrowDeg: 0,
    }));
    const rectScratch: CalloutRect[] = Array.from({ length: MAX_SURVEY_CALLOUTS }, () => ({
      x: 0,
      y: 0,
      halfW: 0,
      halfH: 0,
      active: false,
    }));

    // Start completely dormant: hidden, 0 DOM children, 0 rAF loops.
    el.hidden = true;

    let enabled = false;
    let visible = false;
    let mountedDom = false;
    let destroyed = false;
    let rafId = 0;

    let pins: readonly SurveyCalloutPin[] = [];
    let eventReadView: ((out: ViewState) => boolean) | null = null;
    let targetCanvas: HTMLCanvasElement | null = null;

    let adapter: CalloutMountAdapter | null = null;
    let reportedMode: CalloutRenderMode | null = null;
    const slots: CalloutSlot[] = [];

    const reducedMotionMq = win?.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
    const forcedColorsMq = win?.matchMedia?.('(forced-colors: active)') ?? null;
    let cleanObserver: MutationObserver | null = null;

    const isReducedMotion = (): boolean => reducedMotionMq?.matches ?? false;
    const isForcedColors = (): boolean => forcedColorsMq?.matches ?? false;

    const isCleanView = (): boolean => {
      const host = el.closest('.aw-ui');
      if (host?.classList.contains('aw-clean')) return true;
      if (doc.documentElement?.classList.contains('aw-clean')) return true;
      if (doc.body?.classList.contains('aw-clean')) return true;
      return false;
    };

    const hasViewReader = (): boolean => Boolean(api.readViewSnapshot || eventReadView);

    const readActiveView = (out: ViewState): boolean => {
      try {
        if (api.readViewSnapshot?.(out)) return true;
      } catch {
        // Isolate host view reader errors from callout projection loop.
      }
      try {
        if (eventReadView?.(out)) return true;
      } catch {
        // Isolate event view reader errors from callout projection loop.
      }
      return false;
    };

    const recordModeTelemetry = (mode: CalloutRenderMode, fallback = false): void => {
      if (reportedMode === mode && !fallback) return;
      reportedMode = mode;
      try {
        obs.event('ui.survey_callouts.mode', fallback ? { mode, fallback: true } : { mode });
      } catch {
        // Isolate telemetry emission failures from callout rendering.
      }
    };

    const rebuildAdapter = (): void => {
      if (!mountedDom || destroyed) return;
      const prevAdapter = adapter;
      const nextAdapter = createCalloutMountAdapter(
        el,
        targetCanvas,
        isReducedMotion(),
        isForcedColors(),
      );
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (slot) nextAdapter.root.append(slot.root);
      }
      prevAdapter?.destroy();
      adapter = nextAdapter;
      recordModeTelemetry(nextAdapter.mode);
    };

    const ensureDom = (): void => {
      if (mountedDom) return;
      mountedDom = true;

      el.append(h('style', {}, CSS));
      adapter = createCalloutMountAdapter(el, targetCanvas, isReducedMotion(), isForcedColors());
      recordModeTelemetry(adapter.mode);

      const frag = doc.createDocumentFragment();
      for (let i = 0; i < MAX_SURVEY_CALLOUTS; i++) {
        const { svg: iconSvg, path: iconPath } = makeKindIconSvg(doc);
        const arrow = makeArrowSvg(doc);
        arrow.setAttribute('hidden', '');
        const kindEl = h('span', { class: 'aw-sc-kind' });
        const titleEl = h('span', { class: 'aw-sc-title' });
        const distEl = h('span', { class: 'aw-sc-dist' });
        const newEl = h('span', { class: 'aw-sc-new', hidden: true }, 'New');
        const hintEl = h('span', { class: 'aw-sc-hint', hidden: true });
        const tick = h('span', { class: 'aw-sc-tick', 'aria-hidden': 'true' });
        const row = h(
          'div',
          { class: 'aw-sc-row' },
          iconSvg,
          arrow,
          kindEl,
          titleEl,
          distEl,
          newEl,
        );
        // `role="group"` with concise `aria-label`; intentionally zero `aria-live` so
        // `survey-readout` remains the single screen-reader live announcer (#166).
        const root = h(
          'div',
          {
            class: 'aw-sc-pin',
            role: 'group',
            hidden: true,
            'data-offscreen': 'false',
            'data-primary': 'false',
            'data-arch': 'false',
          },
          row,
          hintEl,
          tick,
        );
        slots.push({
          root,
          iconSvg,
          iconPath,
          arrow,
          kindEl,
          titleEl,
          distEl,
          newEl,
          hintEl,
          lastId: '',
          lastTitle: '',
          lastKind: '',
          lastIcon: 'ground',
          lastDist: '',
          lastHint: '',
          lastPrimary: false,
          lastNew: false,
          lastArch: false,
          lastOff: false,
          lastAriaLabel: '',
          lastX: Number.NaN,
          lastY: Number.NaN,
          lastDeg: Number.NaN,
          halfW: 0,
          halfH: 0,
          sizeDirty: false,
          visibleThisFrame: false,
        });
        frag.append(root);
      }
      adapter.root.append(frag);

      if (typeof MutationObserver !== 'undefined') {
        cleanObserver = new MutationObserver(() => {
          if (destroyed) return;
          if (isCleanView()) {
            stopLoop();
            hideAll();
          } else if (enabled && visible && pins.length > 0) {
            projectAll();
            syncLoop();
          }
        });
        const host = el.closest('.aw-ui');
        if (host) cleanObserver.observe(host, { attributes: true, attributeFilter: ['class'] });
        if (doc.documentElement) {
          cleanObserver.observe(doc.documentElement, {
            attributes: true,
            attributeFilter: ['class'],
          });
        }
        if (doc.body) {
          cleanObserver.observe(doc.body, {
            attributes: true,
            attributeFilter: ['class'],
          });
        }
      }
    };

    const stopLoop = (): void => {
      if (rafId !== 0 && win) {
        try {
          win.cancelAnimationFrame(rafId);
        } catch {
          // Ignore host cancelAnimationFrame errors during teardown.
        }
        rafId = 0;
      }
    };

    const hideAll = (): void => {
      let changed = false;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (slot && !slot.root.hidden) {
          slot.root.hidden = true;
          changed = true;
        }
      }
      if (changed && adapter) {
        const modeBefore = adapter.mode;
        adapter.notifyDirty();
        if (adapter.mode !== modeBefore) recordModeTelemetry(adapter.mode, true);
      }
    };

    const shouldRunLoop = (): boolean =>
      !destroyed && enabled && visible && !isCleanView() && pins.length > 0 && hasViewReader();

    const projectAll = (): void => {
      const count = Math.min(pins.length, MAX_SURVEY_CALLOUTS);
      if (!enabled || !visible || isCleanView() || count === 0 || !readActiveView(viewScratch)) {
        hideAll();
        return;
      }

      const width = el.clientWidth || win?.innerWidth || 1280;
      const height = el.clientHeight || win?.innerHeight || 720;
      poseScratch.pos.ts0 = viewScratch.ts0;
      poseScratch.pos.s = viewScratch.s;
      poseScratch.pos.u = viewScratch.u;
      poseScratch.pos.h = viewScratch.h;
      poseScratch.yaw = viewScratch.yaw;
      poseScratch.pitch = viewScratch.pitch;
      poseScratch.fovRad = viewScratch.fovRad;

      const radiusM = state.ring.radiusM;
      const circumferenceM = state.ring.circumferenceM;
      const reducedMotion = isReducedMotion();
      let anyChanged = false;

      // Pass 1 (write-only): project every pin into scratch buffers and update text/icons
      // without reading layout geometry so dirty callouts incur at most one batched reflow (#1182).
      let anySizeDirty = false;
      for (let i = 0; i < count; i++) {
        const pin = pins[i];
        const slot = slots[i];
        const proj = projScratch[i];
        const rect = rectScratch[i];
        if (!pin || !slot || !proj || !rect) continue;

        projectRingPosInto(
          poseScratch,
          pin.pos,
          radiusM,
          circumferenceM,
          width,
          height,
          proj,
          DEFAULT_MARKER_MARGIN_PX,
        );

        const invalid =
          !Number.isFinite(proj.distanceM) || !Number.isFinite(proj.x) || !Number.isFinite(proj.y);
        // Under `prefers-reduced-motion: reduce`, suppress off-screen edge-chasing pins cleanly
        // (the corner `survey-readout` panel remains the static fallback per #166).
        if (invalid || (reducedMotion && proj.offScreen)) {
          if (!slot.root.hidden) {
            slot.root.hidden = true;
            anyChanged = true;
          }
          slot.visibleThisFrame = false;
          slot.sizeDirty = false;
          rect.active = false;
          continue;
        }

        const wasHidden = slot.root.hidden;
        if (wasHidden) {
          slot.root.hidden = false;
          anyChanged = true;
        }
        slot.visibleThisFrame = true;

        let sizeDirty = Boolean(wasHidden) || slot.halfW === 0;
        if (pin.id !== slot.lastId) {
          slot.lastId = pin.id;
          setAttr(slot.root, 'data-pin-id', pin.id);
        }
        if (pin.isPrimary !== slot.lastPrimary) {
          slot.lastPrimary = pin.isPrimary;
          setAttr(slot.root, 'data-primary', String(pin.isPrimary));
          anyChanged = true;
        }
        if (pin.isArch !== slot.lastArch) {
          slot.lastArch = pin.isArch;
          setAttr(slot.root, 'data-arch', String(pin.isArch));
          anyChanged = true;
        }
        if (pin.title !== slot.lastTitle) {
          slot.lastTitle = pin.title;
          setText(slot.titleEl, pin.title);
          sizeDirty = true;
          anyChanged = true;
        }
        if (pin.kindLabel !== slot.lastKind) {
          slot.lastKind = pin.kindLabel;
          setText(slot.kindEl, pin.kindLabel);
          sizeDirty = true;
          anyChanged = true;
        }
        const iconKind = calloutIconKind(pin);
        if (iconKind !== slot.lastIcon) {
          slot.lastIcon = iconKind;
          setAttr(slot.iconPath, 'd', ICON_PATHS[iconKind]);
          setAttr(slot.root, 'data-icon', iconKind);
          anyChanged = true;
        }
        const distText = formatLength(proj.distanceM);
        if (distText !== slot.lastDist) {
          slot.lastDist = distText;
          setText(slot.distEl, distText);
          sizeDirty = true;
          anyChanged = true;
        }
        if (pin.isNew !== slot.lastNew) {
          slot.lastNew = pin.isNew;
          slot.newEl.hidden = !pin.isNew;
          sizeDirty = true;
          anyChanged = true;
        }
        const hintText = pin.isPrimary && pin.scaleHint ? pin.scaleHint : '';
        if (hintText !== slot.lastHint) {
          slot.lastHint = hintText;
          if (hintText.length > 0) {
            setText(slot.hintEl, hintText);
            slot.hintEl.hidden = false;
          } else {
            setText(slot.hintEl, '');
            slot.hintEl.hidden = true;
          }
          sizeDirty = true;
          anyChanged = true;
        }
        if (proj.offScreen !== slot.lastOff) {
          slot.lastOff = proj.offScreen;
          setAttr(slot.root, 'data-offscreen', String(proj.offScreen));
          slot.iconSvg.toggleAttribute('hidden', proj.offScreen);
          slot.arrow.toggleAttribute('hidden', !proj.offScreen);
          sizeDirty = true;
          anyChanged = true;
        }
        const ariaLabel = `${pin.kindLabel}: ${pin.title}, ${distText}${pin.isNew ? ', new' : ''}${proj.offScreen ? ', off-screen' : ''}`;
        if (ariaLabel !== slot.lastAriaLabel) {
          slot.lastAriaLabel = ariaLabel;
          setAttr(slot.root, 'aria-label', ariaLabel);
        }

        slot.sizeDirty = sizeDirty;
        if (sizeDirty) anySizeDirty = true;
      }

      // Pass 1b (read-only): measure dirty callout dimensions in one contiguous layout pass,
      // then populate rectScratch for overlap separation.
      if (anySizeDirty) {
        for (let i = 0; i < count; i++) {
          const slot = slots[i];
          if (!slot?.visibleThisFrame || !slot.sizeDirty) continue;
          slot.halfW = slot.root.offsetWidth * 0.5;
          slot.halfH = slot.root.offsetHeight * 0.5;
          slot.sizeDirty = false;
        }
      }
      for (let i = 0; i < count; i++) {
        const slot = slots[i];
        const proj = projScratch[i];
        const rect = rectScratch[i];
        if (!slot || !proj || !rect || !slot.visibleThisFrame) continue;
        const padX = Math.max(12, slot.halfW + 12);
        const padY = Math.max(12, slot.halfH + 12);
        const drawX =
          width > padX * 2 ? Math.max(padX, Math.min(width - padX, proj.x)) : width * 0.5;
        const drawY =
          height > padY * 2 ? Math.max(padY, Math.min(height - padY, proj.y)) : height * 0.5;

        rect.x = drawX;
        rect.y = drawY;
        rect.halfW = slot.halfW;
        rect.halfH = slot.halfH;
        rect.active = !proj.offScreen;
      }

      // Pass 2: zero-allocation vertical overlap separation for on-screen callouts.
      resolveCalloutOverlaps(rectScratch, height, DEFAULT_MARKER_MARGIN_PX, count);

      // Pass 3: quantized CSS transform writes (translate3d only -> CLS = 0).
      for (let i = 0; i < count; i++) {
        const slot = slots[i];
        const proj = projScratch[i];
        const rect = rectScratch[i];
        if (!slot || !proj || !rect || slot.root.hidden) continue;

        const deg = proj.offScreen ? proj.arrowDeg : 0;
        if (shouldUpdateTransform(slot.lastX, slot.lastY, slot.lastDeg, rect.x, rect.y, deg)) {
          slot.lastX = rect.x;
          slot.lastY = rect.y;
          slot.lastDeg = deg;
          slot.root.dataset.x = rect.x.toFixed(1);
          slot.root.dataset.y = rect.y.toFixed(1);
          slot.root.style.transform = `translate3d(${rect.x.toFixed(1)}px, ${rect.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
          if (proj.offScreen) {
            slot.arrow.style.transform = `rotate(${deg.toFixed(1)}deg)`;
          }
          anyChanged = true;
        }
      }

      for (let i = count; i < slots.length; i++) {
        const slot = slots[i];
        if (slot && !slot.root.hidden) {
          slot.root.hidden = true;
          anyChanged = true;
        }
      }

      if (anyChanged && adapter) {
        const modeBefore = adapter.mode;
        adapter.notifyDirty();
        if (adapter.mode !== modeBefore) recordModeTelemetry(adapter.mode, true);
      }
    };

    const frame = (): void => {
      rafId = 0;
      if (!shouldRunLoop()) {
        hideAll();
        return;
      }
      projectAll();
      if (shouldRunLoop() && win) {
        try {
          rafId = win.requestAnimationFrame(frame);
        } catch {
          rafId = 0;
        }
      }
    };

    const syncLoop = (): void => {
      if (!shouldRunLoop()) {
        stopLoop();
        return;
      }
      if (rafId === 0 && win) {
        try {
          rafId = win.requestAnimationFrame(frame);
        } catch {
          rafId = 0;
        }
      }
    };

    const onMediaChange = (): void => {
      if (destroyed || !mountedDom) return;
      rebuildAdapter();
      if (enabled && visible) {
        projectAll();
        syncLoop();
      }
    };

    reducedMotionMq?.addEventListener?.('change', onMediaChange);
    forcedColorsMq?.addEventListener?.('change', onMediaChange);

    const applyDetail = (detail: SurveyCalloutsDetail | undefined): void => {
      if (destroyed) return;
      if (!detail?.enabled) {
        enabled = false;
        visible = false;
        pins = [];
        eventReadView = null;
        stopLoop();
        if (mountedDom) hideAll();
        el.hidden = true;
        return;
      }

      enabled = true;
      visible = Boolean(detail.visible);
      if (detail.readView !== undefined) {
        eventReadView = detail.readView;
      }
      if (detail.pins !== undefined) {
        pins = detail.pins;
      }
      const canvasChanged = detail.canvas !== undefined && detail.canvas !== targetCanvas;
      if (detail.canvas !== undefined) {
        targetCanvas = detail.canvas;
      }

      if (!visible) {
        stopLoop();
        if (mountedDom) hideAll();
        el.hidden = true;
        return;
      }

      el.hidden = false;
      ensureDom();
      if (canvasChanged) {
        rebuildAdapter();
      }
      projectAll();
      syncLoop();
    };

    const onCalloutsEvent = (evt: Event): void => {
      if (destroyed || !evt || typeof evt !== 'object') return;
      const detail = normalizeSurveyCalloutsDetail((evt as CustomEvent<unknown>).detail);
      if (!detail) return;
      applyDetail(detail);
    };

    try {
      doc.addEventListener(SURVEY_CALLOUTS_EVENT, onCalloutsEvent);
    } catch {
      // Ignore host document listener attachment failures.
    }

    // Seed activation if `apps/web` set the dataset key before lazy UI mount completed.
    if (isDatasetEnabled(doc)) {
      enabled = true;
      visible = true;
      el.hidden = false;
      ensureDom();
    }

    // Notify any already-booted flag controller so it replays active state & pins synchronously.
    try {
      doc.dispatchEvent(new CustomEvent(SURVEY_CALLOUTS_READY_EVENT));
    } catch {
      // Isolate ready handshake listener failures.
    }

    return {
      render(changed) {
        if (destroyed || !enabled || !visible) return;
        if (changed.size > 0 && !changed.has('ring') && !changed.has('address')) return;
        projectAll();
        syncLoop();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        enabled = false;
        visible = false;
        mountedDom = false;
        pins = [];
        eventReadView = null;
        targetCanvas = null;
        stopLoop();
        try {
          doc.removeEventListener(SURVEY_CALLOUTS_EVENT, onCalloutsEvent);
        } catch {
          // Ignore host document listener removal failures.
        }
        try {
          reducedMotionMq?.removeEventListener?.('change', onMediaChange);
          forcedColorsMq?.removeEventListener?.('change', onMediaChange);
        } catch {
          // Ignore media query teardown errors.
        }
        cleanObserver?.disconnect();
        cleanObserver = null;
        adapter?.destroy();
        adapter = null;
        slots.length = 0;
        el.replaceChildren();
        el.hidden = true;
      },
    };
  },
};

export default panel;
