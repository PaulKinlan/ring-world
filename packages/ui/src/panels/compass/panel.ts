// Minimal Spinward Compass Tape (design 20, #301): sleek 1-line translucent top-center
// azimuth ruler (`0° Spinward · +90° Rim · 180° Anti-spin · 270° -Rim`) updated smoothly in
// the existing 4 Hz `ui.update` loop with zero DOM layout reads, hidden cleanly under `H`
// clean view (`.aw-ui.aw-clean .aw-area { display: none }`) and compact/phone viewports.
import { h, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import {
  buildCompassTicks,
  COMPASS_PX_PER_DEG,
  COMPASS_VIEW_WIDTH_PX,
  compassTapeOffsetPx,
  formatCompassReadout,
  normaliseHeadingDeg,
} from './format.ts';

export const COMPASS_STYLE_ID = 'aw-compass-style';

export const COMPASS_CSS = `
.aw-panel.aw-p-compass {
  position: fixed;
  top: max(12px, env(safe-area-inset-top, 0px));
  left: 50%;
  transform: translateX(-50%);
  width: ${COMPASS_VIEW_WIDTH_PX}px;
  max-width: calc(100dvw - 26em);
  padding: 0.28em 0 0.22em;
  border-radius: 999px;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
}
.aw-panel.aw-p-compass[hidden],
.aw-ui.aw-phone .aw-panel.aw-p-compass,
html.aw-clean .aw-panel.aw-p-compass,
body.aw-clean .aw-panel.aw-p-compass,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-compass,
.aw-ui.aw-clean .aw-panel.aw-p-compass,
.aw-clean .aw-panel.aw-p-compass { display: none; }
@media (max-width: 720px) {
  .aw-panel.aw-p-compass { display: none; }
}
.aw-p-compass .aw-compass-window {
  position: relative;
  width: ${COMPASS_VIEW_WIDTH_PX}px;
  height: 1.35em;
  overflow: hidden;
  mask-image: linear-gradient(90deg, transparent, #000 18%, #000 82%, transparent);
  -webkit-mask-image: linear-gradient(90deg, transparent, #000 18%, #000 82%, transparent);
}
.aw-p-compass .aw-compass-track {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  will-change: transform;
}
.aw-p-compass .aw-compass-tick {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  line-height: 1;
}
.aw-p-compass .aw-compass-mark {
  width: 1px;
  height: 4px;
  background: var(--aw-line);
}
.aw-p-compass .aw-compass-tick.aw-major .aw-compass-mark {
  height: 6px;
  background: var(--aw-accent);
}
.aw-p-compass .aw-compass-lbl {
  margin-top: 2px;
  font-size: 0.68em;
  font-weight: 600;
  letter-spacing: 0.05em;
  color: var(--aw-dim);
  white-space: nowrap;
}
.aw-p-compass .aw-compass-tick.aw-major .aw-compass-lbl {
  color: var(--aw-text);
}
.aw-p-compass .aw-compass-caret {
  position: absolute;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 2px;
  height: 8px;
  border-radius: 1px;
  background: var(--aw-accent);
}
.aw-p-compass .aw-compass-readout {
  text-align: center;
  font-size: 0.76em;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--aw-text);
  margin-top: 0.1em;
}
@media (prefers-reduced-motion: reduce) {
  .aw-panel.aw-p-compass,
  .aw-panel.aw-p-compass * {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-compass {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-compass .aw-compass-readout,
  .aw-p-compass .aw-compass-lbl {
    color: CanvasText;
  }
  .aw-p-compass .aw-compass-caret,
  .aw-p-compass .aw-compass-tick.aw-major .aw-compass-mark {
    background: Highlight;
  }
}
`;

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(COMPASS_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = COMPASS_STYLE_ID;
  style.textContent = COMPASS_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(COMPASS_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

const panel: Panel = {
  id: 'compass',
  area: 'top-left',
  order: 45,
  mount({ state, el }) {
    const doc = el.ownerDocument;
    let styleAcquired = true;
    let destroyed = false;
    acquireStyle(doc);

    el.setAttribute('aria-hidden', 'true');

    const track = h('div', { class: 'aw-compass-track' });
    const ticks = buildCompassTicks(15);
    for (const tick of ticks) {
      const xPx = (tick.deg + 180) * COMPASS_PX_PER_DEG;
      const tickEl = h(
        'span',
        { class: tick.major ? 'aw-compass-tick aw-major' : 'aw-compass-tick' },
        h('span', { class: 'aw-compass-mark' }),
        ...(tick.label ? [h('span', { class: 'aw-compass-lbl' }, tick.label)] : []),
      );
      tickEl.style.left = `${xPx}px`;
      track.append(tickEl);
    }

    const caret = h('span', { class: 'aw-compass-caret' });
    const windowEl = h('div', { class: 'aw-compass-window' }, track, caret);
    const readout = h('div', { class: 'aw-compass-readout' });
    el.append(windowEl, readout);

    let lastHeadingHalfDeg = Number.NaN;

    const syncHeading = () => {
      if (destroyed) return;
      const rawLook = own(state?.address, 'look');
      const rawYaw = Array.isArray(rawLook) && Object.hasOwn(rawLook, 0) ? rawLook[0] : 0;
      const heading = normaliseHeadingDeg(typeof rawYaw === 'number' ? rawYaw : 0);
      const halfDeg = Math.round(heading * 2);
      if (halfDeg === lastHeadingHalfDeg) return;
      lastHeadingHalfDeg = halfDeg;
      const rawOffsetPx = compassTapeOffsetPx(heading);
      const offsetPx = rawOffsetPx === 0 ? 0 : rawOffsetPx;
      track.style.transform = `translate3d(${offsetPx.toFixed(2)}px, 0, 0)`;
      setText(readout, formatCompassReadout(heading));
    };

    syncHeading();

    return {
      render(changed) {
        if (destroyed) return;
        if (changed && changed.size > 0 && !changed.has('address')) return;
        syncHeading();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;
