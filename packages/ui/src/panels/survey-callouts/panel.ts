// Diegetic projected world-space survey callouts panel (`?flags=ui-survey-callouts`,
// `docs/tasks/ui-survey-callouts.md`, #166 Part 2): anchors up to 3 recent survey pins
// directly onto surveyed 3D ring coordinates using float64 cylindrical projection and an
// isolated HTML-in-canvas mount seam, staying 100% dormant when the flag is off.
import { emptyViewState } from '@arcward/core';
import { obs } from '@arcward/obs';
import { h, setText } from '../../dom.ts';
import { formatLength } from '../../format.ts';
import type { Panel } from '../../types.ts';
import {
  DEFAULT_MARKER_MARGIN_PX,
  type ProjectedMarker,
  projectRingPosInto,
} from '../waypoints/project.ts';
import { type CalloutRect, resolveCalloutOverlaps, shouldUpdateTransform } from './callout.ts';
import { type CalloutMountAdapter, createCalloutMountAdapter } from './html-in-canvas.ts';
import {
  MAX_SURVEY_CALLOUTS,
  SURVEY_CALLOUTS_DATASET_KEY,
  SURVEY_CALLOUTS_EVENT,
  SURVEY_CALLOUTS_FLAG,
  SURVEY_CALLOUTS_READY_EVENT,
  type SurveyCalloutPin,
  type SurveyCalloutsDetail,
} from './types.ts';

const CSS = `
.aw-panel.aw-p-survey-callouts {
  display: none;
}
.aw-sc-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  z-index: 2;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: calc(0.8125rem * clamp(0.75, var(--aw-scale, 1), 2));
  line-height: 1.32;
  color: var(--aw-text, #f3f6fb);
  font-variant-numeric: tabular-nums;
}
.aw-ui.aw-clean > .aw-sc-layer,
html.aw-clean .aw-sc-layer {
  display: none;
}
.aw-sc-card {
  position: absolute;
  left: 0;
  top: 0;
  display: inline-flex;
  flex-direction: column;
  gap: 0.14em;
  max-width: 19em;
  padding: 0.34em 0.62em;
  border-radius: 0.62em;
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
  border: 1px solid rgb(255 255 255 / 0.24);
  color: var(--aw-text, #f3f6fb);
  font-size: 0.92em;
  box-shadow: 0 3px 12px rgb(0 0 0 / 0.46);
  backdrop-filter: blur(8px);
  will-change: transform;
}
.aw-sc-card[hidden] {
  display: none;
}
.aw-sc-card[data-primary="true"] {
  border-color: rgb(255 200 114 / 0.72);
}
.aw-sc-card[data-arch="true"] {
  border-color: rgb(156 218 255 / 0.72);
}
.aw-sc-card[data-offscreen="true"] {
  border-color: var(--aw-accent, #ffc872);
}
.aw-sc-card[data-offscreen="false"]::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 100%;
  width: 1px;
  height: 0.65em;
  background: rgb(255 255 255 / 0.52);
  transform: translateX(-50%);
}
.aw-sc-card[data-primary="true"][data-offscreen="false"]::after {
  background: var(--aw-accent, #ffc872);
}
.aw-sc-row {
  display: flex;
  align-items: center;
  gap: 0.36em;
  white-space: nowrap;
}
.aw-sc-glyph,
.aw-sc-arrow {
  flex: 0 0 auto;
  width: 0.95em;
  height: 0.95em;
  color: var(--aw-accent, #ffc872);
}
.aw-sc-card[data-arch="true"] .aw-sc-glyph {
  color: #9cdaff;
}
.aw-sc-glyph[hidden],
.aw-sc-arrow[hidden] {
  display: none;
}
.aw-sc-title {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  color: var(--aw-text, #f3f6fb);
}
.aw-sc-new {
  flex: 0 0 auto;
  padding: 0.04em 0.38em;
  border-radius: 999px;
  background: rgb(255 200 114 / 0.24);
  border: 1px solid rgb(255 200 114 / 0.68);
  color: var(--aw-text, #f3f6fb);
  font-size: 0.78em;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.aw-sc-new[hidden] {
  display: none;
}
.aw-sc-dist {
  flex: 0 0 auto;
  margin-left: auto;
  font-weight: 600;
  color: var(--aw-text, #f3f6fb);
}
.aw-sc-meta {
  color: var(--aw-dim, #c3ccdc);
  font-size: 0.88em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-sc-hint {
  color: var(--aw-dim, #c3ccdc);
  font-size: 0.84em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-sc-hint[hidden] {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-sc-card,
  .aw-sc-arrow {
    transition: none;
  }
}
@media (prefers-reduced-transparency: reduce) {
  .aw-sc-card {
    background: rgb(10 13 20 / 0.96);
    backdrop-filter: none;
  }
}
@media (prefers-contrast: more) {
  .aw-sc-card {
    background: rgb(8 10 16 / 0.98);
    border-color: #ffffff;
    backdrop-filter: none;
  }
}
@media (forced-colors: active) {
  .aw-sc-card {
    background: Canvas;
    color: CanvasText;
    border-color: Highlight;
    backdrop-filter: none;
    box-shadow: none;
  }
  .aw-sc-glyph,
  .aw-sc-arrow {
    color: Highlight;
  }
  .aw-sc-title,
  .aw-sc-dist,
  .aw-sc-meta,
  .aw-sc-hint,
  .aw-sc-new {
    color: CanvasText;
  }
}
`;

