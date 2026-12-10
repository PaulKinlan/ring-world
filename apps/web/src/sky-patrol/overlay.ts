// Pre-allocated SVG sky silhouettes, banked sun-glint arcs, and `#5106`-compliant telemetry HUD
// for `?flags=sky-patrol` (`0` `innerHTML`, `0` `!important`, clean `destroy()`).
import type { RingSpec } from '@arcward/core';
import {
  createProjectedSkyFlyer,
  formatRingBearing,
  formatSkyAltitude,
  formatSkyDistance,
  type ProjectedSkyFlyer,
  projectSkyPatrolFlyer,
} from './projection.ts';
import {
  SKY_PATROL_MAX_FLYERS,
  type SkyPatrolObserverPose,
  type SkyPatrolSnapshot,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-sky-patrol-css';

const SKY_PATROL_CSS = `
.aw-sky-patrol-svg {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 5;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
}
.aw-sky-patrol-svg[hidden] { display: none; }
.aw-sky-patrol-hud {
  position: fixed;
  top: 90px;
  left: 16px;
  z-index: var(--aw-z-hud-pill, 15);
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-width: min(352px, calc(100dvw - 32px));
  padding: 8px 11px;
  border-radius: 12px;
  border: 1px solid rgb(255 255 255 / 0.20);
  background: rgb(10 14 22 / 0.84);
  backdrop-filter: blur(12px);
  color: #f3f6fb;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 12px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.42);
}
.aw-sky-patrol-hud[hidden],
html.aw-clean .aw-sky-patrol-hud,
html.aw-clean .aw-sky-patrol-svg,
body.aw-clean .aw-sky-patrol-hud,
body.aw-clean .aw-sky-patrol-svg,
.aw-clean .aw-sky-patrol-hud,
.aw-clean .aw-sky-patrol-svg,
.aw-ui.aw-clean .aw-sky-patrol-hud,
.aw-ui.aw-clean .aw-sky-patrol-svg,
body:has(.aw-ui.aw-clean) .aw-sky-patrol-hud,
body:has(.aw-ui.aw-clean) .aw-sky-patrol-svg {
  display: none;
}
.aw-sky-patrol-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-sky-patrol-title {
  font-weight: 600;
  color: #ffe2ad;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-sky-patrol-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.aw-sky-patrol-btn {
  pointer-events: auto;
  cursor: pointer;
  min-width: 24px;
  min-height: 24px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.30);
  background: rgb(255 255 255 / 0.10);
  color: #f3f6fb;
  font: 500 11px/1.2 inherit;
  white-space: nowrap;
}
.aw-sky-patrol-btn[aria-pressed="true"] {
  border-color: rgb(255 200 114 / 0.72);
  background: rgb(255 200 114 / 0.22);
  color: #fff6e5;
}
.aw-sky-patrol-btn:focus-visible {
  outline: 2px solid #ffc872;
  outline-offset: 2px;
}
.aw-sky-patrol-metrics,
.aw-sky-patrol-sighting {
  color: #d6dfec;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-sky-patrol-sighting[hidden],
.aw-sky-patrol-metrics[hidden] {
  display: none;
}
.aw-sky-patrol-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (max-width: 680px) {
  .aw-sky-patrol-hud {
    top: 86px;
    left: 10px;
    max-width: calc(100dvw - 20px);
    padding: 6px 9px;
  }
  .aw-sky-patrol-btn {
    min-width: 36px;
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-sky-patrol-hud,
  .aw-sky-patrol-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sky-patrol-hud {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: ButtonBorder;
    box-shadow: none;
  }
  .aw-sky-patrol-title,
  .aw-sky-patrol-metrics,
  .aw-sky-patrol-sighting {
    color: CanvasText;
  }
  .aw-sky-patrol-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-sky-patrol-btn[aria-pressed="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-sky-patrol-btn:focus-visible {
    outline-color: Highlight;
  }
}
`;

export interface SkyPatrolOverlayHandle {
  readonly svg: SVGSVGElement;
  readonly hud: HTMLElement;
  readonly toggleButton: HTMLButtonElement;
  readonly cycleButton: HTMLButtonElement;
  readonly liveRegion: HTMLElement;
  isVisible(): boolean;
  setVisible(on: boolean): void;
  toggle(): boolean;
  update(
    snapshot: SkyPatrolSnapshot,
    observer: SkyPatrolObserverPose,
    spec: RingSpec,
    widthPx: number,
    heightPx: number,
  ): void;
  announce(text: string): void;
  destroy(): void;
}

interface FlyerSlotNodes {
  readonly group: SVGGElement;
  readonly trail: SVGLineElement;
  readonly wing: SVGPathElement;
  readonly glint: SVGCircleElement;
  readonly focusRing: SVGCircleElement;
  readonly tagRect: SVGRectElement;
  readonly tagText: SVGTextElement;
  lastTrailKey: string;
  lastWingKey: string;
  lastTagText: string;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string> = {},
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function buildWingPathD(
  cx: number,
  cy: number,
  halfSpan: number,
  rollRad: number,
  isPatrol: boolean,
): string {
  const cr = Math.cos(rollRad);
  const sr = Math.sin(rollRad);
  const wx = cr * halfSpan;
  const wy = sr * halfSpan;
  const sweep = isPatrol ? halfSpan * 0.45 : halfSpan * 0.28;
  // Local backward/downward vector perpendicular to wing span (`-sr, cr`).
  const bx = -sr * sweep;
  const by = cr * sweep;
  const noseX = cx - bx * 0.55;
  const noseY = cy - by * 0.55;
  const leftX = cx - wx + bx;
  const leftY = cy - wy + by;
  const rightX = cx + wx + bx;
  const rightY = cy + wy + by;
  const tailX = cx + bx * 0.35;
  const tailY = cy + by * 0.35;
  return (
    `M${leftX.toFixed(1)},${leftY.toFixed(1)}` +
    `L${noseX.toFixed(1)},${noseY.toFixed(1)}` +
    `L${rightX.toFixed(1)},${rightY.toFixed(1)}` +
    `L${tailX.toFixed(1)},${tailY.toFixed(1)}Z`
  );
}

/**
 * Mounts the pre-allocated SVG aerial silhouette layer and `#5106`-compliant telemetry HUD
 * for `?flags=sky-patrol`.
 */
export function createSkyPatrolOverlay(
  doc: Document,
  callbacks: {
    readonly onToggle?: (visible: boolean) => void;
    readonly onCycle?: () => void;
  } = {},
): SkyPatrolOverlayHandle {
  let styleEl = doc.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = SKY_PATROL_CSS;
    styleEl.dataset.refCount = '0';
    doc.head.append(styleEl);
  }
  const prevRefs = Number.parseInt(styleEl.dataset.refCount ?? '0', 10);
  styleEl.dataset.refCount = String((Number.isFinite(prevRefs) && prevRefs > 0 ? prevRefs : 0) + 1);

  let destroyed = false;
  let visible = true;
  let lastSummaryText = '';
  let lastSightingText = '';
  let lastAnnouncedId = '';

  const svg = svgEl(doc, 'svg', {
    class: 'aw-sky-patrol-svg',
    'aria-hidden': 'true',
    'data-sky-patrol': 'overlay',
  });

  const slots: FlyerSlotNodes[] = [];
  for (let i = 0; i < SKY_PATROL_MAX_FLYERS; i++) {
    const group = svgEl(doc, 'g', {
      'data-flyer-slot': String(i),
      visibility: 'hidden',
    });
    const trail = svgEl(doc, 'line', {
      'stroke-linecap': 'round',
      'stroke-width': '1.4',
    });
    const wing = svgEl(doc, 'path', {
      stroke: 'rgba(10, 14, 22, 0.72)',
      'stroke-width': '0.9',
    });
    const glint = svgEl(doc, 'circle', {
      fill: '#fff3c4',
      visibility: 'hidden',
    });
    const focusRing = svgEl(doc, 'circle', {
      r: '13',
      fill: 'none',
      stroke: '#ffc872',
      'stroke-width': '1.25',
      'stroke-dasharray': '4 3',
      visibility: 'hidden',
    });
    const tagRect = svgEl(doc, 'rect', {
      rx: '5',
      ry: '5',
      height: '19',
      fill: 'rgba(10, 14, 22, 0.84)',
      stroke: 'rgba(255, 200, 114, 0.58)',
      'stroke-width': '1',
      visibility: 'hidden',
    });
    const tagText = svgEl(doc, 'text', {
      fill: '#fff5df',
      'font-size': '10.5',
      'font-weight': '600',
      'dominant-baseline': 'central',
      visibility: 'hidden',
    });
    group.append(trail, wing, glint, focusRing, tagRect, tagText);
    svg.append(group);
    slots.push({
      group,
      trail,
      wing,
      glint,
      focusRing,
      tagRect,
      tagText,
      lastTrailKey: '',
      lastWingKey: '',
      lastTagText: '',
    });
  }

  const hud = doc.createElement('section');
  hud.className = 'aw-sky-patrol-hud';
  hud.setAttribute('role', 'region');
  hud.setAttribute('aria-label', 'Sky patrol and soaring fauna telemetry');
  hud.dataset.skyPatrol = 'hud';

  const topRow = doc.createElement('div');
  topRow.className = 'aw-sky-patrol-row';

  const titleEl = doc.createElement('span');
  titleEl.className = 'aw-sky-patrol-title';
  titleEl.textContent = 'Sky Patrol & Soaring';

  const actions = doc.createElement('div');
  actions.className = 'aw-sky-patrol-actions';

  const cycleButton = doc.createElement('button');
  cycleButton.type = 'button';
  cycleButton.className = 'aw-sky-patrol-btn';
  cycleButton.dataset.action = 'cycle-sky-patrol';
  cycleButton.setAttribute('aria-label', 'Cycle tracked sky sighting');
  cycleButton.textContent = 'Next';

  const toggleButton = doc.createElement('button');
  toggleButton.type = 'button';
  toggleButton.className = 'aw-sky-patrol-btn';
  toggleButton.dataset.action = 'toggle-sky-patrol';
  toggleButton.setAttribute('aria-pressed', 'true');
  toggleButton.setAttribute('aria-label', 'Toggle sky patrol overlay (Shift+Y)');
  toggleButton.textContent = 'Sky (⇧Y)';

  actions.append(cycleButton, toggleButton);
  topRow.append(titleEl, actions);

  const metricsEl = doc.createElement('div');
  metricsEl.className = 'aw-sky-patrol-metrics';
  metricsEl.dataset.skyPatrol = 'metrics';
  metricsEl.textContent = 'Scanning upper sky…';

  const sightingEl = doc.createElement('div');
  sightingEl.className = 'aw-sky-patrol-sighting';
  sightingEl.dataset.skyPatrol = 'sighting';
  sightingEl.textContent = 'No target locked';

  const liveRegion = doc.createElement('div');
  liveRegion.className = 'aw-sky-patrol-sr';
  liveRegion.setAttribute('aria-live', 'polite');

  hud.append(topRow, metricsEl, sightingEl, liveRegion);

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
    hud.hidden = cleanMode;
    cycleButton.hidden = !visible;
    metricsEl.hidden = !visible;
    sightingEl.hidden = !visible;
    toggleButton.setAttribute('aria-pressed', String(visible));
  };

  const setVisible = (on: boolean) => {
    const next = Boolean(on);
    if (visible === next) {
      syncVisibility();
      return;
    }
    visible = next;
    syncVisibility();
    liveRegion.textContent = visible ? 'Sky patrol overlay shown.' : 'Sky patrol overlay hidden.';
    try {
      callbacks.onToggle?.(visible);
    } catch {
      // Isolate observer callbacks.
    }
  };

  const onToggleClick = () => {
    setVisible(!visible);
  };
  const onCycleClick = () => {
    try {
      callbacks.onCycle?.();
    } catch {
      // Isolate cycle callback throws.
    }
  };
  const onHudKeyDown = (e: KeyboardEvent) => {
    if (!e) return;
    const isEscape = e.code === 'Escape' || e.key === 'Escape';
    const isToggle = e.code === 'KeyY' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (isEscape || isToggle) return;
    e.stopPropagation();
  };

  toggleButton.addEventListener('click', onToggleClick);
  cycleButton.addEventListener('click', onCycleClick);
  hud.addEventListener('keydown', onHudKeyDown);

  doc.body.append(svg, hud);
  syncVisibility();

  const scratchProj: ProjectedSkyFlyer = createProjectedSkyFlyer();

  const update = (
    snapshot: SkyPatrolSnapshot,
    observer: SkyPatrolObserverPose,
    spec: RingSpec,
    widthPx: number,
    heightPx: number,
  ) => {
    if (destroyed) return;
    syncVisibility();

    const t = snapshot.telemetry;
    const summaryText =
      `Flocks ${t.flockCount} · Patrol ${t.patrolCount} · ` +
      `Lift +${t.maxThermalLiftMps.toFixed(1)} m/s · Glint ${t.glintCount}`;
    if (summaryText !== lastSummaryText) {
      lastSummaryText = summaryText;
      metricsEl.textContent = summaryText;
    }

    const lead = t.leadSighting;
    const sightingText = lead
      ? `${lead.label} · ${formatRingBearing(lead.bearingDeg)} · ` +
        `Alt ${formatSkyAltitude(lead.pos.h)} · ${formatSkyDistance(lead.distanceM)}`
      : 'Scanning thermal corridors…';
    if (sightingText !== lastSightingText) {
      lastSightingText = sightingText;
      sightingEl.textContent = sightingText;
    }

    if (lead && lead.id !== lastAnnouncedId) {
      lastAnnouncedId = lead.id;
      liveRegion.textContent = sightingText;
    }

    if (
      svg.style.display === 'none' ||
      !Number.isFinite(widthPx) ||
      !Number.isFinite(heightPx) ||
      !(widthPx > 0) ||
      !(heightPx > 0)
    ) {
      return;
    }

    const flyerCount = Math.min(slots.length, snapshot.flyers.length);
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot) continue;
      if (i >= flyerCount) {
        slot.group.setAttribute('visibility', 'hidden');
        continue;
      }
      const flyer = snapshot.flyers[i];
      if (!flyer) {
        slot.group.setAttribute('visibility', 'hidden');
        continue;
      }
      projectSkyPatrolFlyer(flyer, observer, spec, widthPx, heightPx, scratchProj);
      if (!scratchProj.visible) {
        slot.group.setAttribute('visibility', 'hidden');
        continue;
      }

      slot.group.setAttribute('visibility', 'visible');

      const wingColor =
        flyer.kind === 'patrol'
          ? flyer.glintStrength >= 0.35
            ? '#ffe6a6'
            : '#c6d8f2'
          : flyer.archetype === 'sky-leviathan'
            ? '#a9e7d6'
            : '#f3d8a3';
      const wingKey =
        `${scratchProj.x.toFixed(1)}:${scratchProj.y.toFixed(1)}:` +
        `${scratchProj.wingSpanPx.toFixed(1)}:${scratchProj.rollRad.toFixed(2)}:${flyer.kind}`;
      if (wingKey !== slot.lastWingKey) {
        slot.lastWingKey = wingKey;
        slot.wing.setAttribute(
          'd',
          buildWingPathD(
            scratchProj.x,
            scratchProj.y,
            scratchProj.wingSpanPx * 0.5,
            scratchProj.rollRad,
            flyer.kind === 'patrol',
          ),
        );
      }
      slot.wing.setAttribute('fill', wingColor);
      slot.wing.setAttribute('fill-opacity', scratchProj.opacity.toFixed(2));

      if (scratchProj.trailVisible) {
        const trailKey = `${scratchProj.x.toFixed(1)}:${scratchProj.y.toFixed(1)}:${scratchProj.trailX.toFixed(1)}:${scratchProj.trailY.toFixed(1)}`;
        if (trailKey !== slot.lastTrailKey) {
          slot.lastTrailKey = trailKey;
          slot.trail.setAttribute('x1', scratchProj.trailX.toFixed(1));
          slot.trail.setAttribute('y1', scratchProj.trailY.toFixed(1));
          slot.trail.setAttribute('x2', scratchProj.x.toFixed(1));
          slot.trail.setAttribute('y2', scratchProj.y.toFixed(1));
        }
        const trailColor = flyer.glintStrength >= 0.3 ? '#ffe08a' : '#8ec5ff';
        const trailAlpha = Math.max(0.18, Math.min(0.75, 0.25 + flyer.glintStrength * 0.55));
        slot.trail.setAttribute('stroke', trailColor);
        slot.trail.setAttribute('stroke-opacity', trailAlpha.toFixed(2));
        slot.trail.setAttribute('visibility', 'visible');
      } else {
        slot.trail.setAttribute('visibility', 'hidden');
      }

      if (scratchProj.glintRadiusPx > 0.5) {
        slot.glint.setAttribute('cx', scratchProj.x.toFixed(1));
        slot.glint.setAttribute('cy', scratchProj.y.toFixed(1));
        slot.glint.setAttribute('r', scratchProj.glintRadiusPx.toFixed(1));
        slot.glint.setAttribute(
          'fill-opacity',
          Math.min(0.95, 0.4 + flyer.glintStrength * 0.55).toFixed(2),
        );
        slot.glint.setAttribute('visibility', 'visible');
      } else {
        slot.glint.setAttribute('visibility', 'hidden');
      }

      if (flyer.isFocused) {
        slot.focusRing.setAttribute('cx', scratchProj.x.toFixed(1));
        slot.focusRing.setAttribute('cy', scratchProj.y.toFixed(1));
        slot.focusRing.setAttribute('visibility', 'visible');

        const tagStr = `${flyer.label} · ${formatSkyDistance(flyer.distanceM)}`;
        if (tagStr !== slot.lastTagText) {
          slot.lastTagText = tagStr;
          slot.tagText.textContent = tagStr;
        }
        const tagW = Math.max(84, tagStr.length * 6.2 + 12);
        const tagX = Math.max(10, Math.min(widthPx - tagW - 10, scratchProj.x + 16));
        const tagY = Math.max(10, Math.min(heightPx - 28, scratchProj.y - 10));
        slot.tagRect.setAttribute('x', tagX.toFixed(1));
        slot.tagRect.setAttribute('y', tagY.toFixed(1));
        slot.tagRect.setAttribute('width', tagW.toFixed(1));
        slot.tagRect.setAttribute('visibility', 'visible');
        slot.tagText.setAttribute('x', (tagX + 6).toFixed(1));
        slot.tagText.setAttribute('y', (tagY + 9.5).toFixed(1));
        slot.tagText.setAttribute('visibility', 'visible');
      } else {
        slot.focusRing.setAttribute('visibility', 'hidden');
        slot.tagRect.setAttribute('visibility', 'hidden');
        slot.tagText.setAttribute('visibility', 'hidden');
      }
    }
  };

  return {
    svg,
    hud,
    toggleButton,
    cycleButton,
    liveRegion,
    isVisible: () => visible,
    setVisible,
    toggle: () => {
      setVisible(!visible);
      return visible;
    },
    update,
    announce(text: string) {
      if (!destroyed) {
        liveRegion.textContent = text;
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      hud.removeEventListener('keydown', onHudKeyDown);
      toggleButton.removeEventListener('click', onToggleClick);
      cycleButton.removeEventListener('click', onCycleClick);
      svg.remove();
      hud.remove();
      if (styleEl) {
        const cur = Number.parseInt(styleEl.dataset.refCount ?? '1', 10);
        const next = Math.max(0, (Number.isFinite(cur) ? cur : 1) - 1);
        if (next === 0) {
          styleEl.remove();
        } else {
          styleEl.dataset.refCount = String(next);
        }
      }
    },
  };
}
