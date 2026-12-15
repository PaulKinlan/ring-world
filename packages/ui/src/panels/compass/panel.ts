// Minimal Spinward Compass Tape (design 20, #301): sleek 1-line translucent top-center
// azimuth ruler (`0° Spinward · +90° Rim · 180° Anti-spin · 270° -Rim`) updated smoothly in
// the existing 4 Hz `ui.update` loop with zero DOM layout reads, hidden cleanly under `H`
// clean view (`.aw-ui.aw-clean .aw-area { display: none }`) and compact/phone viewports.
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import {
  buildCompassTicks,
  COMPASS_PX_PER_DEG,
  COMPASS_READY_EVENT,
  COMPASS_TARGET_EVENT,
  COMPASS_VIEW_WIDTH_PX,
  type CompassTargetDetail,
  compassTapeOffsetPx,
  compassTargetPipLayout,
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
/* Reserve the centred tape plus a 12px corner inset and an 8px gutter
   even when the ring picker opens (#6576, #6638). */
@media (width > 720px) {
  .aw-ui:not(.aw-phone) .aw-top-left:has(> .aw-p-compass:not([hidden]))
    > :is(.aw-p-ring-picker, .aw-p-controls-hint) {
    max-width: min(27.5em, calc(50dvw - ${COMPASS_VIEW_WIDTH_PX / 2}px - 20px));
  }
}
@media (720px < width <= 940px) {
  /* Let the action buttons wrap before the class selection becomes unreadable. */
  .aw-ui:not(.aw-phone) .aw-top-left:has(> .aw-p-compass:not([hidden])) .aw-p-ring-picker select {
    min-width: 6.2em;
  }
  .aw-ui:not(.aw-phone):has(.aw-p-compass:not([hidden])) .aw-p-share .aw-share-compact-label {
    display: none;
  }
}
/* Below 760px even the icon bar needs less inline padding (#6638). */
@media (720px < width <= 760px) {
  .aw-ui:not(.aw-phone):has(.aw-p-compass:not([hidden])) .aw-p-share .aw-share-btn {
    padding-inline: 0.65em;
  }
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
.aw-p-compass .aw-compass-pip {
  position: absolute;
  top: 1px;
  left: 0;
  width: 5px;
  height: 5px;
  border-radius: 1px;
  background: var(--aw-accent);
  opacity: 0.72;
  transform: translate3d(-50%, 0, 0) rotate(45deg);
  pointer-events: none;
  transition: opacity 150ms ease-out;
}
.aw-p-compass .aw-compass-pip[hidden] { display: none; }
.aw-p-compass .aw-compass-pip[data-clamped='left'],
.aw-p-compass .aw-compass-pip[data-clamped='right'] {
  opacity: 0.42;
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
@media (forced-colors: active) and (720px < width <= 940px) {
  /* Keep focus inside the tightly spaced corner controls. */
  .aw-ui:not(.aw-phone):has(.aw-p-compass:not([hidden]))
    :is(.aw-p-ring-picker select, .aw-share-btn):focus-visible {
    outline: 2px solid Highlight;
    outline-offset: -2px;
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
  .aw-p-compass .aw-compass-pip,
  .aw-p-compass .aw-compass-tick.aw-major .aw-compass-mark {
    background: Highlight;
  }
}
`;

const MAX_TARGET_LABEL_LEN = 80;

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function sanitizeTargetLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < MAX_TARGET_LABEL_LEN; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out.trim();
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
    const win = (doc as unknown as { defaultView?: EventTarget | null }).defaultView ?? null;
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

    const pip = h('span', { class: 'aw-compass-pip', hidden: true });
    const caret = h('span', { class: 'aw-compass-caret' });
    const windowEl = h('div', { class: 'aw-compass-window' }, track, pip, caret);
    const readout = h('div', { class: 'aw-compass-readout' });
    el.append(windowEl, readout);

    let lastHeadingHalfDeg = Number.NaN;
    let lastTargetSig = '';
    let eventTarget: { readonly bearingDeg: number | null; readonly label: string } | null = null;

    const resolveActiveTarget = (): {
      readonly bearingDeg: number | null;
      readonly label: string;
    } => {
      const stateBearing = own(state, 'targetBearingDeg');
      if (stateBearing === null) {
        return { bearingDeg: null, label: '' };
      }
      if (typeof stateBearing === 'number' && Number.isFinite(stateBearing)) {
        return { bearingDeg: stateBearing, label: sanitizeTargetLabel(own(state, 'targetLabel')) };
      }
      return eventTarget ?? { bearingDeg: null, label: '' };
    };

    const syncHeading = () => {
      if (destroyed) return;
      const rawLook = own(state?.address, 'look');
      const rawYaw = Array.isArray(rawLook) && Object.hasOwn(rawLook, 0) ? rawLook[0] : 0;
      const heading = normaliseHeadingDeg(typeof rawYaw === 'number' ? rawYaw : 0);
      const halfDeg = Math.round(heading * 2);
      if (halfDeg !== lastHeadingHalfDeg) {
        lastHeadingHalfDeg = halfDeg;
        const rawOffsetPx = compassTapeOffsetPx(heading);
        const offsetPx = rawOffsetPx === 0 ? 0 : rawOffsetPx;
        track.style.transform = `translate3d(${offsetPx.toFixed(2)}px, 0, 0)`;
        setText(readout, formatCompassReadout(heading));
      }

      const activeTarget = resolveActiveTarget();
      const layout = compassTargetPipLayout(heading, activeTarget.bearingDeg);
      const targetSig = layout.visible
        ? `1:${layout.leftPx.toFixed(2)}:${layout.clamped}:${activeTarget.label}`
        : '0';
      if (targetSig !== lastTargetSig) {
        lastTargetSig = targetSig;
        pip.hidden = !layout.visible;
        if (layout.visible) {
          pip.removeAttribute?.('hidden');
          pip.style.left = `${layout.leftPx.toFixed(2)}px`;
          setAttr(pip, 'data-clamped', layout.clamped);
          if (activeTarget.label) {
            setAttr(pip, 'data-target-label', activeTarget.label);
            setAttr(pip, 'title', activeTarget.label);
          } else {
            pip.removeAttribute?.('data-target-label');
            pip.removeAttribute?.('title');
          }
        } else {
          setAttr(pip, 'hidden', '');
          pip.removeAttribute?.('data-clamped');
          pip.removeAttribute?.('data-target-label');
          pip.removeAttribute?.('title');
        }
      }
    };

    const onTargetEvent = (ev: Event): void => {
      if (destroyed || !ev) return;
      const raw = (ev as CustomEvent<CompassTargetDetail>).detail as unknown;
      if (raw === null || raw === undefined) {
        eventTarget = null;
        syncHeading();
        return;
      }
      if (typeof raw !== 'object' || Array.isArray(raw)) return;
      if (!Object.hasOwn(raw, 'bearingDeg')) return;
      const bearing = own(raw, 'bearingDeg');
      if (bearing === null || bearing === undefined) {
        eventTarget = { bearingDeg: null, label: '' };
        syncHeading();
        return;
      }
      if (typeof bearing === 'number' && Number.isFinite(bearing)) {
        eventTarget = {
          bearingDeg: bearing,
          label: sanitizeTargetLabel(own(raw, 'label')),
        };
        syncHeading();
      }
    };

    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener(COMPASS_TARGET_EVENT, onTargetEvent as EventListener);
    }
    if (win && win !== (doc as unknown) && typeof win.addEventListener === 'function') {
      win.addEventListener(COMPASS_TARGET_EVENT, onTargetEvent as EventListener);
    }
    if (typeof doc.dispatchEvent === 'function') {
      try {
        const readyEv =
          typeof CustomEvent === 'function'
            ? new CustomEvent(COMPASS_READY_EVENT, { detail: undefined })
            : ({ type: COMPASS_READY_EVENT } as unknown as Event);
        doc.dispatchEvent(readyEv);
      } catch {
        // Isolate listener failures on compass mount.
      }
    }

    syncHeading();

    return {
      render(changed) {
        if (destroyed) return;
        if (
          changed &&
          changed.size > 0 &&
          !changed.has('address') &&
          !changed.has('targetBearingDeg') &&
          !changed.has('targetLabel')
        ) {
          return;
        }
        syncHeading();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        if (typeof doc.removeEventListener === 'function') {
          doc.removeEventListener(COMPASS_TARGET_EVENT, onTargetEvent as EventListener);
        }
        if (win && win !== (doc as unknown) && typeof win.removeEventListener === 'function') {
          win.removeEventListener(COMPASS_TARGET_EVENT, onTargetEvent as EventListener);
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
