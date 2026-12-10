// Centre survey reticle (docs/design/20, 30-accessibility): subtle non-interactive aim
// indicator with dual-tone dark/light strokes so it stays legible over both blazing sky
// and dark terrain, suppressed when not aiming (pointer-lock) or during clean view (H).
import type { Panel, UiState } from '../../types.ts';

export const RETICLE_STYLE_ID = 'aw-reticle-style';

function isSurveyHit(survey: UiState['survey']): boolean {
  return survey !== null && survey.kind !== 'sky';
}

export const RETICLE_CSS = `
.aw-panel.aw-p-reticle {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  backdrop-filter: none;
  box-shadow: none;
  pointer-events: none;
  user-select: none;
}
.aw-panel.aw-p-reticle[hidden],
html.aw-clean .aw-panel.aw-p-reticle,
body.aw-clean .aw-panel.aw-p-reticle,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-reticle,
.aw-ui.aw-clean .aw-panel.aw-p-reticle,
.aw-clean .aw-panel.aw-p-reticle {
  display: none;
}
.aw-p-reticle svg {
  display: block;
  width: calc(24px * var(--aw-sc, 1));
  height: calc(24px * var(--aw-sc, 1));
}
.aw-p-reticle .aw-reticle-halo {
  stroke: rgb(8 10 16 / 0.85);
  stroke-width: 3.2;
  stroke-linecap: round;
  fill: none;
}
.aw-p-reticle .aw-reticle-halo-dot {
  fill: rgb(8 10 16 / 0.85);
}
.aw-p-reticle .aw-reticle-core {
  stroke: #f7f9fc;
  stroke-width: 1.4;
  stroke-linecap: round;
  fill: none;
}
.aw-p-reticle .aw-reticle-core-dot {
  fill: #f7f9fc;
}
.aw-panel.aw-p-reticle.aw-reticle-hit .aw-reticle-core {
  stroke: var(--aw-accent);
}
.aw-panel.aw-p-reticle.aw-reticle-hit .aw-reticle-core-dot {
  fill: var(--aw-accent);
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-reticle,
  .aw-p-reticle * {
    transition: none;
    animation: none;
  }
}
@media (prefers-contrast: more) {
  .aw-p-reticle .aw-reticle-halo { stroke: #000000; stroke-width: 4; }
  .aw-p-reticle .aw-reticle-halo-dot { fill: #000000; }
  .aw-p-reticle .aw-reticle-core { stroke: #ffffff; stroke-width: 1.8; }
  .aw-p-reticle .aw-reticle-core-dot { fill: #ffffff; }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-reticle {
    forced-color-adjust: auto;
    background: transparent;
    border: 0;
  }
  .aw-p-reticle .aw-reticle-halo { stroke: Canvas; stroke-width: 3.6; }
  .aw-p-reticle .aw-reticle-halo-dot { fill: Canvas; }
  .aw-p-reticle .aw-reticle-core { stroke: CanvasText; stroke-width: 1.6; }
  .aw-p-reticle .aw-reticle-core-dot { fill: CanvasText; }
  .aw-panel.aw-p-reticle.aw-reticle-hit .aw-reticle-core { stroke: Highlight; }
  .aw-panel.aw-p-reticle.aw-reticle-hit .aw-reticle-core-dot { fill: Highlight; }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(RETICLE_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = RETICLE_STYLE_ID;
  style.textContent = RETICLE_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(RETICLE_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function buildReticleSvg(doc: Document): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '24');
  svg.setAttribute('height', '24');
  svg.setAttribute('aria-hidden', 'true');

  const ticks = ['M12 3.5V7.5', 'M12 16.5V20.5', 'M3.5 12H7.5', 'M16.5 12H20.5'];
  const haloGroup = doc.createElementNS(ns, 'g');
  haloGroup.setAttribute('class', 'aw-reticle-halo');
  const coreGroup = doc.createElementNS(ns, 'g');
  coreGroup.setAttribute('class', 'aw-reticle-core');
  for (const d of ticks) {
    const hPath = doc.createElementNS(ns, 'path');
    hPath.setAttribute('d', d);
    haloGroup.append(hPath);
    const cPath = doc.createElementNS(ns, 'path');
    cPath.setAttribute('d', d);
    coreGroup.append(cPath);
  }
  const haloDot = doc.createElementNS(ns, 'circle');
  haloDot.setAttribute('cx', '12');
  haloDot.setAttribute('cy', '12');
  haloDot.setAttribute('r', '2.4');
  haloDot.setAttribute('class', 'aw-reticle-halo-dot');
  const coreDot = doc.createElementNS(ns, 'circle');
  coreDot.setAttribute('cx', '12');
  coreDot.setAttribute('cy', '12');
  coreDot.setAttribute('r', '1.2');
  coreDot.setAttribute('class', 'aw-reticle-core-dot');

  svg.append(haloGroup, haloDot, coreGroup, coreDot);
  return svg;
}

const panel: Panel = {
  id: 'reticle',
  area: 'top-left',
  order: 50,
  mount({ api, state, el, invalidate }) {
    const doc = el.ownerDocument;
    let destroyed = false;
    let styleAcquired = true;
    acquireStyle(doc);
    el.setAttribute('aria-hidden', 'true');
    el.append(buildReticleSvg(doc));

    const syncHit = () => {
      if (destroyed) return;
      el.classList.toggle('aw-reticle-hit', isSurveyHit(state.survey));
    };

    const readAiming = (): boolean => {
      try {
        return api.isAiming ? Boolean(api.isAiming()) : doc.pointerLockElement !== null;
      } catch {
        return false;
      }
    };

    const syncVisibility = () => {
      if (destroyed) return;
      const wasHidden = el.hidden;
      const aiming = readAiming();
      el.hidden = !aiming;
      if (wasHidden && aiming) {
        syncHit();
        invalidate();
      }
    };
    doc.addEventListener('pointerlockchange', syncVisibility);
    // Drag-to-look and touch look aim without pointer lock (#381).
    let offAiming: (() => void) | undefined;
    try {
      offAiming = api.subscribeAiming?.(() => syncVisibility());
    } catch {
      offAiming = undefined;
    }
    syncVisibility();

    return {
      render(changed) {
        if (destroyed || (changed.size > 0 && !changed.has('survey'))) return;
        syncHit();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        doc.removeEventListener('pointerlockchange', syncVisibility);
        try {
          offAiming?.();
        } catch {
          // Ignore teardown errors from host aiming subscriptions.
        }
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;
