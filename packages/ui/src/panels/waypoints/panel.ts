// Waypoint markers layer (`?flags=ui-atlas-and-waypoints`, design 20): projects up to 16
// ring-coordinate waypoints into screen space each animation frame using the shared view
// snapshot so markers on nearby ground and the curved overhead arch stay pinned as the
// ring rotates, clamping off-screen and behind-camera targets to the viewport edge with a
// directional arrow and formatting distances with the same unit helper as `survey-readout`.
import { emptyViewState, type Waypoint } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import { formatLength } from '../../format.ts';
import type { Panel } from '../../types.ts';
import { isExploreEnabled } from '../atlas/helpers.ts';
import { MAX_WAYPOINTS, type ProjectedMarker, projectRingPosInto } from './project.ts';

/** Maximum display length for sanitized waypoint marker labels. */
export const MAX_WAYPOINT_LABEL_LEN = 96;

export const WAYPOINTS_STYLE_ID = 'aw-waypoints-style';

export const WAYPOINTS_CSS = `
.aw-panel.aw-p-waypoints {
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
  z-index: 1;
}
.aw-panel.aw-p-waypoints:empty,
.aw-panel.aw-p-waypoints[hidden],
html.aw-clean .aw-panel.aw-p-waypoints,
body.aw-clean .aw-panel.aw-p-waypoints,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-waypoints,
.aw-ui.aw-clean .aw-panel.aw-p-waypoints,
.aw-clean .aw-panel.aw-p-waypoints { display: none; }
.aw-wp-marker {
  position: absolute;
  left: 0;
  top: 0;
  display: inline-flex;
  align-items: center;
  gap: 0.36em;
  max-width: 16em;
  padding: 0.24em 0.56em;
  border-radius: 999px;
  background: rgb(10 13 20 / 0.88);
  border: 1px solid rgb(255 200 114 / 0.62);
  color: var(--aw-text);
  font-size: 0.86em;
  line-height: 1.25;
  white-space: nowrap;
  box-shadow: 0 2px 10px rgb(0 0 0 / 0.48);
  will-change: transform;
}
.aw-wp-marker[hidden] { display: none; }
.aw-wp-marker[data-offscreen="true"] {
  border-color: var(--aw-accent);
  background: rgb(10 13 20 / 0.92);
}
.aw-wp-pin,
.aw-wp-arrow {
  flex: 0 0 auto;
  width: 0.9em;
  height: 0.9em;
  color: var(--aw-accent);
}
.aw-wp-pin[hidden],
.aw-wp-arrow[hidden] { display: none; }
.aw-wp-label {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  color: var(--aw-text);
}
.aw-wp-dist {
  flex: 0 0 auto;
  font-size: 0.92em;
  color: var(--aw-dim);
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: reduce) {
  .aw-wp-marker { transition: none; }
}
@media (forced-colors: active) {
  .aw-wp-marker {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: Highlight;
  }
  .aw-wp-pin,
  .aw-wp-arrow { color: Highlight; }
  .aw-wp-label,
  .aw-wp-dist { color: CanvasText; }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(WAYPOINTS_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = WAYPOINTS_STYLE_ID;
  style.textContent = WAYPOINTS_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(WAYPOINTS_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function sanitizeWaypointLabel(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  let out = '';
  let prevSpace = true;
  for (let i = 0; i < value.length && out.length < MAX_WAYPOINT_LABEL_LEN; i++) {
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

const SVG_NS = 'http://www.w3.org/2000/svg';

function makePinSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-wp-pin');
  svg.setAttribute('aria-hidden', 'true');
  const poly = doc.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '6,1 11,6 6,11 1,6');
  poly.setAttribute('fill', 'currentColor');
  svg.append(poly);
  return svg;
}

function makeArrowSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-wp-arrow');
  svg.setAttribute('aria-hidden', 'true');
  // Points right (+x) at arrowDeg = 0 so CSS rotate(arrowDeg deg) matches atan2(dy, dx).
  const poly = doc.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '10.5,6 2.5,1.8 4.4,6 2.5,10.2');
  poly.setAttribute('fill', 'currentColor');
  svg.append(poly);
  return svg;
}

interface MarkerSlot {
  root: HTMLDivElement;
  pin: SVGSVGElement;
  arrow: SVGSVGElement;
  label: HTMLSpanElement;
  dist: HTMLSpanElement;
  lastX: number;
  lastY: number;
  lastDeg: number;
  lastOff: boolean;
  lastLabel: string;
  lastDist: string;
  halfW: number;
  halfH: number;
  projX: number;
  projY: number;
  projDeg: number;
  projOff: boolean;
  sizeDirty: boolean;
  visibleThisFrame: boolean;
}

const panel: Panel = {
  id: 'waypoints',
  area: 'top-left',
  order: 52,
  mount({ api, state, el }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const viewScratch = emptyViewState();
    const poseScratch = {
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
    };
    const projScratch: ProjectedMarker = {
      x: 0,
      y: 0,
      distanceM: 0,
      offScreen: false,
      behind: false,
      arrowDeg: 0,
    };

    let mountedDom = false;
    let styleAcquired = false;
    const slots: MarkerSlot[] = [];
    let waypoints: readonly Waypoint[] = [];
    let rafId = 0;
    let destroyed = false;

    const ensureDom = () => {
      if (mountedDom) return;
      mountedDom = true;
      if (!styleAcquired) {
        styleAcquired = true;
        acquireStyle(doc);
      }
      el.setAttribute('aria-hidden', 'true');
      const frag = doc.createDocumentFragment();
      for (let i = 0; i < MAX_WAYPOINTS; i++) {
        const pin = makePinSvg(doc);
        const arrow = makeArrowSvg(doc);
        arrow.setAttribute('hidden', '');
        const label = h('span', { class: 'aw-wp-label' });
        const dist = h('span', { class: 'aw-wp-dist' });
        const root = h(
          'div',
          { class: 'aw-wp-marker', hidden: true, 'data-offscreen': 'false' },
          pin,
          arrow,
          label,
          dist,
        );
        slots.push({
          root,
          pin,
          arrow,
          label,
          dist,
          lastX: Number.NaN,
          lastY: Number.NaN,
          lastDeg: Number.NaN,
          lastOff: false,
          lastLabel: '',
          lastDist: '',
          halfW: 0,
          halfH: 0,
          projX: 0,
          projY: 0,
          projDeg: 0,
          projOff: false,
          sizeDirty: false,
          visibleThisFrame: false,
        });
        frag.append(root);
      }
      el.append(frag);
    };

    const stopLoop = () => {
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

    const hideAll = () => {
      for (const slot of slots) {
        slot.root.hidden = true;
        slot.visibleThisFrame = false;
        slot.sizeDirty = false;
      }
    };

    const readSnapshotSafe = (): boolean => {
      if (!api.readViewSnapshot) return false;
      try {
        return Boolean(api.readViewSnapshot(viewScratch));
      } catch {
        return false;
      }
    };

    const projectAll = () => {
      const count = Math.min(waypoints.length, MAX_WAYPOINTS);
      if (count === 0 || !readSnapshotSafe()) {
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

      // Pass 1 (write-only): project every waypoint and update visibility/text/icons without
      // reading layout geometry so dirty markers incur at most one batched reflow (#1182).
      let anySizeDirty = false;
      for (let i = 0; i < count; i++) {
        const wp = waypoints[i];
        const slot = slots[i];
        if (!slot) continue;
        if (!wp || typeof wp !== 'object' || Array.isArray(wp)) {
          slot.root.hidden = true;
          slot.visibleThisFrame = false;
          slot.sizeDirty = false;
          continue;
        }
        projectRingPosInto(
          poseScratch,
          wp.pos,
          radiusM,
          circumferenceM,
          width,
          height,
          projScratch,
        );
        if (
          !Number.isFinite(projScratch.distanceM) ||
          !Number.isFinite(projScratch.x) ||
          !Number.isFinite(projScratch.y)
        ) {
          slot.root.hidden = true;
          slot.visibleThisFrame = false;
          slot.sizeDirty = false;
          continue;
        }
        const wasHidden = slot.root.hidden;
        slot.root.hidden = false;
        slot.visibleThisFrame = true;
        slot.projX = projScratch.x;
        slot.projY = projScratch.y;
        slot.projDeg = projScratch.arrowDeg;
        slot.projOff = projScratch.offScreen;
        slot.root.dataset.waypointId = String(wp.id);
        const labelText = sanitizeWaypointLabel(wp.label);
        const distText = formatLength(projScratch.distanceM);
        let sizeDirty = Boolean(wasHidden) || slot.halfW === 0;
        if (labelText !== slot.lastLabel) {
          slot.lastLabel = labelText;
          setText(slot.label, labelText);
          sizeDirty = true;
        }
        if (distText !== slot.lastDist) {
          slot.lastDist = distText;
          setText(slot.dist, distText);
          sizeDirty = true;
        }
        if (projScratch.offScreen !== slot.lastOff) {
          slot.lastOff = projScratch.offScreen;
          slot.root.dataset.offscreen = String(projScratch.offScreen);
          slot.pin.toggleAttribute('hidden', projScratch.offScreen);
          slot.arrow.toggleAttribute('hidden', !projScratch.offScreen);
          sizeDirty = true;
        }
        slot.sizeDirty = sizeDirty;
        if (sizeDirty) anySizeDirty = true;
      }
      for (let i = count; i < slots.length; i++) {
        const slot = slots[i];
        if (slot) {
          slot.root.hidden = true;
          slot.visibleThisFrame = false;
          slot.sizeDirty = false;
        }
      }

      // Pass 2 (read-only): measure newly dirty markers in one contiguous layout pass.
      if (anySizeDirty) {
        for (let i = 0; i < count; i++) {
          const slot = slots[i];
          if (!slot?.visibleThisFrame || !slot.sizeDirty) continue;
          slot.halfW = slot.root.offsetWidth * 0.5;
          slot.halfH = slot.root.offsetHeight * 0.5;
          slot.sizeDirty = false;
        }
      }

      // Pass 3 (write-only): apply clamped screen transforms without reading layout.
      for (let i = 0; i < count; i++) {
        const slot = slots[i];
        if (!slot?.visibleThisFrame) continue;
        const padX = Math.max(12, slot.halfW + 12);
        const padY = Math.max(12, slot.halfH + 12);
        const drawX =
          width > padX * 2 ? Math.max(padX, Math.min(width - padX, slot.projX)) : width * 0.5;
        const drawY =
          height > padY * 2 ? Math.max(padY, Math.min(height - padY, slot.projY)) : height * 0.5;
        if (slot.projOff && !(Math.abs(slot.projDeg - slot.lastDeg) < 0.5)) {
          slot.lastDeg = slot.projDeg;
          slot.arrow.style.transform = `rotate(${slot.projDeg.toFixed(1)}deg)`;
        }
        if (!(Math.abs(drawX - slot.lastX) < 0.25) || !(Math.abs(drawY - slot.lastY) < 0.25)) {
          slot.lastX = drawX;
          slot.lastY = drawY;
          slot.root.dataset.x = drawX.toFixed(1);
          slot.root.dataset.y = drawY.toFixed(1);
          slot.root.style.transform = `translate3d(${drawX.toFixed(1)}px, ${drawY.toFixed(1)}px, 0) translate(-50%, -50%)`;
        }
      }
    };

    const scheduleFrame = () => {
      if (!win || typeof win.requestAnimationFrame !== 'function') return;
      try {
        rafId = win.requestAnimationFrame(frame);
      } catch {
        rafId = 0;
      }
    };

    const frame = () => {
      rafId = 0;
      if (destroyed || waypoints.length === 0) return;
      projectAll();
      if (!destroyed && win && waypoints.length > 0 && api.readViewSnapshot) {
        scheduleFrame();
      }
    };

    const syncLoop = () => {
      if (destroyed || waypoints.length === 0 || !api.readViewSnapshot) {
        stopLoop();
        return;
      }
      if (rafId === 0 && win) {
        scheduleFrame();
      }
    };

    return {
      render(changed) {
        if (destroyed) return;
        if (
          changed.size > 0 &&
          !changed.has('atlas') &&
          !changed.has('ring') &&
          !changed.has('address')
        ) {
          return;
        }
        if (!isExploreEnabled(api.explore, state.address?.flags)) {
          waypoints = [];
          stopLoop();
          if (mountedDom) hideAll();
          return;
        }
        const next = Array.isArray(state.atlas?.waypoints) ? state.atlas.waypoints : [];
        if (next.length === 0 && !mountedDom) return;
        ensureDom();
        waypoints = next;
        projectAll();
        syncLoop();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        stopLoop();
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;
