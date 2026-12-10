// Dormant Tier 4 Sub-Orbital Chord Drive HUD preview pill (`?flags=chord-drive`, #331).
// Stays completely hidden (`el.hidden = true`, zero DOM nodes, zero `<style>` injection,
// zero per-frame work) until activated via `CHORD_DRIVE_EVENT`. Zero `@arcward/sim` imports.
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import {
  buildChordArcSvgPath,
  CHORD_DRIVE_ACTION_EVENT,
  CHORD_DRIVE_EVENT,
  CHORD_DRIVE_READY_EVENT,
  CHORD_PHASE_LABELS,
  type ChordDriveAction,
  type ChordDriveActionDetail,
  type ChordDriveHudDetail,
  formatChordAltitude,
  formatChordBearing,
  formatChordDistance,
  formatChordEta,
  formatChordReadinessLine,
  isWeightlessChord,
  normalizeChordDriveDetail,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const CHORD_ARC_CSS = `
.aw-panel.aw-p-chord-arc {
  min-width: 15.5em;
  max-width: min(20em, calc(100vw - 24px));
  max-width: min(20em, calc(100dvw - 24px));
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.56em 0.78em;
  border-radius: var(--aw-radius, 0.8em);
  background: var(--aw-bg, rgb(10 15 26 / var(--aw-bg-alpha, 0.86)));
  background-color: var(--aw-bg, rgb(10 15 26 / var(--aw-bg-alpha, 0.86)));
  color: var(--aw-text, #f4f7fc);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.26));
}
.aw-panel.aw-p-chord-arc[hidden],
html.aw-clean .aw-panel.aw-p-chord-arc,
body.aw-clean .aw-panel.aw-p-chord-arc,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-chord-arc,
.aw-ui.aw-clean .aw-panel.aw-p-chord-arc,
.aw-clean .aw-panel.aw-p-chord-arc {
  display: none;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-chord-arc,
:where(body:has(.aw-toast.aw-show)) .aw-panel.aw-p-chord-arc {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-chord-arc,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-chord-arc {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-chord-arc {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-panel.aw-p-chord-arc {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-chord-arc,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-chord-arc {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-chord-arc {
  max-height: calc(100dvh - 328px);
}
.aw-p-chord-arc .aw-ca-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-p-chord-arc .aw-ca-phase {
  font-size: 0.9em;
  font-weight: 700;
  letter-spacing: 0.015em;
  color: var(--aw-text, #f4f7fc);
  white-space: nowrap;
}
.aw-p-chord-arc .aw-ca-phase[data-phase="armed"],
.aw-p-chord-arc .aw-ca-phase[data-phase="climb"],
.aw-p-chord-arc .aw-ca-phase[data-phase="coast"] {
  color: #93e5ff;
}
.aw-p-chord-arc .aw-ca-phase[data-phase="reentry"] {
  color: #ffd07b;
}
.aw-p-chord-arc .aw-ca-gbadge {
  padding: 0.14em 0.48em;
  border-radius: 999px;
  font-size: 0.74em;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  background: rgb(255 255 255 / 0.12);
  color: #dbe7f5;
  border: 1px solid rgb(255 255 255 / 0.22);
  white-space: nowrap;
}
.aw-p-chord-arc .aw-ca-gbadge[data-weightless="true"] {
  background: #0d3b4c;
  color: #b8f3ff;
  border-color: #67e8f9;
}
.aw-p-chord-arc .aw-ca-readiness {
  margin-top: 0.28em;
  font-size: 0.8em;
  font-variant-numeric: tabular-nums;
  color: #d6e1f0;
}
.aw-p-chord-arc .aw-ca-arc {
  display: block;
  width: 100%;
  height: 2.1em;
  margin-top: 0.34em;
  border-radius: 0.35em;
  background: rgb(255 255 255 / 0.06);
  border: 1px solid rgb(255 255 255 / 0.14);
}
.aw-p-chord-arc .aw-ca-arc[hidden] {
  display: none;
}
.aw-p-chord-arc .aw-ca-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.38em;
  margin-top: 0.4em;
}
.aw-p-chord-arc .aw-ca-grid[hidden] {
  display: none;
}
.aw-p-chord-arc .aw-ca-cell {
  display: flex;
  flex-direction: column;
  gap: 0.08em;
}
.aw-p-chord-arc .aw-ca-lbl {
  font-size: 0.68em;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #b7c6db;
}
.aw-p-chord-arc .aw-ca-val {
  font-size: 0.82em;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: #f4f7fc;
  white-space: nowrap;
}
.aw-p-chord-arc .aw-ca-bar {
  position: relative;
  height: 0.32em;
  margin-top: 0.38em;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.16);
  overflow: hidden;
}
.aw-p-chord-arc .aw-ca-bar[hidden] {
  display: none;
}
.aw-p-chord-arc .aw-ca-fill {
  position: absolute;
  inset: 0;
  transform-origin: left center;
  transform: scaleX(0);
  background: #7dd3fc;
  transition: transform 0.1s linear;
  will-change: transform;
}
.aw-p-chord-arc .aw-ca-actions {
  display: flex;
  gap: 0.38em;
  margin-top: 0.44em;
}
.aw-p-chord-arc .aw-ca-actions[hidden] {
  display: none;
}
.aw-ui .aw-p-chord-arc button.aw-ca-btn,
.aw-p-chord-arc button.aw-ca-btn {
  flex: 1 1 0;
  padding: 0.32em 0.56em;
  border-radius: 0.45em;
  border: 1px solid rgb(203 213 225 / 0.42);
  background: #17263d;
  color: #f4f7fc;
  font: 600 0.78em/1.2 var(--aw-font, system-ui, sans-serif);
  cursor: pointer;
}
.aw-ui .aw-p-chord-arc button.aw-ca-btn:hover,
.aw-ui .aw-p-chord-arc button.aw-ca-btn:focus-visible,
.aw-p-chord-arc button.aw-ca-btn:hover,
.aw-p-chord-arc button.aw-ca-btn:focus-visible {
  background: #1e3454;
  border-color: #93c5fd;
  outline: 2px solid #93c5fd;
  outline-offset: 1px;
}
.aw-p-chord-arc .aw-ca-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-chord-arc .aw-ca-fill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-chord-arc {
    forced-color-adjust: auto;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
    border-color: Highlight;
  }
  .aw-p-chord-arc .aw-ca-phase,
  .aw-p-chord-arc .aw-ca-readiness,
  .aw-p-chord-arc .aw-ca-lbl,
  .aw-p-chord-arc .aw-ca-val,
  .aw-p-chord-arc .aw-ca-gbadge {
    color: CanvasText;
  }
  .aw-p-chord-arc .aw-ca-gbadge[data-weightless="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-p-chord-arc .aw-ca-fill {
    forced-color-adjust: none;
    background: Highlight;
    border-color: Highlight;
  }
  .aw-p-chord-arc .aw-ca-bar,
  .aw-p-chord-arc .aw-ca-arc {
    border: 1px solid CanvasText;
  }
  .aw-ui .aw-p-chord-arc button.aw-ca-btn,
  .aw-p-chord-arc button.aw-ca-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-ui .aw-p-chord-arc button.aw-ca-btn:hover,
  .aw-ui .aw-p-chord-arc button.aw-ca-btn:focus-visible,
  .aw-p-chord-arc button.aw-ca-btn:hover,
  .aw-p-chord-arc button.aw-ca-btn:focus-visible {
    background: ButtonFace;
    color: ButtonText;
    border-color: Highlight;
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-ui .aw-p-chord-arc button.aw-ca-btn:disabled,
  .aw-p-chord-arc button.aw-ca-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
}
`;

const CSS = CHORD_ARC_CSS;

const styleRefs = new WeakMap<Document, { style: HTMLStyleElement; refs: number }>();

function acquireHeadStyle(doc: Document): HTMLStyleElement | null {
  if (!doc.head || typeof doc.createElement !== 'function') return null;
  const existing = styleRefs.get(doc);
  if (existing) {
    existing.refs += 1;
    if (!existing.style.isConnected) {
      doc.head.append(existing.style);
    }
    return existing.style;
  }
  const style = doc.createElement('style');
  style.setAttribute('data-aw-style', 'chord-arc');
  style.textContent = CSS;
  doc.head.append(style);
  styleRefs.set(doc, { style, refs: 1 });
  return style;
}

function releaseHeadStyle(doc: Document): void {
  const existing = styleRefs.get(doc);
  if (!existing) return;
  existing.refs -= 1;
  if (existing.refs <= 0) {
    existing.style.remove();
    styleRefs.delete(doc);
  }
}

export interface ChordArcPanelHandle extends PanelInstance {
  /** Applies a snapshot directly (helpful for unit/workbench tests without DOM event dispatch). */
  applySnapshot(detail: ChordDriveHudDetail): void;
  destroy(): void;
}

/**
 * Mounts the dormant Tier 4 Sub-Orbital Chord Drive HUD preview pill onto `host`.
 * Stays `hidden` with zero child nodes and zero `<style>` injection until activated.
 */
export function mountChordArcPanel(host: HTMLElement): ChordArcPanelHandle {
  const doc = host.ownerDocument ?? document;
  host.classList.add('aw-panel', 'aw-p-chord-arc');
  host.hidden = true;

  let destroyed = false;
  let built = false;
  let headStyleOwned = false;
  let styleEl: HTMLStyleElement | null = null;
  let phaseEl: HTMLElement | null = null;
  let gBadgeEl: HTMLElement | null = null;
  let readinessEl: HTMLElement | null = null;
  let arcSvgEl: SVGSVGElement | null = null;
  let arcPathEl: SVGPathElement | null = null;
  let gridEl: HTMLElement | null = null;
  let targetValEl: HTMLElement | null = null;
  let apexValEl: HTMLElement | null = null;
  let etaValEl: HTMLElement | null = null;
  let barEl: HTMLElement | null = null;
  let fillEl: HTMLElement | null = null;
  let actionsEl: HTMLElement | null = null;
  let primaryBtn: HTMLButtonElement | null = null;
  let primaryAction: ChordDriveAction = 'target';
  let liveEl: HTMLElement | null = null;

  let lastPathD = '';
  let lastProgressTransform = '';
  let lastAnnouncedKey = '';

  const dispatchAction = (action: ChordDriveAction): void => {
    if (destroyed) return;
    try {
      doc.dispatchEvent(
        new CustomEvent<ChordDriveActionDetail>(CHORD_DRIVE_ACTION_EVENT, {
          detail: { action },
        }),
      );
    } catch {
      // A throwing listener in the host app must not break the panel.
    }
  };

  const ensureDom = (): void => {
    if (built || destroyed) return;
    built = true;

    if (acquireHeadStyle(doc)) {
      headStyleOwned = true;
    } else {
      styleEl = h('style', {}, CSS);
    }
    phaseEl = h('span', { class: 'aw-ca-phase', 'data-phase': 'locked' }, 'In Atmosphere');
    gBadgeEl = h('span', { class: 'aw-ca-gbadge', 'data-weightless': 'false' }, '1.00 g');
    const head = h('div', { class: 'aw-ca-head' }, phaseEl, gBadgeEl);

    readinessEl = h('div', { class: 'aw-ca-readiness' }, 'Climb above air slab: 30.0 km');

    arcSvgEl = doc.createElementNS(SVG_NS, 'svg');
    arcSvgEl.setAttribute('class', 'aw-ca-arc');
    arcSvgEl.setAttribute('viewBox', '0 0 120 32');
    arcSvgEl.setAttribute('aria-hidden', 'true');
    arcSvgEl.setAttribute('hidden', '');
    const horizonLine = doc.createElementNS(SVG_NS, 'line');
    horizonLine.setAttribute('x1', '4');
    horizonLine.setAttribute('y1', '28');
    horizonLine.setAttribute('x2', '116');
    horizonLine.setAttribute('y2', '28');
    horizonLine.setAttribute('stroke', 'rgba(203, 213, 225, 0.35)');
    horizonLine.setAttribute('stroke-width', '1');
    arcPathEl = doc.createElementNS(SVG_NS, 'path');
    arcPathEl.setAttribute('fill', 'none');
    arcPathEl.setAttribute('stroke', '#7dd3fc');
    arcPathEl.setAttribute('stroke-width', '2');
    arcPathEl.setAttribute('stroke-linecap', 'round');
    arcSvgEl.append(horizonLine, arcPathEl);

    targetValEl = h('span', { class: 'aw-ca-val' }, '—');
    apexValEl = h('span', { class: 'aw-ca-val' }, '—');
    etaValEl = h('span', { class: 'aw-ca-val' }, '—');
    gridEl = h(
      'div',
      { class: 'aw-ca-grid', hidden: '' },
      h('div', { class: 'aw-ca-cell' }, h('span', { class: 'aw-ca-lbl' }, 'Target'), targetValEl),
      h('div', { class: 'aw-ca-cell' }, h('span', { class: 'aw-ca-lbl' }, 'Apex'), apexValEl),
      h('div', { class: 'aw-ca-cell' }, h('span', { class: 'aw-ca-lbl' }, 'ETA'), etaValEl),
    );

    fillEl = h('div', { class: 'aw-ca-fill' });
    barEl = h(
      'div',
      {
        class: 'aw-ca-bar',
        role: 'progressbar',
        'aria-label': 'Chord flight progress',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': '0',
        hidden: '',
      },
      fillEl,
    );

    primaryBtn = h('button', { type: 'button', class: 'aw-ca-btn' }, 'Lock Target (G)');
    primaryBtn.addEventListener('click', () => dispatchAction(primaryAction));
    actionsEl = h('div', { class: 'aw-ca-actions', hidden: '' }, primaryBtn);

    liveEl = h('div', { class: 'aw-ca-live', 'aria-live': 'polite', 'aria-atomic': 'true' });

    host.setAttribute('aria-label', 'Sub-orbital chord drive');
    if (styleEl) {
      host.append(styleEl, head, readinessEl, arcSvgEl, gridEl, barEl, actionsEl, liveEl);
    } else {
      host.append(head, readinessEl, arcSvgEl, gridEl, barEl, actionsEl, liveEl);
    }
  };

  const applySnapshot = (raw: ChordDriveHudDetail): void => {
    if (destroyed) return;
    // Direct callers get the same validation as the document event (null, arrays,
    // NaN/Infinity, prototype keys); normalizing a normalized detail is a no-op.
    const detail = normalizeChordDriveDetail(raw);
    if (!detail) return;
    if (!detail.active || detail.visible === false) {
      host.hidden = true;
      return;
    }

    ensureDom();
    host.hidden = false;

    const phaseLabel = CHORD_PHASE_LABELS[detail.phase];
    const weightless = isWeightlessChord(detail.effectiveG);

    if (phaseEl) {
      setText(phaseEl, phaseLabel);
      setAttr(phaseEl, 'data-phase', detail.phase);
    }
    if (gBadgeEl) {
      const gText =
        detail.effectiveG !== undefined
          ? weightless
            ? '0.00 g · Weightless'
            : `${detail.effectiveG.toFixed(2)} g`
          : '1.00 g';
      setText(gBadgeEl, gText);
      setAttr(gBadgeEl, 'data-weightless', String(weightless));
    }
    if (readinessEl) {
      setText(readinessEl, formatChordReadinessLine(detail));
    }

    const showPlan =
      detail.phase === 'armed' ||
      detail.phase === 'climb' ||
      detail.phase === 'coast' ||
      detail.phase === 'reentry';

    if (arcSvgEl && arcPathEl) {
      const pathD = showPlan ? buildChordArcSvgPath(detail.previewPoints) : '';
      if (pathD.length > 0) {
        arcSvgEl.removeAttribute('hidden');
        if (pathD !== lastPathD) {
          arcPathEl.setAttribute('d', pathD);
          lastPathD = pathD;
        }
      } else {
        arcSvgEl.setAttribute('hidden', '');
      }
    }

    if (gridEl && targetValEl && apexValEl && etaValEl) {
      gridEl.hidden = !showPlan;
      if (showPlan) {
        const bearing =
          detail.bearingDeg !== undefined ? formatChordBearing(detail.bearingDeg) : '';
        const dist = detail.distanceM !== undefined ? formatChordDistance(detail.distanceM) : '';
        const targetText =
          bearing && dist ? `${bearing} · ${dist}` : dist || detail.targetSector || '—';
        setText(targetValEl, targetText);
        setText(
          apexValEl,
          detail.apexAltM !== undefined ? formatChordAltitude(detail.apexAltM) : '—',
        );
        setText(etaValEl, detail.etaS !== undefined ? formatChordEta(detail.etaS) : '—');
      }
    }

    const inFlight =
      detail.phase === 'climb' || detail.phase === 'coast' || detail.phase === 'reentry';
    if (barEl && fillEl) {
      barEl.hidden = !inFlight;
      if (inFlight) {
        const prog = detail.progress ?? 0;
        const pct = Math.round(prog * 100);
        setAttr(barEl, 'aria-valuenow', String(pct));
        const transform = `scaleX(${Number(prog.toFixed(3))})`;
        if (transform !== lastProgressTransform) {
          fillEl.style.transform = transform;
          lastProgressTransform = transform;
        }
      }
    }

    if (actionsEl && primaryBtn) {
      if (inFlight) {
        actionsEl.hidden = false;
        primaryAction = 'abort';
        setText(primaryBtn, 'Abort Chord (H)');
      } else if (detail.phase === 'armed') {
        actionsEl.hidden = false;
        primaryAction = 'engage';
        setText(primaryBtn, 'Engage Pulse (H)');
      } else if (detail.aboveAirSlab && detail.phase === 'standby') {
        actionsEl.hidden = false;
        primaryAction = 'target';
        setText(primaryBtn, 'Lock Target (G)');
      } else {
        actionsEl.hidden = true;
      }
    }

    // Announce only on meaningful phase or weightless-chord transitions (never spam ticks).
    const announceKey = `${detail.phase}:${weightless ? '0g' : 'g'}`;
    if (liveEl && announceKey !== lastAnnouncedKey) {
      lastAnnouncedKey = announceKey;
      setText(
        liveEl,
        weightless
          ? `${phaseLabel}, weightless 0.00 g chord`
          : `${phaseLabel}: ${formatChordReadinessLine(detail)}`,
      );
    }
  };

  const onChordEvent = (ev: Event): void => {
    if (destroyed || !ev || typeof ev !== 'object') return;
    applySnapshot((ev as CustomEvent<ChordDriveHudDetail>).detail);
  };

  try {
    doc.addEventListener(CHORD_DRIVE_EVENT, onChordEvent);
  } catch {
    // Isolate minimal host documents without event listener support.
  }
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(CHORD_DRIVE_READY_EVENT));
    }
  } catch {
    // The replay request is best-effort; a throwing host listener must not abort mount.
  }

  return {
    applySnapshot,
    render() {
      // Strictly dormant: zero per-frame DOM touches (event-driven only).
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      built = false;
      lastPathD = '';
      lastProgressTransform = '';
      lastAnnouncedKey = '';
      primaryAction = 'target';
      try {
        doc.removeEventListener(CHORD_DRIVE_EVENT, onChordEvent);
      } catch {
        // Ignore teardown errors on minimal host documents.
      }
      if (headStyleOwned) {
        headStyleOwned = false;
        releaseHeadStyle(doc);
      }
      styleEl?.remove();
      host.replaceChildren();
      host.removeAttribute('aria-label');
      host.hidden = true;
      styleEl = null;
      phaseEl = null;
      gBadgeEl = null;
      readinessEl = null;
      arcSvgEl = null;
      arcPathEl = null;
      gridEl = null;
      targetValEl = null;
      apexValEl = null;
      etaValEl = null;
      barEl = null;
      fillEl = null;
      actionsEl = null;
      primaryBtn = null;
      liveEl = null;
    },
  };
}

const panel: Panel = {
  id: 'chord-arc',
  area: 'bottom-right',
  order: 6,
  mount({ el }) {
    return mountChordArcPanel(el);
  },
};

export default panel;
