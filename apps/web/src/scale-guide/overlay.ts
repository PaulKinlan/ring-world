// Lightweight SVG + architectural pill overlay for ?flags=scale-guide (#167).
// Pre-allocates all SVG nodes once on mount and updates attributes only when pose or size changes.
import type { RingSpec } from '@arcward/core';
import {
  angularRadiusToPx,
  archPointVector,
  buildScaleGuideTicks,
  DEFAULT_FOV_Y_RAD,
  formatAngleDeg,
  formatScaleCount,
  MOON_ANGULAR_DIAMETER_RAD,
  type ProjectedPoint,
  projectLocalDir,
  ringScaleSummary,
  type ScaleGuideTick,
} from './math.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface ScaleGuidePose {
  readonly yawRad: number;
  readonly pitchRad: number;
  readonly uM: number;
  readonly fovYRad?: number;
}

export interface ScaleGuideOverlayHandle {
  readonly svg: SVGSVGElement;
  readonly toggleButton: HTMLButtonElement;
  readonly summaryBar: HTMLElement;
  isVisible(): boolean;
  setVisible(on: boolean): void;
  toggle(): boolean;
  update(pose: ScaleGuidePose, widthPx: number, heightPx: number): void;
  destroy(): void;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string> = {},
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

interface TickNodes {
  readonly tick: ScaleGuideTick;
  readonly group: SVGGElement;
  readonly bar: SVGLineElement;
  readonly capL: SVGLineElement;
  readonly capR: SVGLineElement;
  readonly stem: SVGLineElement;
  readonly pill: SVGRectElement;
  readonly text: SVGTextElement;
}

const STYLE_ID = 'aw-scale-guide-css';
export const SCALE_GUIDE_CSS = `
.aw-scale-guide-svg {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 6;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
}
.aw-scale-guide-svg[hidden] { display: none; }
.aw-scale-guide-bar {
  position: fixed;
  top: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 11;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(460px, calc(100dvw - 24px));
  padding: 4px 8px 4px 12px;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.22);
  background: rgb(10 13 20 / 0.84);
  backdrop-filter: blur(12px);
  color: #f3f6fb;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 12px;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.42);
}
body:has(.aw-oneill-pill:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-first-light:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-live-presence:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-mcpc-trigger:not([hidden])) .aw-scale-guide-bar {
  top: 108px;
}
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-oneill-pill:not([hidden])):has(.aw-live-presence:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-oneill-pill:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-first-light:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-scale-guide-bar {
  top: 152px;
}
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-oneill-pill:not([hidden])):has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-scale-guide-bar,
body:has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-scale-guide-bar {
  top: 196px;
}
html.aw-clean .aw-scale-guide-svg,
body.aw-clean .aw-scale-guide-svg,
.aw-clean .aw-scale-guide-svg,
body:has(.aw-ui.aw-clean) .aw-scale-guide-svg,
html.aw-clean .aw-scale-guide-bar,
body.aw-clean .aw-scale-guide-bar,
.aw-clean .aw-scale-guide-bar,
body:has(.aw-ui.aw-clean) .aw-scale-guide-bar {
  display: none;
}
.aw-scale-guide-bar[hidden] { display: none; }
.aw-scale-guide-summary {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-scale-guide-btn {
  box-sizing: border-box;
  pointer-events: auto;
  cursor: pointer;
  min-width: 24px;
  min-height: 24px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.30);
  background: rgb(255 255 255 / 0.10);
  color: #f3f6fb;
  font: 500 11.5px/1.2 inherit;
  white-space: nowrap;
}
.aw-scale-guide-btn[aria-pressed="true"] {
  border-color: rgb(255 200 114 / 0.72);
  background: rgb(255 200 114 / 0.22);
  color: #fff6e5;
}
.aw-scale-guide-btn:focus-visible {
  outline: 2px solid #ffc872;
  outline-offset: 2px;
}
@media (max-width: 680px) {
  .aw-scale-guide-summary { display: none; }
}
@media (max-width: 600px) {
  .aw-scale-guide-bar {
    max-width: calc(100dvw - 16px);
    padding: 4px 8px;
  }
  .aw-scale-guide-btn {
    min-width: 36px;
    min-height: 36px;
    padding: 4px 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-scale-guide-bar,
  .aw-scale-guide-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-scale-guide-bar {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    backdrop-filter: none;
  }
  .aw-scale-guide-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-scale-guide-btn[aria-pressed="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-scale-guide-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

export function createScaleGuideOverlay(
  doc: Document,
  spec: RingSpec,
  onToggle?: (visible: boolean) => void,
): ScaleGuideOverlayHandle {
  let styleEl = doc.getElementById?.(STYLE_ID) ?? null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = SCALE_GUIDE_CSS;
    styleEl.dataset.refCount = '0';
    doc.head?.append?.(styleEl);
  }
  const prevRefs = Number.parseInt(styleEl.dataset.refCount ?? '0', 10);
  styleEl.dataset.refCount = String((Number.isFinite(prevRefs) && prevRefs > 0 ? prevRefs : 0) + 1);
  let destroyed = false;

  const summary = ringScaleSummary(spec);
  const ticks = buildScaleGuideTicks(spec);
  let visible = true;
  let lastKey = '';

  const svg = svgEl(doc, 'svg', {
    class: 'aw-scale-guide-svg',
    'aria-hidden': 'true',
    'data-scale-guide': 'overlay',
  });

  // Pre-allocated tick nodes.
  const tickNodes: TickNodes[] = ticks.map((tick) => {
    const group = svgEl(doc, 'g', { 'data-tick': tick.id, visibility: 'hidden' });
    const bar = svgEl(doc, 'line', {
      stroke: '#ffc872',
      'stroke-width': '1.25',
      'stroke-opacity': '0.92',
    });
    const capL = svgEl(doc, 'line', {
      stroke: '#ffc872',
      'stroke-width': '1.25',
      'stroke-opacity': '0.92',
    });
    const capR = svgEl(doc, 'line', {
      stroke: '#ffc872',
      'stroke-width': '1.25',
      'stroke-opacity': '0.92',
    });
    const stem = svgEl(doc, 'line', {
      stroke: '#ffc872',
      'stroke-width': '1',
      'stroke-dasharray': '3 3',
      'stroke-opacity': '0.72',
    });
    const pill = svgEl(doc, 'rect', {
      rx: '4',
      ry: '4',
      fill: 'rgba(10, 13, 20, 0.80)',
      stroke: 'rgba(255, 200, 114, 0.45)',
      'stroke-width': '1',
      height: '20',
    });
    const text = svgEl(doc, 'text', {
      fill: '#f3f6fb',
      'font-size': '11',
      'font-weight': '500',
      'dominant-baseline': 'central',
    });
    text.textContent = tick.label;
    group.append(bar, capL, capR, stem, pill, text);
    svg.append(group);
    return { tick, group, bar, capL, capR, stem, pill, text };
  });

  // True-angular reference reticle box (0.5 deg Full Moon + Earth diameter at zenith arch distance).
  const refGroup = svgEl(doc, 'g', { 'data-scale-ref': 'moon-earth' });
  const refBg = svgEl(doc, 'rect', {
    rx: '8',
    ry: '8',
    fill: 'rgba(10, 13, 20, 0.78)',
    stroke: 'rgba(255, 255, 255, 0.22)',
    'stroke-width': '1',
  });
  const moonCircle = svgEl(doc, 'circle', {
    fill: 'rgba(255, 240, 210, 0.14)',
    stroke: '#f3f6fb',
    'stroke-width': '1.25',
    'stroke-dasharray': '3 2',
  });
  const moonText = svgEl(doc, 'text', {
    fill: '#f3f6fb',
    'font-size': '11',
    'dominant-baseline': 'central',
  });
  moonText.textContent = '0.5° Moon (true scale)';

  const earthCircle = svgEl(doc, 'circle', {
    fill: 'rgba(116, 185, 255, 0.22)',
    stroke: '#8ec8ff',
    'stroke-width': '1.25',
  });
  const earthText = svgEl(doc, 'text', {
    fill: '#dbeafe',
    'font-size': '11',
    'dominant-baseline': 'central',
  });
  const earthLabel =
    summary.zenithEarthAngularRad >= 0.0002
      ? `Earth at zenith (${formatAngleDeg(summary.zenithEarthAngularRad)})`
      : `Earth at zenith (${formatAngleDeg(summary.zenithEarthAngularRad)} · ${formatScaleCount(summary.circumferenceEarths)}×)`;
  earthText.textContent = earthLabel;

  refGroup.append(refBg, moonCircle, moonText, earthCircle, earthText);
  svg.append(refGroup);

  // Top-centre summary pill + accessible toggle button.
  const summaryBar = doc.createElement('div');
  summaryBar.className = 'aw-scale-guide-bar';
  summaryBar.dataset.scaleGuide = 'bar';
  const summarySpan = doc.createElement('span');
  summarySpan.className = 'aw-scale-guide-summary';
  summarySpan.textContent = summary.headline;

  const toggleButton = doc.createElement('button');
  toggleButton.type = 'button';
  toggleButton.className = 'aw-scale-guide-btn';
  toggleButton.dataset.action = 'toggle-scale-guide';
  toggleButton.setAttribute('aria-pressed', 'true');
  toggleButton.setAttribute('aria-label', 'Toggle scale comparator overlay (V)');
  toggleButton.textContent = 'Scale (V)';

  summaryBar.append(summarySpan, toggleButton);

  const syncVisibility = () => {
    let cleanMode =
      doc.documentElement?.classList?.contains('aw-clean') === true ||
      doc.body?.classList?.contains('aw-clean') === true;
    if (!cleanMode && typeof doc.querySelector === 'function') {
      try {
        cleanMode =
          doc.querySelector('.aw-ui.aw-clean') !== null || doc.querySelector('.aw-clean') !== null;
      } catch {
        cleanMode = false;
      }
    }
    const showOverlay = visible && !cleanMode;
    svg.style.display = showOverlay ? '' : 'none';
    summaryBar.hidden = cleanMode;
    toggleButton.setAttribute('aria-pressed', String(visible));
    summarySpan.hidden = !visible;
  };

  const setVisible = (on: boolean) => {
    const next = Boolean(on);
    if (visible === next) {
      syncVisibility();
      return;
    }
    visible = next;
    syncVisibility();
    try {
      onToggle?.(visible);
    } catch {
      // Isolate toggle observer throws so overlay state remains consistent.
    }
  };

  const onBtnClick = () => {
    setVisible(!visible);
  };
  toggleButton.addEventListener('click', onBtnClick);

  doc.body?.append?.(svg, summaryBar);
  syncVisibility();

  // Reusable projection scratch structs (zero per-frame heap allocations).
  const pCenter: ProjectedPoint = { x: 0, y: 0, visible: false };
  const pLeft: ProjectedPoint = { x: 0, y: 0, visible: false };
  const pRight: ProjectedPoint = { x: 0, y: 0, visible: false };
  const validSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const halfW =
    validSpec && Number.isFinite(validSpec.widthM) && validSpec.widthM > 0
      ? 0.5 * validSpec.widthM
      : 0;
  const specRadiusM =
    validSpec && Number.isFinite(validSpec.radiusM) && validSpec.radiusM > 0
      ? validSpec.radiusM
      : 0;

  const update = (pose: ScaleGuidePose, widthPx: number, heightPx: number) => {
    if (destroyed) return;
    syncVisibility();
    if (
      svg.style.display === 'none' ||
      !pose ||
      typeof pose !== 'object' ||
      Array.isArray(pose) ||
      !Number.isFinite(widthPx) ||
      !Number.isFinite(heightPx) ||
      !(widthPx > 0) ||
      !(heightPx > 0)
    ) {
      return;
    }
    const yawRad = Number.isFinite(pose.yawRad) ? pose.yawRad : 0;
    const pitchRad = Number.isFinite(pose.pitchRad) ? pose.pitchRad : 0;
    const uM = Number.isFinite(pose.uM) ? pose.uM : 0;
    const rawFov = pose.fovYRad ?? DEFAULT_FOV_Y_RAD;
    const fov =
      Number.isFinite(rawFov) && rawFov > 0 && rawFov < Math.PI ? rawFov : DEFAULT_FOV_Y_RAD;
    const key =
      `${Math.round(yawRad * 2000)}:${Math.round(pitchRad * 2000)}:` +
      `${Math.round(uM)}:${Math.round(fov * 1000)}:${widthPx}x${heightPx}`;
    if (key === lastKey) return;
    lastKey = key;

    svg.setAttribute('viewBox', `0 0 ${widthPx} ${heightPx}`);

    // Place true-angular Moon (0.5 deg) & Earth-at-zenith card in clear bottom-right band
    // above Privacy, keeping the central arch & calipers completely unobstructed.
    const moonR = Math.max(
      2.5,
      Math.min(36, angularRadiusToPx(0.5 * MOON_ANGULAR_DIAMETER_RAD, fov, heightPx)),
    );
    const earthRawR = angularRadiusToPx(0.5 * summary.zenithEarthAngularRad, fov, heightPx);
    const earthR = Math.max(2, Math.min(36, earthRawR));
    const maxR = Math.max(moonR, earthR, 10);
    const longestTextLen = Math.max(
      (moonText.textContent ?? '').length,
      (earthText.textContent ?? '').length,
    );
    const cardW = Math.max(
      0,
      Math.min(widthPx - 24, Math.max(240, Math.ceil(longestTextLen * 6.4) + maxR * 2 + 38)),
    );
    const row1Y = 14 + maxR;
    const row2Y = row1Y + maxR * 2 + 10;
    const cardH = row2Y + maxR + 12;
    const cardX = Math.max(12, Math.round(widthPx - cardW - 14));
    const cardY = Math.max(88, Math.round(heightPx - cardH - 54));

    refBg.setAttribute('x', String(cardX));
    refBg.setAttribute('y', String(cardY));
    refBg.setAttribute('width', String(cardW));
    refBg.setAttribute('height', String(cardH));

    const cx = cardX + 14 + maxR;
    moonCircle.setAttribute('cx', String(cx));
    moonCircle.setAttribute('cy', String(cardY + row1Y));
    moonCircle.setAttribute('r', moonR.toFixed(2));
    moonText.setAttribute('x', String(cx + maxR + 10));
    moonText.setAttribute('y', String(cardY + row1Y));

    earthCircle.setAttribute('cx', String(cx));
    earthCircle.setAttribute('cy', String(cardY + row2Y));
    earthCircle.setAttribute('r', earthR.toFixed(2));
    earthText.setAttribute('x', String(cx + maxR + 10));
    earthText.setAttribute('y', String(cardY + row2Y));

    // Update projected along-arch calipers & pills, de-overlapping pill Y positions simply.
    let lastPillY = -999;
    for (let i = 0; i < tickNodes.length; i++) {
      const node = tickNodes[i];
      if (!node) continue;
      const { tick } = node;
      const [cx3, cy3, cz3] = archPointVector(specRadiusM, tick.phiRad, tick.side, -uM);
      projectLocalDir(cx3, cy3, cz3, yawRad, pitchRad, fov, widthPx, heightPx, pCenter);
      if (!pCenter.visible) {
        node.group.setAttribute('visibility', 'hidden');
        continue;
      }

      const [lx3, ly3, lz3] = archPointVector(specRadiusM, tick.phiRad, tick.side, -halfW - uM);
      const [rx3, ry3, rz3] = archPointVector(specRadiusM, tick.phiRad, tick.side, halfW - uM);
      projectLocalDir(lx3, ly3, lz3, yawRad, pitchRad, fov, widthPx, heightPx, pLeft);
      projectLocalDir(rx3, ry3, rz3, yawRad, pitchRad, fov, widthPx, heightPx, pRight);

      let x1 = pLeft.visible ? pLeft.x : pCenter.x - 10;
      let y1 = pLeft.visible ? pLeft.y : pCenter.y;
      let x2 = pRight.visible ? pRight.x : pCenter.x + 10;
      let y2 = pRight.visible ? pRight.y : pCenter.y;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 12) {
        x1 = pCenter.x - 6;
        x2 = pCenter.x + 6;
        y1 = pCenter.y;
        y2 = pCenter.y;
      }
      const nx = len > 1e-3 ? -dy / len : 0;
      const ny = len > 1e-3 ? dx / len : 1;

      node.bar.setAttribute('x1', x1.toFixed(1));
      node.bar.setAttribute('y1', y1.toFixed(1));
      node.bar.setAttribute('x2', x2.toFixed(1));
      node.bar.setAttribute('y2', y2.toFixed(1));

      node.capL.setAttribute('x1', (x1 - nx * 4).toFixed(1));
      node.capL.setAttribute('y1', (y1 - ny * 4).toFixed(1));
      node.capL.setAttribute('x2', (x1 + nx * 4).toFixed(1));
      node.capL.setAttribute('y2', (y1 + ny * 4).toFixed(1));

      node.capR.setAttribute('x1', (x2 - nx * 4).toFixed(1));
      node.capR.setAttribute('y1', (y2 - ny * 4).toFixed(1));
      node.capR.setAttribute('x2', (x2 + nx * 4).toFixed(1));
      node.capR.setAttribute('y2', (y2 + ny * 4).toFixed(1));

      const maxPillW = Math.max(80, widthPx - 24);
      const pillW = Math.min(maxPillW, Math.max(124, tick.label.length * 6.4 + 14));
      const anchorX = Math.max(x1, x2);
      let pillX = anchorX + 16;
      if (pillX + pillW > widthPx - 12) pillX = Math.min(x1, x2) - 16 - pillW;
      pillX = Math.max(12, Math.min(Math.max(12, widthPx - 12 - pillW), pillX));
      let pillY = Math.max(88, Math.min(heightPx - 32, pCenter.y - 10));
      if (Math.abs(pillY - lastPillY) < 22) {
        pillY = Math.max(88, Math.min(heightPx - 32, lastPillY + 22));
      }
      // If pill box overlaps the Moon/Earth reference card, flip to left side of the arch caliper.
      if (
        pillX < cardX + cardW + 8 &&
        pillX + pillW > cardX - 8 &&
        pillY < cardY + cardH + 6 &&
        pillY + 20 > cardY - 6
      ) {
        pillX = Math.max(12, Math.min(x1, x2) - 16 - pillW);
      }
      lastPillY = pillY;

      node.stem.setAttribute('x1', pCenter.x.toFixed(1));
      node.stem.setAttribute('y1', pCenter.y.toFixed(1));
      node.stem.setAttribute('x2', (pillX > pCenter.x ? pillX : pillX + pillW).toFixed(1));
      node.stem.setAttribute('y2', (pillY + 10).toFixed(1));

      node.pill.setAttribute('x', pillX.toFixed(1));
      node.pill.setAttribute('y', pillY.toFixed(1));
      node.pill.setAttribute('width', pillW.toFixed(1));

      node.text.setAttribute('x', (pillX + 7).toFixed(1));
      node.text.setAttribute('y', (pillY + 10).toFixed(1));
      node.group.setAttribute('visibility', 'visible');
    }
  };

  return {
    svg,
    toggleButton,
    summaryBar,
    isVisible: () => visible,
    setVisible,
    toggle: () => {
      setVisible(!visible);
      return visible;
    },
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        toggleButton.removeEventListener('click', onBtnClick);
      } catch {
        // Ignore teardown listener removal failures.
      }
      try {
        svg.remove();
      } catch {
        // Ignore teardown DOM removal failures.
      }
      try {
        summaryBar.remove();
      } catch {
        // Ignore teardown DOM removal failures.
      }
      if (styleEl) {
        try {
          const cur = Number.parseInt(styleEl.dataset.refCount ?? '1', 10);
          const next = Math.max(0, (Number.isFinite(cur) ? cur : 1) - 1);
          if (next === 0) {
            styleEl.remove();
          } else {
            styleEl.dataset.refCount = String(next);
          }
        } catch {
          // Ignore teardown style ref-count cleanup failures.
        }
      }
    },
  };
}
