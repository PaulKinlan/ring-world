// Dormant ringworld lift-variometer HUD pill (`?flags=ring-thermals`, #173).
// Stays completely hidden (`el.hidden = true`, zero DOM mutations, zero style injection)
// until activated via `RING_THERMALS_EVENT`. Zero @arcward/sim/@arcward/light/@arcward/worldgen imports.
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import {
  formatAloftSubline,
  formatLiftReadout,
  formatThermalSourceLabel,
  normalizeThermalDetail,
  RING_THERMALS_EVENT,
  RING_THERMALS_READY_EVENT,
  type RingThermalsHudDetail,
} from './types.ts';

export const THERMALS_CSS = `
.aw-panel.aw-p-thermals {
  min-width: 13.5em;
  max-width: 17.5em;
  padding: 0.48em 0.72em;
  border-radius: var(--aw-radius, 0.8em);
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.80)));
  background-color: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.80)));
  color: var(--aw-text, #f3f6fb);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.24));
}
.aw-panel.aw-p-thermals[hidden],
html.aw-clean .aw-panel.aw-p-thermals,
body.aw-clean .aw-panel.aw-p-thermals,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-thermals,
.aw-ui.aw-clean .aw-panel.aw-p-thermals,
.aw-clean .aw-panel.aw-p-thermals {
  display: none;
}
.aw-p-thermals .aw-th-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.55em;
}
.aw-p-thermals .aw-th-rate {
  font-size: 0.96em;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
  color: var(--aw-text, #f3f6fb);
  white-space: nowrap;
}
.aw-p-thermals .aw-th-rate[data-polarity="lift"] {
  color: var(--aw-good, #7ef2a6);
}
.aw-p-thermals .aw-th-rate[data-polarity="sink"] {
  color: var(--aw-warn, #ffd07b);
}
.aw-p-thermals .aw-th-badge {
  font-size: 0.78em;
  font-weight: 600;
  color: var(--aw-dim, #c8d2e2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-p-thermals .aw-th-bar {
  position: relative;
  height: 0.44em;
  margin-top: 0.36em;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.16);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.22));
  overflow: hidden;
}
.aw-p-thermals .aw-th-zero {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  background: rgb(255 255 255 / 0.55);
  pointer-events: none;
}
.aw-p-thermals .aw-th-fill-pos,
.aw-p-thermals .aw-th-fill-neg {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 50%;
  transition: transform 0.09s linear;
  will-change: transform;
}
.aw-p-thermals .aw-th-fill-pos {
  left: 50%;
  transform-origin: left center;
  transform: scaleX(0);
  background: var(--aw-good, #7ef2a6);
}
.aw-p-thermals .aw-th-fill-neg {
  left: 0;
  transform-origin: right center;
  transform: scaleX(0);
  background: var(--aw-warn, #ffd07b);
}
.aw-p-thermals .aw-th-sub {
  margin-top: 0.32em;
  font-size: 0.78em;
  font-variant-numeric: tabular-nums;
  color: var(--aw-dim, #c8d2e2);
  min-height: 0;
}
.aw-p-thermals .aw-th-sub[hidden] {
  display: none;
}
.aw-p-thermals .aw-th-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-thermals .aw-th-fill-pos,
  .aw-p-thermals .aw-th-fill-neg {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-thermals {
    forced-color-adjust: auto;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
    border-color: Highlight;
  }
  .aw-p-thermals .aw-th-rate,
  .aw-p-thermals .aw-th-badge,
  .aw-p-thermals .aw-th-sub {
    color: CanvasText;
  }
  .aw-p-thermals .aw-th-fill-pos,
  .aw-p-thermals .aw-th-fill-neg {
    forced-color-adjust: none;
    background: Highlight;
  }
  .aw-p-thermals .aw-th-bar {
    forced-color-adjust: none;
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-p-thermals .aw-th-zero {
    forced-color-adjust: none;
    background: CanvasText;
  }
}
`;

const CSS = THERMALS_CSS;

