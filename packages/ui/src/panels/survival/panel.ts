// Dormant Wave M5-A Exploration Vitals & Hazard HUD (`?flags=survival`, #1330).
// Strictly hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `SURVIVAL_HUD_EVENT`. Zero `@arcward/sim` imports.
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import {
  formatSurvivalAlertLabel,
  formatSurvivalStatBadge,
  normalizeSurvivalHudDetail,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
  type SurvivalActionDetail,
  type SurvivalActionKind,
  type SurvivalHazardFlags,
  type SurvivalHudDetail,
} from './types.ts';

const STYLE_ID = 'aw-survival-style';

export const SURVIVAL_HUD_CSS = `
.aw-panel.aw-p-survival {
  min-width: 17em;
  max-width: min(22.5em, calc(100vw - 24px));
  max-width: min(22.5em, calc(100dvw - 24px));
  padding: 0.62em 0.8em;
  border-radius: var(--aw-radius, 0.8em);
  background: var(--aw-bg, rgb(10 15 26 / var(--aw-bg-alpha, 0.86)));
  background-color: var(--aw-bg, rgb(10 15 26 / var(--aw-bg-alpha, 0.86)));
  color: var(--aw-text, #f4f7fc);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.26));
}
.aw-panel.aw-p-survival[hidden],
html.aw-clean .aw-panel.aw-p-survival,
body.aw-clean .aw-panel.aw-p-survival,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-survival,
.aw-ui.aw-clean .aw-panel.aw-p-survival,
.aw-clean .aw-panel.aw-p-survival {
  display: none;
}
.aw-survival-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
}
.aw-survival-title {
  font-size: 0.88em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-survival-badges {
  display: flex;
  align-items: center;
  gap: 0.32em;
}
.aw-survival-alert {
  padding: 0.12em 0.48em;
  border-radius: 999px;
  font-size: 0.72em;
  font-weight: 700;
  border: 1px solid #485b7a;
  background: #141a28;
  color: #86e0a2;
}
.aw-survival-alert[data-alert="advisory"] {
  background: #232a18;
  color: #fde68a;
  border-color: #eab308;
}
.aw-survival-alert[data-alert="warning"] {
  background: #332312;
  color: #ffd089;
  border-color: #f59e0b;
}
.aw-survival-alert[data-alert="critical"] {
  background: #3d1820;
  color: #ffd4d4;
  border-color: #f87171;
}
.aw-survival-shelter {
  font-size: 0.72em;
  font-weight: 600;
  color: #bfe6ff;
}
.aw-survival-env {
  margin-top: 0.22em;
  font-size: 0.75em;
  font-variant-numeric: tabular-nums;
  color: #cbd7ea;
}
.aw-survival-meters {
  display: flex;
  flex-direction: column;
  gap: 0.26em;
  margin-top: 0.42em;
}
.aw-survival-meter-row {
  display: grid;
  grid-template-columns: 4.1em 1fr 2.4em 2.7em;
  align-items: center;
  gap: 0.4em;
  font-size: 0.78em;
  font-variant-numeric: tabular-nums;
}
.aw-survival-meter-row[hidden] {
  display: none;
}
.aw-survival-meter-label {
  color: #dbe7f5;
  font-weight: 600;
}
.aw-survival-bar {
  height: 0.42em;
  border-radius: 999px;
  background: #1c2538;
  border: 1px solid #3c4d6b;
  overflow: hidden;
}
.aw-survival-fill {
  height: 100%;
  width: 100%;
  background: #7fe3a8;
  border-radius: 999px;
}
.aw-survival-fill[data-tier="LOW"] {
  background: #ffc872;
}
.aw-survival-fill[data-tier="CRIT"] {
  background: #ff8f8f;
}
.aw-survival-pct {
  text-align: right;
  color: #f4f7fc;
}
.aw-survival-tier {
  text-align: center;
  font-size: 0.85em;
  font-weight: 700;
  color: #86e0a2;
}
.aw-survival-tier[data-tier="LOW"] {
  color: #ffd089;
}
.aw-survival-tier[data-tier="CRIT"] {
  color: #ffb8b8;
}
.aw-survival-hazards {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3em;
  margin-top: 0.38em;
}
.aw-survival-hazards[hidden] {
  display: none;
}
.aw-survival-hazard-chip {
  padding: 0.1em 0.44em;
  border-radius: 0.35em;
  background: #3d1820;
  border: 1px solid #f87171;
  color: #ffe2e2;
  font-size: 0.72em;
  font-weight: 700;
}
.aw-survival-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.34em;
  margin-top: 0.44em;
}
.aw-ui button.aw-survival-btn,
button.aw-survival-btn {
  padding: 0.24em 0.58em;
  border-radius: 0.42em;
  border: 1px solid #596c8c;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-survival-btn:hover:not(:disabled),
button.aw-survival-btn:hover:not(:disabled) {
  background: #1f2a40;
  background-color: #1f2a40;
  border-color: #93e5ff;
}
.aw-ui button.aw-survival-btn:disabled,
button.aw-survival-btn:disabled {
  background: #1d2433;
  background-color: #1d2433;
  color: #9ba8bf;
  border-color: #3a4559;
  cursor: not-allowed;
}
.aw-ui button.aw-survival-respawn,
button.aw-survival-respawn {
  padding: 0.26em 0.68em;
  border-radius: 0.42em;
  border: 1px solid #ffd28a;
  background: #f0b65a;
  background-color: #f0b65a;
  color: #0b111c;
  font-size: 0.76em;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-survival-respawn[hidden],
button.aw-survival-respawn[hidden] {
  display: none;
}
.aw-ui button.aw-survival-respawn:hover:not(:disabled),
button.aw-survival-respawn:hover:not(:disabled) {
  background: #ffc872;
  background-color: #ffc872;
}
.aw-ui button.aw-survival-btn:focus-visible,
.aw-ui button.aw-survival-respawn:focus-visible,
button.aw-survival-btn:focus-visible,
button.aw-survival-respawn:focus-visible {
  outline: 2px solid #93e5ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-panel.aw-p-survival,
  .aw-survival-fill,
  .aw-ui button.aw-survival-btn,
  .aw-ui button.aw-survival-respawn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-survival,
  .aw-survival-alert,
  .aw-survival-alert[data-alert="advisory"],
  .aw-survival-alert[data-alert="warning"],
  .aw-survival-alert[data-alert="critical"] {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-survival-hazard-chip {
    forced-color-adjust: auto;
    border: 1px solid Highlight;
  }
  .aw-survival-fill {
    background: Highlight;
    forced-color-adjust: none;
  }
  .aw-ui button.aw-survival-btn,
  .aw-ui button.aw-survival-btn:hover:not(:disabled),
  button.aw-survival-btn,
  button.aw-survival-btn:hover:not(:disabled),
  .aw-ui button.aw-survival-respawn,
  .aw-ui button.aw-survival-respawn:hover:not(:disabled),
  button.aw-survival-respawn,
  button.aw-survival-respawn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
  }
  .aw-ui button.aw-survival-btn:hover:not(:disabled),
  button.aw-survival-btn:hover:not(:disabled),
  .aw-ui button.aw-survival-respawn:hover:not(:disabled),
  button.aw-survival-respawn:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ui button.aw-survival-btn:disabled,
  button.aw-survival-btn:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border: 2px solid GrayText;
  }
  .aw-ui button.aw-survival-btn:focus-visible,
  .aw-ui button.aw-survival-respawn:focus-visible,
  button.aw-survival-btn:focus-visible,
  button.aw-survival-respawn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const CSS = SURVIVAL_HUD_CSS;

interface MeterRowDom {
  readonly row: HTMLElement;
  readonly fill: HTMLElement;
  readonly pct: HTMLElement;
  readonly tier: HTMLElement;
}

const styleRefs = new WeakMap<Document, { style: HTMLStyleElement; refs: number }>();

function acquireHeadStyle(doc: Document): boolean {
  if (!doc || typeof doc.createElement !== 'function') return false;
  const host = doc.head ?? doc.documentElement;
  if (!host) return false;
  const existing = styleRefs.get(doc);
  if (existing) {
    existing.refs += 1;
    if (!existing.style.isConnected) {
      host.appendChild(existing.style);
    }
    return true;
  }
  const byId =
    typeof doc.getElementById === 'function'
      ? (doc.getElementById(STYLE_ID) as HTMLStyleElement | null)
      : null;
  if (byId) {
    styleRefs.set(doc, { style: byId, refs: 1 });
    return true;
  }
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  host.appendChild(style);
  styleRefs.set(doc, { style, refs: 1 });
  return true;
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

const HAZARD_LABELS: ReadonlyArray<readonly [keyof SurvivalHazardFlags, string]> = [
  ['dehydrated', 'Thirsty'],
  ['hungry', 'Hungry'],
  ['chilled', 'Chilled'],
  ['hypoxia', 'Thin Air'],
  ['overheated', 'Overheated'],
  ['fallImpact', 'Fall Shock'],
  ['incapacitated', 'Incapacitated'],
];

export interface SurvivalPanelHandle extends PanelInstance {
  readonly applySnapshot: (detail: SurvivalHudDetail) => void;
}

/**
 * Mount the dormant Wave M5-A Exploration Vitals & Hazard HUD inside `host`.
 * Zero DOM nodes and zero `<style>` injection until `SURVIVAL_HUD_EVENT` sets `active: true`.
 */
export function mountSurvivalPanel(host: HTMLElement): SurvivalPanelHandle {
  const doc = host.ownerDocument ?? document;
  host.hidden = true;
  host.replaceChildren();

  let built = false;
  let headStyleOwned = false;
  let destroyed = false;
  let lastAnnouncedAlert = '';
  let lastHazardKey = '';

  let alertEl: HTMLElement | null = null;
  let shelterEl: HTMLElement | null = null;
  let envEl: HTMLElement | null = null;
  let hazardsEl: HTMLElement | null = null;
  let drinkBtn: HTMLButtonElement | null = null;
  let eatBtn: HTMLButtonElement | null = null;
  let restBtn: HTMLButtonElement | null = null;
  let respawnBtn: HTMLButtonElement | null = null;
  let liveEl: HTMLElement | null = null;

  let hydrationMeter: MeterRowDom | null = null;
  let nutritionMeter: MeterRowDom | null = null;
  let warmthMeter: MeterRowDom | null = null;
  let airMeter: MeterRowDom | null = null;
  let healthMeter: MeterRowDom | null = null;

  function emitAction(action: SurvivalActionKind): void {
    if (destroyed) return;
    const detail: SurvivalActionDetail = { action };
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(SURVIVAL_ACTION_EVENT, { detail }));
      }
    } catch {
      // Isolate throwing host listeners so survival action buttons remain responsive.
    }
  }

  function createMeterRow(label: string): MeterRowDom {
    const fill = h('div', { class: 'aw-survival-fill', 'data-tier': 'OK' });
    const pct = h('span', { class: 'aw-survival-pct' }, '100%');
    const tier = h('span', { class: 'aw-survival-tier', 'data-tier': 'OK' }, 'OK');
    const row = h(
      'div',
      { class: 'aw-survival-meter-row' },
      h('span', { class: 'aw-survival-meter-label' }, label),
      h('div', { class: 'aw-survival-bar' }, fill),
      pct,
      tier,
    );
    return { row, fill, pct, tier };
  }

  function updateMeter(meter: MeterRowDom | null, value: number, visible = true): void {
    if (!meter) return;
    meter.row.hidden = !visible;
    if (!visible) return;
    const pctNum = Math.round(value);
    const badge = formatSurvivalStatBadge(value);
    meter.fill.style.width = `${pctNum}%`;
    setAttr(meter.fill, 'data-tier', badge);
    setText(meter.pct, `${pctNum}%`);
    setAttr(meter.tier, 'data-tier', badge);
    setText(meter.tier, badge);
  }

  function buildDom(): void {
    if (built) return;
    built = true;
    headStyleOwned = acquireHeadStyle(doc);

    alertEl = h('span', { class: 'aw-survival-alert', 'data-alert': 'nominal' }, 'Nominal');
    shelterEl = h('span', { class: 'aw-survival-shelter' }, 'Open Air');
    const head = h(
      'div',
      { class: 'aw-survival-head' },
      h('span', { class: 'aw-survival-title' }, 'Exploration Vitals'),
      h('div', { class: 'aw-survival-badges' }, shelterEl, alertEl),
    );
    envEl = h('div', { class: 'aw-survival-env' }, '18°C · Air 100%');

    hydrationMeter = createMeterRow('Water');
    nutritionMeter = createMeterRow('Food');
    warmthMeter = createMeterRow('Warmth');
    airMeter = createMeterRow('Air');
    healthMeter = createMeterRow('Health');
    const meters = h(
      'div',
      { class: 'aw-survival-meters' },
      hydrationMeter.row,
      nutritionMeter.row,
      warmthMeter.row,
      airMeter.row,
      healthMeter.row,
    );

    hazardsEl = h('div', { class: 'aw-survival-hazards', hidden: true });

    drinkBtn = h(
      'button',
      { type: 'button', class: 'aw-survival-btn', 'data-action': 'drink' },
      'Drink',
    ) as HTMLButtonElement;
    drinkBtn.addEventListener('click', () => emitAction('drink'));

    eatBtn = h(
      'button',
      { type: 'button', class: 'aw-survival-btn', 'data-action': 'eat' },
      'Eat',
    ) as HTMLButtonElement;
    eatBtn.addEventListener('click', () => emitAction('eat'));

    restBtn = h(
      'button',
      { type: 'button', class: 'aw-survival-btn', 'data-action': 'rest-warm' },
      'Rest',
    ) as HTMLButtonElement;
    restBtn.addEventListener('click', () => emitAction('rest-warm'));

    respawnBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-survival-respawn',
        'data-action': 'respawn',
        hidden: true,
      },
      'Respawn at Shelter',
    ) as HTMLButtonElement;
    respawnBtn.addEventListener('click', () => emitAction('respawn'));

    const actionsRow = h(
      'div',
      { class: 'aw-survival-actions' },
      drinkBtn,
      eatBtn,
      restBtn,
      respawnBtn,
    );

    liveEl = h('div', { class: 'aw-sr-only', 'aria-live': 'polite' }, '');

    host.append(head, envEl, meters, hazardsEl, actionsRow, liveEl);
  }

  function applySnapshot(rawDetail: SurvivalHudDetail): void {
    if (destroyed) return;
    const detail = normalizeSurvivalHudDetail(rawDetail);
    if (!detail) return;
    if (!detail.active || detail.visible === false) {
      host.hidden = true;
      return;
    }
    buildDom();
    host.hidden = false;

    if (alertEl) {
      setAttr(alertEl, 'data-alert', detail.alert);
      setText(alertEl, formatSurvivalAlertLabel(detail.alert));
    }
    if (shelterEl) {
      setText(
        shelterEl,
        detail.pressurized ? 'Pressurized' : detail.sheltered ? 'Sheltered' : 'Open Air',
      );
    }
    if (envEl) {
      const airPct = Math.round(detail.airDensity * 100);
      const dampLabel = detail.wetness >= 0.4 ? ' · Wet' : detail.wetness >= 0.15 ? ' · Damp' : '';
      const tempC = Math.round(detail.ambientTempC) || 0;
      setText(envEl, `${tempC}°C · Air ${airPct}%${dampLabel}`);
    }

    updateMeter(hydrationMeter, detail.hydration);
    updateMeter(nutritionMeter, detail.nutrition);
    updateMeter(warmthMeter, detail.warmth);
    updateMeter(airMeter, detail.air);
    updateMeter(
      healthMeter,
      detail.health,
      detail.health < 99.5 || detail.needsRespawn || detail.hazards.incapacitated,
    );

    const activeHazards: string[] = [];
    for (const [key, label] of HAZARD_LABELS) {
      if (detail.hazards[key]) activeHazards.push(label);
    }
    const nextHazardKey = activeHazards.join(',');
    if (hazardsEl && nextHazardKey !== lastHazardKey) {
      lastHazardKey = nextHazardKey;
      if (activeHazards.length === 0) {
        hazardsEl.hidden = true;
        hazardsEl.replaceChildren();
      } else {
        hazardsEl.hidden = false;
        hazardsEl.replaceChildren(
          ...activeHazards.map((lbl) => h('span', { class: 'aw-survival-hazard-chip' }, lbl)),
        );
      }
    }

    const down = detail.needsRespawn || detail.hazards.incapacitated;
    if (drinkBtn) drinkBtn.disabled = down || detail.hydration >= 99.5;
    if (eatBtn) eatBtn.disabled = down || detail.nutrition >= 99.5;
    if (restBtn) restBtn.disabled = down;
    if (respawnBtn) respawnBtn.hidden = !down;

    const announceKey = `${detail.alert}:${down}:${nextHazardKey}`;
    if (liveEl && announceKey !== lastAnnouncedAlert) {
      lastAnnouncedAlert = announceKey;
      if (down) {
        setText(liveEl, 'Critical condition: respawn at last shelter available.');
      } else if (detail.alert !== 'nominal') {
        setText(
          liveEl,
          `${formatSurvivalAlertLabel(detail.alert)} vitals${activeHazards.length > 0 ? `: ${activeHazards.join(', ')}` : ''}`,
        );
      }
    }
  }

  function onSurvivalEvent(ev: Event): void {
    if (destroyed || !ev || typeof ev !== 'object') return;
    const clean = normalizeSurvivalHudDetail((ev as CustomEvent).detail);
    if (!clean) return;
    applySnapshot(clean);
  }

  try {
    doc.addEventListener(SURVIVAL_HUD_EVENT, onSurvivalEvent);
  } catch {
    // Isolate minimal host documents without event listener support.
  }
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(SURVIVAL_READY_EVENT));
    }
  } catch {
    // Isolate throwing replay listeners on mount.
  }

  return {
    applySnapshot,
    render() {
      // Strictly dormant: zero per-frame DOM updates (event-driven only).
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      built = false;
      lastAnnouncedAlert = '';
      lastHazardKey = '';
      try {
        doc.removeEventListener(SURVIVAL_HUD_EVENT, onSurvivalEvent);
      } catch {
        // Ignore teardown errors on minimal host documents.
      }
      if (headStyleOwned) {
        headStyleOwned = false;
        releaseHeadStyle(doc);
      }
      host.replaceChildren();
      host.hidden = true;
      alertEl = null;
      shelterEl = null;
      envEl = null;
      hazardsEl = null;
      drinkBtn = null;
      eatBtn = null;
      restBtn = null;
      respawnBtn = null;
      liveEl = null;
      hydrationMeter = null;
      nutritionMeter = null;
      warmthMeter = null;
      airMeter = null;
      healthMeter = null;
    },
  };
}

const panel: Panel = {
  id: 'survival',
  area: 'bottom-left',
  order: 66,
  mount({ el }) {
    return mountSurvivalPanel(el);
  },
};

export default panel;