const SVG_NS = 'http://www.w3.org/2000/svg';

function makeKindGlyphSvg(doc: Document): { svg: SVGSVGElement; path: SVGPathElement } {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-sc-glyph');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.4');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return { svg, path };
}

function glyphPathForPin(pin: SurveyCalloutPin): string {
  if (pin.isArch) return 'M1.5 9.5 Q6 1.5 10.5 9.5'; // curved arch arc
  if (pin.kindLabel.startsWith('Water'))
    return 'M1.5 5 Q3.5 3 6 5 T10.5 5 M1.5 8.2 Q3.5 6.2 6 8.2 T10.5 8.2'; // wave
  if (pin.kindLabel !== 'Ground') return 'M6 1.5 L10.5 6 L6 10.5 L1.5 6 Z'; // diamond landmark
  return 'M6 1.5 V4 M6 8 V10.5 M1.5 6 H4 M8 6 H10.5'; // ground reticle crosshair
}

function makeArrowSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-sc-arrow');
  svg.setAttribute('aria-hidden', 'true');
  const poly = doc.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '10.5,6 2.5,1.8 4.4,6 2.5,10.2');
  poly.setAttribute('fill', 'currentColor');
  svg.append(poly);
  return svg;
}

interface CalloutSlot {
  root: HTMLDivElement;
  glyph: SVGSVGElement;
  glyphPath: SVGPathElement;
  arrow: SVGSVGElement;
  title: HTMLSpanElement;
  newBadge: HTMLSpanElement;
  dist: HTMLSpanElement;
  meta: HTMLSpanElement;
  hint: HTMLSpanElement;
  lastX: number;
  lastY: number;
  lastDeg: number;
  lastOff: boolean;
  lastPinId: string;
  lastTitle: string;
  lastMeta: string;
  lastDist: string;
  lastHint: string;
  lastAria: string;
  lastGlyphD: string;
  lastPrimary: boolean;
  lastArch: boolean;
  lastNew: boolean;
  width: number;
  height: number;
}

function isDatasetEnabled(doc: Document): boolean {
  const raw = doc.documentElement?.dataset?.[SURVEY_CALLOUTS_DATASET_KEY];
  return raw === '1' || raw === 'true';
}

function queryMatches(win: Window | null, query: string): boolean {
  try {
    return Boolean(win?.matchMedia?.(query).matches);
  } catch {
    return false;
  }
}