const panel: Panel = {
  id: 'thermals',
  area: 'bottom-left',
  order: 25,
  mount({ el }) {
    const doc = el.ownerDocument ?? document;
    el.hidden = true;

    let destroyed = false;
    let built = false;
    let styleEl: HTMLStyleElement | null = null;
    let rateEl: HTMLElement | null = null;
    let badgeEl: HTMLElement | null = null;
    let barEl: HTMLElement | null = null;
    let fillPosEl: HTMLElement | null = null;
    let fillNegEl: HTMLElement | null = null;
    let subEl: HTMLElement | null = null;
    let liveEl: HTMLElement | null = null;

    let lastAnnouncedKey = '';
    let lastPosTransform = '';
    let lastNegTransform = '';

    const ensureDom = (): void => {
      if (built || destroyed) return;
      built = true;
      styleEl = h('style', {}, CSS);
      rateEl = h('span', { class: 'aw-th-rate', 'data-polarity': 'calm' }, '0.0 m/s ·');
      badgeEl = h('span', { class: 'aw-th-badge' }, 'Calm Air');
      const head = h('div', { class: 'aw-th-head' }, rateEl, badgeEl);

      fillNegEl = h('div', { class: 'aw-th-fill-neg' });
      fillPosEl = h('div', { class: 'aw-th-fill-pos' });
      const zeroTick = h('div', { class: 'aw-th-zero' });
      barEl = h(
        'div',
        {
          class: 'aw-th-bar',
          role: 'meter',
          'aria-label': 'Vertical thermal lift rate',
          'aria-valuemin': '-16',
          'aria-valuemax': '16',
          'aria-valuenow': '0.0',
          'aria-valuetext': '0.0 m/s · Calm Air',
        },
        fillNegEl,
        fillPosEl,
        zeroTick,
      );

      subEl = h('div', { class: 'aw-th-sub', hidden: '' });
      liveEl = h('div', { class: 'aw-th-live', 'aria-live': 'polite', 'aria-atomic': 'true' });

      el.setAttribute('aria-label', 'Thermal lift variometer');
      el.append(styleEl, head, barEl, subEl, liveEl);
    };

    const applySnapshot = (detail: RingThermalsHudDetail): void => {
      if (destroyed || !detail) return;
      if (!detail.active || detail.visible === false) {
        el.hidden = true;
        return;
      }

      ensureDom();
      el.hidden = false;

      const lift = formatLiftReadout(detail.liftMps);
      const sourceLabel = formatThermalSourceLabel(detail.source, detail.terminatorPhase);
      const subline = formatAloftSubline(detail);

      if (rateEl) {
        setText(rateEl, lift.text);
        setAttr(rateEl, 'data-polarity', lift.polarity);
      }
      if (badgeEl) {
        setText(badgeEl, sourceLabel);
      }
      if (barEl) {
        // Inside the calm deadband report exactly 0.0 (never "-0.0") to assistive tech.
        const safeLift =
          typeof detail.liftMps === 'number' && Number.isFinite(detail.liftMps)
            ? detail.liftMps
            : 0;
        const clampedVal = lift.polarity === 'calm' ? 0 : Math.max(-16, Math.min(16, safeLift));
        setAttr(barEl, 'aria-valuenow', clampedVal.toFixed(1));
        setAttr(barEl, 'aria-valuetext', `${lift.text} ${sourceLabel}`);
      }
      if (fillPosEl && fillNegEl) {
        const posScale = Math.max(lift.ratio, 0);
        const negScale = Math.max(-lift.ratio, 0);
        const posT = `scaleX(${Number(posScale.toFixed(3))})`;
        const negT = `scaleX(${Number(negScale.toFixed(3))})`;
        if (posT !== lastPosTransform) {
          fillPosEl.style.transform = posT;
          lastPosTransform = posT;
        }
        if (negT !== lastNegTransform) {
          fillNegEl.style.transform = negT;
          lastNegTransform = negT;
        }
      }
      if (subEl) {
        if (subline.length > 0) {
          setText(subEl, subline);
          subEl.hidden = false;
        } else {
          subEl.hidden = true;
        }
      }

      // Announce strictly on thermal source / phase transitions (never spam every 10 Hz tick).
      const announceKey = `${detail.source}:${detail.terminatorPhase ?? 'none'}`;
      if (liveEl && announceKey !== lastAnnouncedKey) {
        lastAnnouncedKey = announceKey;
        setText(liveEl, `${sourceLabel}, ${lift.text}`);
      }
    };

    const onThermalEvent = (ev: Event): void => {
      if (destroyed || !ev || typeof ev !== 'object') return;
      const custom = ev as CustomEvent<unknown>;
      const detail = normalizeThermalDetail(custom.detail);
      if (!detail) return;
      applySnapshot(detail);
    };

    doc.addEventListener(RING_THERMALS_EVENT, onThermalEvent);
    // Notify boot.ts in case it initialized before mountUi finished (#959).
    try {
      doc.dispatchEvent(new CustomEvent(RING_THERMALS_READY_EVENT));
    } catch {
      // Best-effort replay request; a throwing host listener must not abort mount.
    }

    return {
      // Event-driven panel: render() is an O(1) zero-allocation no-op on normal UI flushes.
      render() {},
      destroy() {
        if (destroyed) return;
        destroyed = true;
        built = false;
        lastAnnouncedKey = '';
        lastPosTransform = '';
        lastNegTransform = '';
        doc.removeEventListener(RING_THERMALS_EVENT, onThermalEvent);
        styleEl?.remove();
        // Return the host to its dormant state: hidden with zero child nodes.
        el.replaceChildren();
        el.hidden = true;
        styleEl = null;
        rateEl = null;
        badgeEl = null;
        barEl = null;
        fillPosEl = null;
        fillNegEl = null;
        subEl = null;
        liveEl = null;
      },
    };
  },
};

export default panel;
