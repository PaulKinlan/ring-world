// Dormant No Man's Sky-style Flight Overdrive, Mach / Thermal Capacitor, Aerobatic Maneuver
// & 1x..8x Boost-Gate Combo Chain HUD panel (`packages/ui/src/panels/flight-overdrive`).
// Stays completely dormant (`el.hidden = true`, zero child DOM, zero style injection) until
// activated via `FLIGHT_OVERDRIVE_EVENT`. Zero innerHTML, zero !important, zero .aw-ui[hidden].
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import {
  FLIGHT_OVERDRIVE_EVENT,
  FLIGHT_OVERDRIVE_READY_EVENT,
  formatCapacitorStatus,
  formatComboEventLabel,
  formatMachBadge,
  formatManeuverStatus,
  formatScoreNumber,
  formatSpeedLine,
  formatThermalStatus,
  type NormalizedFlightOverdriveDetail,
  normalizeFlightOverdriveDetail,
} from './types.ts';

export const FLIGHT_OVERDRIVE_CSS = `
.aw-panel.aw-p-flight-overdrive {
  min-width: 16em;
  max-width: min(20.5em, calc(100vw - 24px));
  max-width: min(20.5em, calc(100dvw - 24px));
  padding: 0.56em 0.78em;
  border-radius: var(--aw-radius, 0.8em);
  background: rgb(10 14 22 / 0.90);
  background-color: rgb(10 14 22 / 0.90);
  color: #f3f7ff;
  border: 1px solid rgb(138 206 255 / 0.34);
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.36);
  font-variant-numeric: tabular-nums;
}
@media (min-width: 641px) {
  .aw-panel.aw-p-flight-overdrive {
    position: fixed;
    left: 50%;
    bottom: 108px;
    transform: translateX(-50%);
    z-index: 12;
  }
}
.aw-panel.aw-p-flight-overdrive[data-overdrive="3"] {
  border-color: rgb(124 230 255 / 0.72);
}
.aw-panel.aw-p-flight-overdrive[data-overheated="true"] {
  border-color: rgb(255 158 158 / 0.78);
}
.aw-panel.aw-p-flight-overdrive[hidden],
html.aw-clean .aw-panel.aw-p-flight-overdrive,
body.aw-clean .aw-panel.aw-p-flight-overdrive,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-flight-overdrive,
.aw-ui.aw-clean .aw-panel.aw-p-flight-overdrive,
.aw-clean .aw-panel.aw-p-flight-overdrive {
  display: none;
}
.aw-p-flight-overdrive .aw-fo-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.6em;
}
.aw-p-flight-overdrive .aw-fo-mach {
  font-size: 0.96em;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: #f3f7ff;
  white-space: nowrap;
}
.aw-p-flight-overdrive .aw-fo-mach[data-regime="transonic"] {
  color: #7ce6ff;
}
.aw-p-flight-overdrive .aw-fo-mach[data-regime="supersonic"] {
  color: #7ef2b4;
}
.aw-p-flight-overdrive .aw-fo-mach[data-regime="overdrive"] {
  color: #ffd479;
}
.aw-p-flight-overdrive .aw-fo-speed {
  font-size: 0.76em;
  font-weight: 600;
  color: #c6d4e8;
  white-space: nowrap;
}
.aw-p-flight-overdrive .aw-fo-meters {
  display: flex;
  flex-direction: column;
  gap: 0.42em;
  margin-top: 0.48em;
}
.aw-p-flight-overdrive .aw-fo-meter-row {
  display: flex;
  flex-direction: column;
  gap: 0.18em;
}
.aw-p-flight-overdrive .aw-fo-meter-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5em;
  font-size: 0.74em;
}
.aw-p-flight-overdrive .aw-fo-label {
  color: #c6d4e8;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.aw-p-flight-overdrive .aw-fo-val {
  color: #f3f7ff;
  font-weight: 700;
}
.aw-p-flight-overdrive .aw-fo-val[data-tone="burning"],
.aw-p-flight-overdrive .aw-fo-val[data-tone="cool"] {
  color: #7ef2b4;
}
.aw-p-flight-overdrive .aw-fo-val[data-tone="warm"] {
  color: #ffd479;
}
.aw-p-flight-overdrive .aw-fo-val[data-tone="low"],
.aw-p-flight-overdrive .aw-fo-val[data-tone="hot"],
.aw-p-flight-overdrive .aw-fo-val[data-tone="overheat"] {
  color: #ff9e9e;
}
.aw-p-flight-overdrive .aw-fo-track {
  position: relative;
  height: 0.44em;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.16);
  border: 1px solid rgb(255 255 255 / 0.22);
  overflow: hidden;
}
.aw-p-flight-overdrive .aw-fo-fill {
  position: absolute;
  inset: 0;
  width: 100%;
  transform-origin: left center;
  transform: scaleX(0);
  transition: transform 0.08s linear;
  will-change: transform;
}
.aw-p-flight-overdrive .aw-fo-fill--energy {
  background: #7ce6ff;
}
.aw-p-flight-overdrive .aw-fo-fill--energy[data-state="burning"] {
  background: #7ef2b4;
}
.aw-p-flight-overdrive .aw-fo-fill--energy[data-state="low"] {
  background: #ff9e9e;
}
.aw-p-flight-overdrive .aw-fo-fill--heat {
  background: #7ce6ff;
}
.aw-p-flight-overdrive .aw-fo-fill--heat[data-severity="warm"] {
  background: #ffd479;
}
.aw-p-flight-overdrive .aw-fo-fill--heat[data-severity="hot"],
.aw-p-flight-overdrive .aw-fo-fill--heat[data-severity="overheat"] {
  background: #ff9e9e;
}
.aw-p-flight-overdrive .aw-fo-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.55em;
  margin-top: 0.5em;
}
.aw-p-flight-overdrive .aw-fo-maneuver {
  font-size: 0.72em;
  font-weight: 700;
  letter-spacing: 0.04em;
  padding: 0.18em 0.52em;
  border-radius: 999px;
  border: 1px solid rgb(138 206 255 / 0.34);
  background: #142033;
  color: #f3f7ff;
  white-space: nowrap;
}
.aw-p-flight-overdrive .aw-fo-maneuver[data-active="true"] {
  background: #7ce6ff;
  color: #081420;
  border-color: #7ce6ff;
}
.aw-p-flight-overdrive .aw-fo-combo-wrap {
  display: flex;
  align-items: center;
  gap: 0.42em;
}
.aw-p-flight-overdrive .aw-fo-combo-wrap[hidden] {
  display: none;
}
.aw-p-flight-overdrive .aw-fo-combo-mult {
  font-size: 0.8em;
  font-weight: 800;
  padding: 0.14em 0.48em;
  border-radius: 999px;
  background: #ffd479;
  color: #081420;
  white-space: nowrap;
}
.aw-p-flight-overdrive .aw-fo-combo-score {
  font-size: 0.78em;
  font-weight: 700;
  color: #f3f7ff;
  white-space: nowrap;
}
.aw-p-flight-overdrive .aw-fo-combo-bar {
  position: relative;
  height: 0.24em;
  margin-top: 0.34em;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.14);
  overflow: hidden;
}
.aw-p-flight-overdrive .aw-fo-combo-bar[hidden] {
  display: none;
}
.aw-p-flight-overdrive .aw-fo-combo-fill {
  position: absolute;
  inset: 0;
  width: 100%;
  background: #ffd479;
  transform-origin: left center;
  transform: scaleX(0);
  transition: transform 0.08s linear;
  will-change: transform;
}
.aw-p-flight-overdrive .aw-fo-sub {
  margin-top: 0.26em;
  font-size: 0.72em;
  color: #c6d4e8;
  display: flex;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-p-flight-overdrive .aw-fo-sub[hidden] {
  display: none;
}
.aw-p-flight-overdrive .aw-fo-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.aw-panel.aw-p-flight-overdrive[data-reduced-motion="true"] .aw-fo-fill,
.aw-panel.aw-p-flight-overdrive[data-reduced-motion="true"] .aw-fo-combo-fill {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-flight-overdrive .aw-fo-fill,
  .aw-p-flight-overdrive .aw-fo-combo-fill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-flight-overdrive {
    forced-color-adjust: auto;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    box-shadow: none;
  }
  .aw-p-flight-overdrive .aw-fo-mach,
  .aw-p-flight-overdrive .aw-fo-speed,
  .aw-p-flight-overdrive .aw-fo-label,
  .aw-p-flight-overdrive .aw-fo-val,
  .aw-p-flight-overdrive .aw-fo-combo-score,
  .aw-p-flight-overdrive .aw-fo-sub {
    color: CanvasText;
  }
  .aw-p-flight-overdrive .aw-fo-track,
  .aw-p-flight-overdrive .aw-fo-combo-bar {
    background: Canvas;
    border: 1px solid CanvasText;
  }
  .aw-p-flight-overdrive .aw-fo-fill,
  .aw-p-flight-overdrive .aw-fo-combo-fill {
    forced-color-adjust: none;
    background: Highlight;
  }
  .aw-p-flight-overdrive .aw-fo-maneuver {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-p-flight-overdrive .aw-fo-maneuver[data-active="true"],
  .aw-p-flight-overdrive .aw-fo-combo-mult {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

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
  style.setAttribute('data-aw-style', 'flight-overdrive');
  style.textContent = FLIGHT_OVERDRIVE_CSS;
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

const panel: Panel = {
  id: 'flight-overdrive',
  area: 'bottom-right',
  order: 2,
  mount({ el }) {
    const doc = el.ownerDocument ?? document;
    el.hidden = true;

    let destroyed = false;
    let built = false;
    let headStyleOwned = false;
    let styleEl: HTMLStyleElement | null = null;
    let machEl: HTMLElement | null = null;
    let speedEl: HTMLElement | null = null;
    let energyValEl: HTMLElement | null = null;
    let energyTrackEl: HTMLElement | null = null;
    let energyFillEl: HTMLElement | null = null;
    let heatValEl: HTMLElement | null = null;
    let heatTrackEl: HTMLElement | null = null;
    let heatFillEl: HTMLElement | null = null;
    let maneuverEl: HTMLElement | null = null;
    let comboWrapEl: HTMLElement | null = null;
    let comboMultEl: HTMLElement | null = null;
    let comboScoreEl: HTMLElement | null = null;
    let comboBarEl: HTMLElement | null = null;
    let comboFillEl: HTMLElement | null = null;
    let subEl: HTMLElement | null = null;
    let eventEl: HTMLElement | null = null;
    let bestEl: HTMLElement | null = null;
    let liveEl: HTMLElement | null = null;

    let lastEnergyTransform = '';
    let lastHeatTransform = '';
    let lastComboTransform = '';
    let lastAnnounceKey = '';

    const ensureDom = (): void => {
      if (built || destroyed) return;
      built = true;

      if (acquireHeadStyle(doc)) {
        headStyleOwned = true;
      } else {
        styleEl = h('style', {}, FLIGHT_OVERDRIVE_CSS);
      }
      machEl = h('span', { class: 'aw-fo-mach', 'data-regime': 'subsonic' }, 'M 0.00');
      speedEl = h('span', { class: 'aw-fo-speed' }, 'SHIP · 0 m/s · 1.0 G');
      const head = h('div', { class: 'aw-fo-head' }, machEl, speedEl);

      energyValEl = h('span', { class: 'aw-fo-val', 'data-tone': 'ready' }, '100% READY');
      energyFillEl = h('div', {
        class: 'aw-fo-fill aw-fo-fill--energy',
        'data-state': 'ready',
      });
      energyTrackEl = h(
        'div',
        {
          class: 'aw-fo-track',
          role: 'meter',
          'aria-label': 'Boost capacitor',
          'aria-valuemin': '0',
          'aria-valuemax': '100',
          'aria-valuenow': '100',
          'aria-valuetext': '100% READY',
        },
        energyFillEl,
      );
      const energyRow = h(
        'div',
        { class: 'aw-fo-meter-row' },
        h(
          'div',
          { class: 'aw-fo-meter-meta' },
          h('span', { class: 'aw-fo-label' }, 'Capacitor'),
          energyValEl,
        ),
        energyTrackEl,
      );

      heatValEl = h('span', { class: 'aw-fo-val', 'data-tone': 'cool' }, '0% COOL');
      heatFillEl = h('div', {
        class: 'aw-fo-fill aw-fo-fill--heat',
        'data-severity': 'cool',
      });
      heatTrackEl = h(
        'div',
        {
          class: 'aw-fo-track',
          role: 'meter',
          'aria-label': 'Thermal load',
          'aria-valuemin': '0',
          'aria-valuemax': '100',
          'aria-valuenow': '0',
          'aria-valuetext': '0% COOL',
        },
        heatFillEl,
      );
      const heatRow = h(
        'div',
        { class: 'aw-fo-meter-row' },
        h(
          'div',
          { class: 'aw-fo-meter-meta' },
          h('span', { class: 'aw-fo-label' }, 'Thermal'),
          heatValEl,
        ),
        heatTrackEl,
      );

      const meters = h('div', { class: 'aw-fo-meters' }, energyRow, heatRow);

      maneuverEl = h('span', { class: 'aw-fo-maneuver', 'data-active': 'false' }, 'STABLE');
      comboMultEl = h('span', { class: 'aw-fo-combo-mult' }, '1x');
      comboScoreEl = h('span', { class: 'aw-fo-combo-score' }, '0');
      comboWrapEl = h('div', { class: 'aw-fo-combo-wrap', hidden: '' }, comboMultEl, comboScoreEl);
      const foot = h('div', { class: 'aw-fo-foot' }, maneuverEl, comboWrapEl);

      comboFillEl = h('div', { class: 'aw-fo-combo-fill' });
      comboBarEl = h('div', { class: 'aw-fo-combo-bar', hidden: '' }, comboFillEl);

      eventEl = h('span', {}, '');
      bestEl = h('span', {}, '');
      subEl = h('div', { class: 'aw-fo-sub', hidden: '' }, eventEl, bestEl);

      liveEl = h('div', { class: 'aw-fo-live', 'aria-live': 'polite', 'aria-atomic': 'true' });

      el.setAttribute('aria-label', 'Flight overdrive and maneuver telemetry');
      if (styleEl) {
        el.append(styleEl, head, meters, foot, comboBarEl, subEl, liveEl);
      } else {
        el.append(head, meters, foot, comboBarEl, subEl, liveEl);
      }
    };

    const applySnapshot = (detail: NormalizedFlightOverdriveDetail): void => {
      if (destroyed) return;
      if (!detail.active || !detail.visible) {
        el.hidden = true;
        return;
      }

      ensureDom();
      el.hidden = false;

      setAttr(el, 'data-overdrive', String(detail.overdriveTier));
      setAttr(el, 'data-overheated', String(detail.overheated));
      setAttr(el, 'data-reduced-motion', String(detail.reducedMotion));

      const mach = formatMachBadge(detail.machRatio, detail.overdriveTier);
      const speedLine = formatSpeedLine(detail.speedMps, detail.gLoad, detail.tier);
      const cap = formatCapacitorStatus(detail.energy, detail.boostEffective);
      const therm = formatThermalStatus(detail.heat, detail.overheated, detail.ventProgress);
      const maneuverLabel = formatManeuverStatus(
        detail.activeManeuver,
        detail.evadeActive,
        detail.canyonSkimming,
      );
      const maneuverActive = detail.activeManeuver !== 'none' || detail.canyonSkimming;

      if (machEl) {
        setText(machEl, mach.text);
        setAttr(machEl, 'data-regime', mach.regime);
      }
      if (speedEl) {
        setText(speedEl, speedLine);
      }

      if (energyValEl) {
        setText(energyValEl, cap.label);
        setAttr(energyValEl, 'data-tone', cap.state);
      }
      if (energyTrackEl) {
        setAttr(energyTrackEl, 'aria-valuenow', String(cap.pct));
        setAttr(energyTrackEl, 'aria-valuetext', cap.label);
      }
      if (energyFillEl) {
        setAttr(energyFillEl, 'data-state', cap.state);
        const t = `scaleX(${Number(detail.energy.toFixed(3))})`;
        if (t !== lastEnergyTransform) {
          energyFillEl.style.transform = t;
          lastEnergyTransform = t;
        }
      }

      if (heatValEl) {
        setText(heatValEl, therm.label);
        setAttr(heatValEl, 'data-tone', therm.severity);
      }
      if (heatTrackEl) {
        setAttr(heatTrackEl, 'aria-valuenow', String(therm.pct));
        setAttr(heatTrackEl, 'aria-valuetext', therm.label);
      }
      if (heatFillEl) {
        setAttr(heatFillEl, 'data-severity', therm.severity);
        const t = `scaleX(${Number(detail.heat.toFixed(3))})`;
        if (t !== lastHeatTransform) {
          heatFillEl.style.transform = t;
          lastHeatTransform = t;
        }
      }

      if (maneuverEl) {
        setText(maneuverEl, maneuverLabel);
        setAttr(maneuverEl, 'data-active', String(maneuverActive));
      }

      const showCombo =
        detail.comboMultiplier > 1 || detail.comboScore > 0 || detail.comboTimerFrac > 0;
      if (comboWrapEl) {
        comboWrapEl.hidden = !showCombo;
      }
      if (comboMultEl) {
        setText(comboMultEl, `${detail.comboMultiplier}x`);
      }
      if (comboScoreEl) {
        setText(comboScoreEl, formatScoreNumber(detail.comboScore));
      }
      if (comboBarEl) {
        comboBarEl.hidden = !(showCombo && detail.comboTimerFrac > 0);
      }
      if (comboFillEl) {
        const t = `scaleX(${Number(detail.comboTimerFrac.toFixed(3))})`;
        if (t !== lastComboTransform) {
          comboFillEl.style.transform = t;
          lastComboTransform = t;
        }
      }

      const eventLabel = formatComboEventLabel(detail.lastComboEvent);
      const hasBest = detail.bestScore > 0;
      if (subEl) {
        subEl.hidden = !(eventLabel.length > 0 || hasBest);
      }
      if (eventEl) {
        setText(eventEl, eventLabel);
      }
      if (bestEl) {
        setText(bestEl, hasBest ? `BEST ${formatScoreNumber(detail.bestScore)}` : '');
      }

      // Announce strictly on discrete state transitions (never spam every 60 Hz frame).
      const announceKey = `${detail.overheated ? 'oh' : 'ok'}:${mach.regime}:${detail.activeManeuver}:${detail.comboMultiplier}`;
      if (liveEl && announceKey !== lastAnnounceKey) {
        lastAnnounceKey = announceKey;
        const parts: string[] = [];
        if (detail.overheated) {
          parts.push('Thermal overheat venting');
        } else {
          parts.push(mach.text);
        }
        if (detail.activeManeuver !== 'none') {
          parts.push(maneuverLabel);
        }
        if (detail.comboMultiplier > 1) {
          parts.push(`Combo ${detail.comboMultiplier}x`);
        }
        setText(liveEl, parts.join(', '));
      }
    };

    const onOverdriveEvent = (ev: Event): void => {
      if (destroyed || !ev || typeof ev !== 'object') return;
      const custom = ev as CustomEvent<unknown>;
      const detail = normalizeFlightOverdriveDetail(custom.detail);
      if (!detail) return;
      applySnapshot(detail);
    };

    try {
      doc.addEventListener(FLIGHT_OVERDRIVE_EVENT, onOverdriveEvent);
    } catch {
      // Isolate minimal host documents without event listener support.
    }
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(FLIGHT_OVERDRIVE_READY_EVENT));
      }
    } catch {
      // Isolate replay listener failures on minimal hosts.
    }

    return {
      render() {},
      destroy() {
        if (destroyed) return;
        destroyed = true;
        built = false;
        lastEnergyTransform = '';
        lastHeatTransform = '';
        lastComboTransform = '';
        lastAnnounceKey = '';
        try {
          doc.removeEventListener(FLIGHT_OVERDRIVE_EVENT, onOverdriveEvent);
        } catch {
          // Ignore teardown errors on minimal host documents.
        }
        if (headStyleOwned) {
          headStyleOwned = false;
          releaseHeadStyle(doc);
        }
        styleEl?.remove();
        el.replaceChildren();
        el.removeAttribute('data-overdrive');
        el.removeAttribute('data-overheated');
        el.removeAttribute('data-reduced-motion');
        el.removeAttribute('aria-label');
        el.hidden = true;
        styleEl = null;
        machEl = null;
        speedEl = null;
        energyValEl = null;
        energyTrackEl = null;
        energyFillEl = null;
        heatValEl = null;
        heatTrackEl = null;
        heatFillEl = null;
        maneuverEl = null;
        comboWrapEl = null;
        comboMultEl = null;
        comboScoreEl = null;
        comboBarEl = null;
        comboFillEl = null;
        subEl = null;
        eventEl = null;
        bestEl = null;
        liveEl = null;
      },
    };
  },
};

export default panel;