const panel: Panel = {
  id: 'survey-callouts',
  area: 'top-left',
  order: 99,
  mount({ api, state, el }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const overlayHost = (el.closest('.aw-ui') as HTMLElement | null) ?? el;

    const viewScratch = emptyViewState();
    const poseScratch = {
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
    };
    const projScratch: ProjectedMarker[] = [];
    const rectScratch: CalloutRect[] = [];
    const activeSlotIndices: number[] = [];
    for (let i = 0; i < MAX_SURVEY_CALLOUTS; i++) {
      projScratch.push({ x: 0, y: 0, distanceM: 0, offScreen: false, behind: false, arrowDeg: 0 });
      rectScratch.push({ x: 0, y: 0, width: 160, height: 42 });
    }

    el.hidden = true;

    let enabled = false;
    let visible = true;
    let pins: readonly SurveyCalloutPin[] = [];
    let adapter: CalloutMountAdapter | null = null;
    let styleEl: HTMLStyleElement | null = null;
    const slots: CalloutSlot[] = [];
    let rafId = 0;
    let destroyed = false;
    let modeReported = false;
    let cleanObserver: MutationObserver | null = null;

    const isCleanView = (): boolean =>
      overlayHost.classList.contains('aw-clean') ||
      doc.documentElement.classList.contains('aw-clean');

    const stopLoop = () => {
      if (rafId !== 0 && win) {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const hideAll = () => {
      let dirty = false;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (slot && !slot.root.hidden) {
          slot.root.hidden = true;
          dirty = true;
        }
      }
      if (dirty) adapter?.notifyDirty();
    };

    const ensureMounted = () => {
      if (adapter) return;
      const reducedMotion = queryMatches(win, '(prefers-reduced-motion: reduce)');
      const forcedColors = queryMatches(win, '(forced-colors: active)');
      const canvas = doc.querySelector<HTMLCanvasElement>('canvas');
      adapter = createCalloutMountAdapter(overlayHost, canvas, reducedMotion, forcedColors);

      styleEl = h('style', {}, CSS);
      adapter.root.append(styleEl);

      const frag = doc.createDocumentFragment();
      for (let i = 0; i < MAX_SURVEY_CALLOUTS; i++) {
        const { svg: glyph, path: glyphPath } = makeKindGlyphSvg(doc);
        const arrow = makeArrowSvg(doc);
        arrow.setAttribute('hidden', '');
        const title = h('span', { class: 'aw-sc-title' });
        const newBadge = h('span', { class: 'aw-sc-new', hidden: true }, 'New');
        const dist = h('span', { class: 'aw-sc-dist' });
        const topRow = h('div', { class: 'aw-sc-row' }, glyph, arrow, title, newBadge, dist);
        const meta = h('span', { class: 'aw-sc-meta' });
        const hint = h('span', { class: 'aw-sc-hint', hidden: true });
        const card = h(
          'div',
          {
            class: 'aw-sc-card',
            role: 'group',
            hidden: true,
            'data-offscreen': 'false',
            'data-primary': 'false',
            'data-arch': 'false',
          },
          topRow,
          meta,
          hint,
        );
        slots.push({
          root: card,
          glyph,
          glyphPath,
          arrow,
          title,
          newBadge,
          dist,
          meta,
          hint,
          lastX: Number.NaN,
          lastY: Number.NaN,
          lastDeg: Number.NaN,
          lastOff: false,
          lastPinId: '',
          lastTitle: '',
          lastMeta: '',
          lastDist: '',
          lastHint: '',
          lastAria: '',
          lastGlyphD: '',
          lastPrimary: false,
          lastArch: false,
          lastNew: false,
          width: 0,
          height: 0,
        });
        frag.append(card);
      }
      adapter.root.append(frag);

      if (!modeReported) {
        modeReported = true;
        obs.event('ui.survey_callouts.mode', { mode: adapter.mode });
      }

      if (typeof MutationObserver !== 'undefined' && !cleanObserver) {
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
        cleanObserver.observe(overlayHost, { attributes: true, attributeFilter: ['class'] });
        if (doc.documentElement !== overlayHost) {
          cleanObserver.observe(doc.documentElement, {
            attributes: true,
            attributeFilter: ['class'],
          });
        }
      }
    };

    const projectAll = () => {
      if (!adapter) return;
      const count = Math.min(pins.length, MAX_SURVEY_CALLOUTS);
      if (
        !enabled ||
        !visible ||
        count === 0 ||
        isCleanView() ||
        !api.readViewSnapshot?.(viewScratch)
      ) {
        hideAll();
        return;
      }

      const reducedMotion = queryMatches(win, '(prefers-reduced-motion: reduce)');
      const width = adapter.root.clientWidth || overlayHost.clientWidth || win?.innerWidth || 1280;
      const height =
        adapter.root.clientHeight || overlayHost.clientHeight || win?.innerHeight || 720;

      poseScratch.pos.ts0 = viewScratch.ts0;
      poseScratch.pos.s = viewScratch.s;
      poseScratch.pos.u = viewScratch.u;
      poseScratch.pos.h = viewScratch.h;
      poseScratch.yaw = viewScratch.yaw;
      poseScratch.pitch = viewScratch.pitch;
      poseScratch.fovRad = viewScratch.fovRad;

      const radiusM = state.ring.radiusM;
      const circumferenceM = state.ring.circumferenceM;

      let dirty = false;
      let onScreenCount = 0;
      activeSlotIndices.length = 0;

      // Pass 1: project all active pins, update DOM content/metrics, collect on-screen rects.
      for (let i = 0; i < count; i++) {
        const pin = pins[i];
        const slot = slots[i];
        const proj = projScratch[i];
        if (!pin || !slot || !proj) continue;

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

        const hideForInvalid =
          !Number.isFinite(proj.distanceM) || !Number.isFinite(proj.x) || !Number.isFinite(proj.y);
        const hideForReducedMotion = reducedMotion && proj.offScreen;

        if (hideForInvalid || hideForReducedMotion) {
          if (!slot.root.hidden) {
            slot.root.hidden = true;
            dirty = true;
          }
          continue;
        }

        const wasHidden = slot.root.hidden;
        if (wasHidden) {
          slot.root.hidden = false;
          dirty = true;
        }

        let sizeDirty = wasHidden || slot.width === 0 || slot.height === 0;
        if (pin.id !== slot.lastPinId) {
          slot.lastPinId = pin.id;
          slot.root.dataset.pinId = pin.id;
        }
        if (pin.isPrimary !== slot.lastPrimary) {
          slot.lastPrimary = pin.isPrimary;
          slot.root.dataset.primary = String(pin.isPrimary);
          dirty = true;
        }
        if (pin.isArch !== slot.lastArch) {
          slot.lastArch = pin.isArch;
          slot.root.dataset.arch = String(pin.isArch);
          dirty = true;
        }
        if (pin.isNew !== slot.lastNew) {
          slot.lastNew = pin.isNew;
          slot.newBadge.hidden = !pin.isNew;
          sizeDirty = true;
          dirty = true;
        }
        if (pin.title !== slot.lastTitle) {
          slot.lastTitle = pin.title;
          setText(slot.title, pin.title);
          sizeDirty = true;
          dirty = true;
        }

        const glyphD = glyphPathForPin(pin);
        if (glyphD !== slot.lastGlyphD) {
          slot.lastGlyphD = glyphD;
          slot.glyphPath.setAttribute('d', glyphD);
          dirty = true;
        }

        const metaText = pin.material ? `${pin.kindLabel} · ${pin.material}` : pin.kindLabel;
        if (metaText !== slot.lastMeta) {
          slot.lastMeta = metaText;
          setText(slot.meta, metaText);
          sizeDirty = true;
          dirty = true;
        }

        const distText = formatLength(proj.distanceM);
        if (distText !== slot.lastDist) {
          slot.lastDist = distText;
          setText(slot.dist, distText);
          sizeDirty = true;
          dirty = true;
        }

        const hintText = pin.isPrimary && pin.scaleHint ? pin.scaleHint : '';
        if (hintText !== slot.lastHint) {
          slot.lastHint = hintText;
          slot.hint.hidden = hintText.length === 0;
          setText(slot.hint, hintText);
          sizeDirty = true;
          dirty = true;
        }

        if (proj.offScreen !== slot.lastOff) {
          slot.lastOff = proj.offScreen;
          slot.root.dataset.offscreen = String(proj.offScreen);
          slot.glyph.toggleAttribute('hidden', proj.offScreen);
          slot.arrow.toggleAttribute('hidden', !proj.offScreen);
          sizeDirty = true;
          dirty = true;
        }

        const aria = `${pin.title}, ${metaText}, ${distText}${proj.offScreen ? ', off-screen' : ''}`;
        if (aria !== slot.lastAria) {
          slot.lastAria = aria;
          slot.root.setAttribute('aria-label', aria);
        }

        if (sizeDirty) {
          slot.width = slot.root.offsetWidth || 160;
          slot.height = slot.root.offsetHeight || 42;
        }

        const halfW = slot.width * 0.5;
        const halfH = slot.height * 0.5;
        const padX = Math.max(12, halfW + 12);
        const padY = Math.max(12, halfH + 12);
        const baseX =
          width > padX * 2 ? Math.max(padX, Math.min(width - padX, proj.x)) : width * 0.5;
        const baseY =
          height > padY * 2 ? Math.max(padY, Math.min(height - padY, proj.y)) : height * 0.5;

        if (!proj.offScreen) {
          const rect = rectScratch[onScreenCount];
          if (rect) {
            rect.x = baseX;
            rect.y = baseY;
            rect.width = slot.width;
            rect.height = slot.height;
          }
          activeSlotIndices[onScreenCount] = i;
          onScreenCount += 1;
        } else {
          const nextDeg = proj.arrowDeg;
          if (shouldUpdateTransform(slot.lastX, slot.lastY, slot.lastDeg, baseX, baseY, nextDeg)) {
            slot.lastX = baseX;
            slot.lastY = baseY;
            slot.lastDeg = nextDeg;
            slot.arrow.style.transform = `rotate(${nextDeg.toFixed(1)}deg)`;
            slot.root.dataset.x = baseX.toFixed(1);
            slot.root.dataset.y = baseY.toFixed(1);
            slot.root.style.transform = `translate3d(${baseX.toFixed(1)}px, ${baseY.toFixed(1)}px, 0) translate(-50%, -50%)`;
            dirty = true;
          }
        }
      }

      // Pass 2: separate overlapping on-screen callouts in place and commit quantized transforms.
      if (onScreenCount > 1) {
        resolveCalloutOverlaps(rectScratch, height, 12, onScreenCount);
      }
      for (let k = 0; k < onScreenCount; k++) {
        const idx = activeSlotIndices[k];
        const rect = rectScratch[k];
        if (idx === undefined || !rect) continue;
        const slot = slots[idx];
        if (!slot) continue;
        if (shouldUpdateTransform(slot.lastX, slot.lastY, slot.lastDeg, rect.x, rect.y, 0)) {
          slot.lastX = rect.x;
          slot.lastY = rect.y;
          slot.lastDeg = 0;
          slot.root.dataset.x = rect.x.toFixed(1);
          slot.root.dataset.y = rect.y.toFixed(1);
          slot.root.style.transform = `translate3d(${rect.x.toFixed(1)}px, ${rect.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
          dirty = true;
        }
      }

      // Hide unused slots.
      for (let i = count; i < slots.length; i++) {
        const slot = slots[i];
        if (slot && !slot.root.hidden) {
          slot.root.hidden = true;
          dirty = true;
        }
      }

      if (dirty) adapter.notifyDirty();
    };

    const frame = () => {
      rafId = 0;
      if (destroyed || !enabled || !visible || pins.length === 0 || isCleanView()) return;
      projectAll();
      if (
        !destroyed &&
        win &&
        enabled &&
        visible &&
        pins.length > 0 &&
        !isCleanView() &&
        api.readViewSnapshot
      ) {
        rafId = win.requestAnimationFrame(frame);
      }
    };

    const syncLoop = () => {
      if (
        destroyed ||
        !enabled ||
        !visible ||
        pins.length === 0 ||
        isCleanView() ||
        !api.readViewSnapshot
      ) {
        stopLoop();
        return;
      }
      if (rafId === 0 && win) {
        rafId = win.requestAnimationFrame(frame);
      }
    };

    const applyDetail = (detail: SurveyCalloutsDetail) => {
      if (destroyed) return;
      enabled = Boolean(detail.enabled);
      visible = Boolean(detail.visible);
      if (detail.pins !== undefined) {
        pins = detail.pins;
      } else if (!enabled) {
        pins = [];
      }
      if (!enabled) {
        stopLoop();
        hideAll();
        return;
      }
      ensureMounted();
      projectAll();
      syncLoop();
    };

    const onCalloutsEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<SurveyCalloutsDetail>).detail;
      if (!detail || typeof detail !== 'object') return;
      applyDetail(detail);
    };
    doc.addEventListener(SURVEY_CALLOUTS_EVENT, onCalloutsEvent);

    // Honor early dataset seed if boot ran before mountUi.
    if (isDatasetEnabled(doc)) {
      enabled = true;
      ensureMounted();
    }
    // Notify any already-mounted boot controller to replay active pins synchronously (#959).
    doc.dispatchEvent(new CustomEvent(SURVEY_CALLOUTS_READY_EVENT));

    return {
      render(changed) {
        if (destroyed) return;
        if (changed.size > 0 && !changed.has('ring') && !changed.has('address')) {
          return;
        }
        if (
          !enabled &&
          (isDatasetEnabled(doc) || state.address.flags.includes(SURVEY_CALLOUTS_FLAG))
        ) {
          // Stay dormant with 0 rAF until SURVEY_CALLOUTS_EVENT delivers pins (or dataset seed was set).
          if (isDatasetEnabled(doc)) {
            enabled = true;
            ensureMounted();
          }
          return;
        }
        if (enabled && visible && pins.length > 0) {
          projectAll();
          syncLoop();
        }
      },
      destroy() {
        destroyed = true;
        stopLoop();
        doc.removeEventListener(SURVEY_CALLOUTS_EVENT, onCalloutsEvent);
        cleanObserver?.disconnect();
        cleanObserver = null;
        adapter?.destroy();
        adapter = null;
        styleEl = null;
        slots.length = 0;
        pins = [];
      },
    };
  },
};

export default panel;
