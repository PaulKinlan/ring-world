// Dormant Wave M5-C Gear Progression & Station Repair HUD panel (?flags=survival, #1439).
// Starts hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `GEAR_HUD_EVENT`. Zero `style.ts` edits.
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance, UiApi } from '../../types.ts';
import {
  formatGearPillLabel,
  GEAR_ACTION_EVENT,
  GEAR_HUD_EVENT,
  GEAR_READY_EVENT,
  type GearActionDetail,
  type GearHudDetail,
  isLightRelayRepaired,
  MAX_DEPLOYED_BEACONS,
  type NormalizedGearHudDetail,
  normalizeGearHudDetail,
  type SuitGearTier,
  type SurveyLensId,
  UI_GEAR_LENSES,
  UI_GEAR_SUITS,
  UI_VISIBLE_LIGHT_RELAYS,
} from './types.ts';

const STYLE_ID = 'aw-gear-style';

export const GEAR_HUD_CSS = `
.aw-panel.aw-p-gear {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-gear[hidden],
html.aw-clean .aw-panel.aw-p-gear,
body.aw-clean .aw-panel.aw-p-gear,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-gear,
.aw-ui.aw-clean .aw-panel.aw-p-gear,
.aw-clean .aw-panel.aw-p-gear {
  display: none;
}
.aw-ui button.aw-gear-open,
button.aw-gear-open {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  padding: 0.42em 0.78em;
  border-radius: 999px;
  border: 1px solid #93e5ff;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.84em;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-gear-open:hover:not(:disabled),
button.aw-gear-open:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #baefff;
}
dialog.aw-gear-dialog {
  width: min(44rem, calc(100vw - 2rem));
  width: min(44rem, calc(100dvw - 2rem));
  max-height: calc(100dvh - 2.5rem);
  margin: auto;
  padding: 1rem 1.15rem;
  border-radius: 0.85em;
  border: 1px solid #75b4de;
  background: #0e1420;
  color: #f4f7fc;
  box-shadow: 0 22px 48px rgb(0 0 0 / 0.72);
  overflow-y: auto;
  font-size: calc(0.84rem * clamp(0.75, var(--aw-scale, 1), 2));
}
dialog.aw-gear-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-gear-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}
.aw-gear-title {
  margin: 0;
  font-size: 1.08em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-gear-sub {
  margin: 0.25rem 0 0.7rem;
  font-size: 0.84em;
  color: #cbd7ea;
}
.aw-gear-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr));
  gap: 0.42rem;
  margin-bottom: 0.75rem;
}
.aw-gear-stat {
  padding: 0.45rem 0.6rem;
  border-radius: 0.5em;
  border: 1px solid #354768;
  background: #131b2b;
}
.aw-gear-stat-k {
  display: block;
  font-size: 0.72em;
  color: #cbd7ea;
}
.aw-gear-stat-v {
  display: block;
  margin-top: 0.14rem;
  font-size: 0.88em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-gear-sec-title {
  margin: 0.75rem 0 0.4rem;
  font-size: 0.84em;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: #bae6fd;
}
.aw-gear-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
  gap: 0.45rem;
}
.aw-gear-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 0.42rem;
  padding: 0.55rem 0.65rem;
  border-radius: 0.55em;
  border: 1px solid #3d5174;
  background: #131b2b;
}
.aw-gear-card-name {
  font-size: 0.88em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-gear-card-meta {
  font-size: 0.76em;
  color: #cbd7ea;
  line-height: 1.3;
}
.aw-ui button.aw-gear-close,
.aw-ui button.aw-gear-btn,
.aw-ui button.aw-gear-relay,
button.aw-gear-close,
button.aw-gear-btn,
button.aw-gear-relay {
  padding: 0.38em 0.68em;
  border-radius: 0.45em;
  border: 1px solid #7292c0;
  background: #1a2438;
  background-color: #1a2438;
  color: #f4f7fc;
  font-size: 0.8em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-gear-btn[aria-pressed="true"],
.aw-ui button.aw-gear-relay[aria-pressed="true"],
button.aw-gear-btn[aria-pressed="true"],
button.aw-gear-relay[aria-pressed="true"] {
  border-color: #8ce3ff;
  background: #16425b;
  background-color: #16425b;
  color: #f8fcff;
}
.aw-ui button.aw-gear-btn:disabled,
.aw-ui button.aw-gear-relay:disabled,
button.aw-gear-btn:disabled,
button.aw-gear-relay:disabled {
  opacity: 0.62;
  cursor: default;
}
.aw-gear-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem;
  margin-bottom: 0.45rem;
}
.aw-gear-beacons {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.aw-gear-beacon-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.42rem 0.6rem;
  border-radius: 0.48em;
  border: 1px solid #354768;
  background: #131b2b;
  font-size: 0.82em;
  color: #f4f7fc;
}
.aw-gear-relays {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.aw-ui button.aw-gear-open:focus-visible,
.aw-ui button.aw-gear-close:focus-visible,
.aw-ui button.aw-gear-btn:focus-visible,
.aw-ui button.aw-gear-relay:focus-visible,
button.aw-gear-open:focus-visible,
button.aw-gear-close:focus-visible,
button.aw-gear-btn:focus-visible,
button.aw-gear-relay:focus-visible {
  outline: 2px solid #93e5ff;
  outline-offset: 2px;
}
${progressiveDialogCss('dialog.aw-gear-dialog', [
  { selector: '.aw-gear-card', intrinsicHeightPx: 72 },
  { selector: '.aw-gear-beacon-item', intrinsicHeightPx: 44 },
])}
@media (forced-colors: active) {
  dialog.aw-gear-dialog {
    forced-color-adjust: auto;
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ui button.aw-gear-open,
  .aw-ui button.aw-gear-open:hover:not(:disabled),
  .aw-ui button.aw-gear-close,
  .aw-ui button.aw-gear-close:hover:not(:disabled),
  .aw-ui button.aw-gear-btn,
  .aw-ui button.aw-gear-btn:hover:not(:disabled),
  .aw-ui button.aw-gear-relay,
  .aw-ui button.aw-gear-relay:hover:not(:disabled),
  button.aw-gear-open,
  button.aw-gear-open:hover:not(:disabled),
  button.aw-gear-close,
  button.aw-gear-close:hover:not(:disabled),
  button.aw-gear-btn,
  button.aw-gear-btn:hover:not(:disabled),
  button.aw-gear-relay,
  button.aw-gear-relay:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 2px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-ui button.aw-gear-btn:disabled,
  .aw-ui button.aw-gear-relay:disabled,
  button.aw-gear-btn:disabled,
  button.aw-gear-relay:disabled {
    forced-color-adjust: auto;
    border: 2px solid GrayText;
    background: ButtonFace;
    color: GrayText;
  }
  .aw-ui button.aw-gear-btn[aria-pressed="true"],
  .aw-ui button.aw-gear-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-gear-relay[aria-pressed="true"],
  .aw-ui button.aw-gear-relay[aria-pressed="true"]:hover:not(:disabled),
  button.aw-gear-btn[aria-pressed="true"],
  button.aw-gear-btn[aria-pressed="true"]:hover:not(:disabled),
  button.aw-gear-relay[aria-pressed="true"],
  button.aw-gear-relay[aria-pressed="true"]:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-ui button.aw-gear-open:focus-visible,
  .aw-ui button.aw-gear-close:focus-visible,
  .aw-ui button.aw-gear-btn:focus-visible,
  .aw-ui button.aw-gear-relay:focus-visible,
  button.aw-gear-open:focus-visible,
  button.aw-gear-close:focus-visible,
  button.aw-gear-btn:focus-visible,
  button.aw-gear-relay:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-gear-dialog {
  max-height: calc(100dvh - 8.5rem);
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty)), body:has(.aw-toast.aw-show)) dialog.aw-gear-dialog {
  max-height: calc(100dvh - 11.5rem);
}
@media (prefers-reduced-motion: reduce) {
  .aw-panel.aw-p-gear,
  .aw-panel.aw-p-gear *,
  dialog.aw-gear-dialog,
  dialog.aw-gear-dialog * {
    transition: none;
    animation: none;
    translate: none;
    scroll-behavior: auto;
  }
}
`;

export interface GearPanelOptions
  extends Partial<Pick<UiApi, 'exitPointerLock' | 'releaseGameInput'>> {
  readonly initial?: GearHudDetail;
  readonly onAction?: (detail: GearActionDetail) => void;
}

export interface GearPanelHandle {
  apply(detail: GearHudDetail): void;
  setOpen(open: boolean): void;
  getState(): NormalizedGearHudDetail;
  destroy(): void;
}

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = GEAR_HUD_CSS;
  host.appendChild(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  if (prev <= 1) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(STYLE_ID)?.remove();
  } else {
    styleUsersByDoc.set(doc, prev - 1);
  }
}

export function mountGearPanel(root: HTMLElement, options: GearPanelOptions = {}): GearPanelHandle {
  const doc = root.ownerDocument ?? document;
  let state: NormalizedGearHudDetail = normalizeGearHudDetail(options.initial);
  let isOpen = state.visible ?? false;
  let built = false;
  let styleAcquired = false;
  let destroyed = false;
  let lastBeaconKey = '';
  let returnFocusEl: HTMLElement | null = null;

  let openBtn: HTMLButtonElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let statLensVal: HTMLElement | null = null;
  let statSuitVal: HTMLElement | null = null;
  let statSignalsVal: HTMLElement | null = null;
  let statRepairVal: HTMLElement | null = null;
  let deployBtn: HTMLButtonElement | null = null;
  let beaconCountEl: HTMLElement | null = null;
  let beaconsWrap: HTMLElement | null = null;
  let relaysWrap: HTMLElement | null = null;

  const lensControls = new Map<SurveyLensId, { btn: HTMLButtonElement; unlocked: boolean }>();
  const suitControls = new Map<SuitGearTier, { btn: HTMLButtonElement; unlocked: boolean }>();
  const relayButtons: HTMLButtonElement[] = [];

  function emitAction(detail: GearActionDetail): void {
    if (destroyed) return;
    try {
      options.onAction?.(detail);
    } catch {
      // Isolate throwing host callbacks so gear buttons stay responsive.
    }
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent<GearActionDetail>(GEAR_ACTION_EVENT, { detail }));
      }
    } catch {
      // Isolate throwing host listeners so gear buttons stay responsive.
    }
  }

  function canFocus(el: HTMLElement | null): el is HTMLElement {
    return Boolean(
      el?.isConnected && typeof el.focus === 'function' && (!root.hidden || !root.contains(el)),
    );
  }

  function restoreFocus(): void {
    const target = returnFocusEl;
    returnFocusEl = null;
    if (destroyed) return;
    if (canFocus(target)) {
      try {
        target.focus();
        return;
      } catch {
        // Fall back to openBtn below.
      }
    }
    if (canFocus(openBtn)) {
      try {
        openBtn.focus();
      } catch {
        // Ignore focus failures in synthetic DOM environments.
      }
    }
  }

  function releaseControlsForDialog(): void {
    try {
      if (options.exitPointerLock) {
        options.exitPointerLock();
      } else if (doc.pointerLockElement) {
        doc.exitPointerLock?.();
      }
    } catch {
      // Ignore pointer lock errors.
    }
    try {
      options.releaseGameInput?.();
    } catch {
      // Ignore input release errors.
    }
  }

  function openDialog(): void {
    if (destroyed || !dialog) return;
    isOpen = true;
    const alreadyOpen = dialog.open || dialog.hasAttribute('open');
    if (!alreadyOpen) {
      const active = doc.activeElement;
      returnFocusEl =
        active &&
        typeof (active as HTMLElement).focus === 'function' &&
        active !== doc.body &&
        active !== doc.documentElement
          ? (active as HTMLElement)
          : openBtn;
      releaseControlsForDialog();
      if (typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
    }
    if (openBtn) setAttr(openBtn, 'aria-expanded', 'true');
  }

  function closeDialog(shouldRestoreFocus = true): void {
    isOpen = false;
    const wasOpen = Boolean(dialog && (dialog.open || dialog.hasAttribute('open')));
    if (dialog && wasOpen) {
      if (typeof dialog.close === 'function' && dialog.open) {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      } else {
        dialog.removeAttribute('open');
      }
    }
    if (openBtn) setAttr(openBtn, 'aria-expanded', 'false');
    if (wasOpen && shouldRestoreFocus) {
      restoreFocus();
    } else if (!shouldRestoreFocus) {
      returnFocusEl = null;
    }
  }

  function ensureBuilt(): void {
    if (built) return;
    built = true;
    if (!styleAcquired) {
      styleAcquired = true;
      acquireStyle(doc);
    }

    const titleId = 'aw-gear-title';
    openBtn = h('button', {
      type: 'button',
      class: 'aw-gear-open',
      'data-gear-trigger': 'true',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
    }) as HTMLButtonElement;
    setText(openBtn, 'Gear');
    openBtn.addEventListener('click', () => {
      if (destroyed) return;
      if (isOpen) closeDialog();
      else openDialog();
    });

    dialog = h('dialog', {
      class: 'aw-gear-dialog',
      closedby: 'any',
      'data-gear-dialog': 'true',
      'aria-labelledby': titleId,
    }) as HTMLDialogElement;

    const head = h('div', { class: 'aw-gear-head' });
    const titleWrap = h('div', {});
    titleWrap.appendChild(
      h('h2', { id: titleId, class: 'aw-gear-title' }, 'Expedition Gear & Relays'),
    );
    titleWrap.appendChild(
      h(
        'p',
        { class: 'aw-gear-sub' },
        'Unlock and equip survey lenses, hermetic rim suits, shelter beacons, and relay repairs.',
      ),
    );
    const closeBtn = h('button', {
      type: 'button',
      class: 'aw-gear-close',
      'data-gear-close': 'true',
      'aria-label': 'Close Expedition Gear panel',
    }) as HTMLButtonElement;
    setText(closeBtn, 'Close');
    closeBtn.addEventListener('click', () => {
      if (!destroyed) closeDialog();
    });
    head.append(titleWrap, closeBtn);

    const statsGrid = h('div', { class: 'aw-gear-stats' });
    const s1 = h('div', { class: 'aw-gear-stat' });
    statLensVal = h('span', { class: 'aw-gear-stat-v' }, 'Standard');
    s1.append(h('span', { class: 'aw-gear-stat-k' }, 'Active Lens'), statLensVal);

    const s2 = h('div', { class: 'aw-gear-stat' });
    statSuitVal = h('span', { class: 'aw-gear-stat-v' }, 'Jacket');
    s2.append(h('span', { class: 'aw-gear-stat-k' }, 'Suit & Warmth'), statSuitVal);

    const s3 = h('div', { class: 'aw-gear-stat' });
    statSignalsVal = h('span', { class: 'aw-gear-stat-v' }, '1.00x');
    s3.append(h('span', { class: 'aw-gear-stat-k' }, 'Optics & Scan'), statSignalsVal);

    const s4 = h('div', { class: 'aw-gear-stat' });
    statRepairVal = h('span', { class: 'aw-gear-stat-v' }, '0 relays');
    s4.append(h('span', { class: 'aw-gear-stat-k' }, 'Repairs Online'), statRepairVal);
    statsGrid.append(s1, s2, s3, s4);

    // Survey Lenses grid
    const lensesGrid = h('div', {
      class: 'aw-gear-grid',
      role: 'group',
      'aria-label': 'Survey Lenses',
    });
    for (const meta of UI_GEAR_LENSES) {
      const card = h('div', { class: 'aw-gear-card', 'data-gear-lens-card': meta.id });
      const top = h('div', {});
      top.append(
        h('div', { class: 'aw-gear-card-name' }, meta.label),
        h('div', { class: 'aw-gear-card-meta' }, `${meta.bonusSummary} · ${meta.costSummary}`),
      );
      const btn = h('button', {
        type: 'button',
        class: 'aw-gear-btn',
        'data-gear-lens': meta.id,
        'aria-pressed': 'false',
      }) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        if (destroyed) return;
        const entry = lensControls.get(meta.id);
        const action = entry?.unlocked ? 'select-lens' : 'unlock-lens';
        emitAction({ action, lensId: meta.id });
      });
      lensControls.set(meta.id, { btn, unlocked: meta.id === 'standard' });
      card.append(top, btn);
      lensesGrid.appendChild(card);
    }

    // Rim Suits grid
    const suitsGrid = h('div', {
      class: 'aw-gear-grid',
      role: 'group',
      'aria-label': 'Suit Progression',
    });
    for (const meta of UI_GEAR_SUITS) {
      const card = h('div', { class: 'aw-gear-card', 'data-gear-suit-card': meta.tier });
      const top = h('div', {});
      top.append(
        h('div', { class: 'aw-gear-card-name' }, meta.label),
        h('div', { class: 'aw-gear-card-meta' }, `${meta.bonusSummary} · ${meta.costSummary}`),
      );
      const btn = h('button', {
        type: 'button',
        class: 'aw-gear-btn',
        'data-gear-suit': meta.tier,
        'aria-pressed': 'false',
      }) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        if (destroyed) return;
        const entry = suitControls.get(meta.tier);
        const action = entry?.unlocked ? 'equip-suit' : 'unlock-suit';
        emitAction({ action, suitTier: meta.tier });
      });
      suitControls.set(meta.tier, { btn, unlocked: meta.tier === 'none' });
      card.append(top, btn);
      suitsGrid.appendChild(card);
    }

    // Shelter Beacons section
    const beaconRow = h('div', { class: 'aw-gear-row' });
    beaconCountEl = h(
      'span',
      { class: 'aw-gear-card-meta', 'data-gear-beacon-count': 'true' },
      '0 / 16 deployed',
    );
    deployBtn = h('button', {
      type: 'button',
      class: 'aw-gear-btn',
      'data-gear-deploy-beacon': 'true',
    }) as HTMLButtonElement;
    setText(deployBtn, 'Deploy Shelter Beacon');
    deployBtn.addEventListener('click', () => {
      if (destroyed) return;
      emitAction({ action: 'deploy-beacon' });
    });
    beaconRow.append(beaconCountEl, deployBtn);
    beaconsWrap = h('div', { class: 'aw-gear-beacons', 'data-gear-beacons': 'true' });

    // Light Relays section
    relaysWrap = h('div', {
      class: 'aw-gear-relays',
      role: 'group',
      'aria-label': 'Artificial Light Relays',
    });
    for (let idx = 0; idx < UI_VISIBLE_LIGHT_RELAYS; idx++) {
      const rBtn = h('button', {
        type: 'button',
        class: 'aw-gear-relay',
        'data-gear-relay': String(idx),
        'aria-pressed': 'false',
      }) as HTMLButtonElement;
      setText(rBtn, `Repair Relay #${idx + 1}`);
      rBtn.addEventListener('click', () => {
        if (destroyed) return;
        emitAction({ action: 'repair-light-relay', lightRelayIndex: idx });
      });
      relayButtons.push(rBtn);
      relaysWrap.appendChild(rBtn);
    }

    dialog.append(
      head,
      statsGrid,
      h('div', { class: 'aw-gear-sec-title' }, 'Survey Lenses'),
      lensesGrid,
      h('div', { class: 'aw-gear-sec-title' }, 'Rim Suits'),
      suitsGrid,
      h('div', { class: 'aw-gear-sec-title' }, 'Shelter Respawn Beacons'),
      beaconRow,
      beaconsWrap,
      h('div', { class: 'aw-gear-sec-title' }, 'Artificial Light Relays'),
      relaysWrap,
    );

    dialog.addEventListener('close', () => {
      isOpen = false;
      if (openBtn) setAttr(openBtn, 'aria-expanded', 'false');
      if (!destroyed && returnFocusEl !== null) {
        restoreFocus();
      }
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeDialog();
    });

    root.append(openBtn, dialog);
  }

  function renderDom(): void {
    if (destroyed) return;
    if (!state.active) {
      root.hidden = true;
      if (isOpen || dialog?.open || dialog?.hasAttribute('open')) closeDialog();
      return;
    }

    ensureBuilt();
    root.hidden = false;

    if (openBtn) {
      setText(openBtn, formatGearPillLabel(state));
      setAttr(openBtn, 'aria-expanded', isOpen ? 'true' : 'false');
    }

    const lensMeta = UI_GEAR_LENSES.find((l) => l.id === state.activeLens);
    const suitMeta = UI_GEAR_SUITS.find((s) => s.tier === state.equippedSuit);

    if (statLensVal) setText(statLensVal, lensMeta?.label ?? state.activeLens);
    if (statSuitVal) {
      const pct = Math.round(state.warmthProtection * 100);
      setText(
        statSuitVal,
        `${suitMeta?.shortName ?? state.equippedSuit} (${state.pressurized ? 'Sealed' : `${pct}% warmth`})`,
      );
    }
    if (statSignalsVal) {
      setText(
        statSignalsVal,
        `${state.surveyRangeFactor.toFixed(2)}x · D ${state.scriptDecodeRangeM}m · T ${state.thermalRevealRangeM}m`,
      );
    }
    if (statRepairVal) {
      setText(
        statRepairVal,
        `${state.repairedTransitCount} transit · ${state.repairedLightCount} lights`,
      );
    }

    for (const meta of UI_GEAR_LENSES) {
      const ctrl = lensControls.get(meta.id);
      if (!ctrl) continue;
      const unlocked = state.unlockedLensIds.includes(meta.id);
      const selected = state.activeLens === meta.id;
      ctrl.unlocked = unlocked;
      setAttr(ctrl.btn, 'aria-pressed', selected ? 'true' : 'false');
      setText(ctrl.btn, !unlocked ? 'Craft Lens' : selected ? 'Equipped' : 'Equip Lens');
    }

    for (const meta of UI_GEAR_SUITS) {
      const ctrl = suitControls.get(meta.tier);
      if (!ctrl) continue;
      const unlocked = state.unlockedSuitTiers.includes(meta.tier);
      const equipped = state.equippedSuit === meta.tier;
      ctrl.unlocked = unlocked;
      setAttr(ctrl.btn, 'aria-pressed', equipped ? 'true' : 'false');
      setText(ctrl.btn, !unlocked ? 'Craft Suit' : equipped ? 'Equipped' : 'Equip Suit');
    }

    if (beaconCountEl) {
      setText(beaconCountEl, `${state.beacons.length} / ${MAX_DEPLOYED_BEACONS} deployed`);
    }
    if (deployBtn) {
      deployBtn.disabled = state.beacons.length >= MAX_DEPLOYED_BEACONS;
    }

    const beaconKey =
      state.beacons.length === 0
        ? 'empty'
        : `${state.activeBeaconId ?? ''}|${state.beacons
            .map((b) => `${b.id}\0${b.label}\0${Math.round(b.radiusM)}`)
            .join('\u0001')}`;
    if (beaconsWrap && beaconKey !== lastBeaconKey) {
      lastBeaconKey = beaconKey;
      beaconsWrap.textContent = '';
      if (state.beacons.length === 0) {
        beaconsWrap.appendChild(
          h('div', { class: 'aw-gear-card-meta' }, 'No shelter respawn beacons deployed yet.'),
        );
      } else {
        for (const beacon of state.beacons) {
          const isCurrent = state.activeBeaconId === beacon.id;
          const row = h('div', { class: 'aw-gear-beacon-item', 'data-gear-beacon-id': beacon.id });
          row.appendChild(
            h('span', {}, `${beacon.label} (${Math.round(beacon.radiusM)} m shelter)`),
          );
          const actBtn = h('button', {
            type: 'button',
            class: 'aw-gear-btn',
            'data-gear-activate-beacon': beacon.id,
            'aria-pressed': isCurrent ? 'true' : 'false',
          }) as HTMLButtonElement;
          setText(actBtn, isCurrent ? 'Respawn Active' : 'Set Respawn');
          actBtn.addEventListener('click', () => {
            if (destroyed) return;
            emitAction({ action: 'activate-beacon', beaconId: beacon.id });
          });
          row.appendChild(actBtn);
          beaconsWrap.appendChild(row);
        }
      }
    }

    for (let idx = 0; idx < relayButtons.length; idx++) {
      const btn = relayButtons[idx];
      if (!btn) continue;
      const lit = isLightRelayRepaired(state.repairedLightMask, idx);
      setAttr(btn, 'aria-pressed', lit ? 'true' : 'false');
      btn.disabled = lit;
      setText(btn, lit ? `Relay #${idx + 1}: Lit` : `Repair Relay #${idx + 1}`);
    }

    if (isOpen) openDialog();
    else closeDialog();
  }

  function apply(detail: GearHudDetail): void {
    if (destroyed) return;
    state = normalizeGearHudDetail(detail);
    if (state.visible !== undefined) isOpen = state.visible;
    renderDom();
  }

  function onGearEvent(event: Event): void {
    if (destroyed || !event || typeof event !== 'object') return;
    const custom = event as CustomEvent<GearHudDetail>;
    if (!custom.detail || typeof custom.detail !== 'object' || Array.isArray(custom.detail)) return;
    apply(custom.detail);
  }

  try {
    doc.addEventListener(GEAR_HUD_EVENT, onGearEvent);
  } catch {
    // Isolate minimal host documents without event listener support.
  }

  if (state.active) {
    renderDom();
  } else {
    root.hidden = true;
  }

  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(GEAR_READY_EVENT));
    }
  } catch {
    // Isolate throwing replay listeners on mount.
  }

  return {
    apply,
    setOpen(open: boolean) {
      if (destroyed) return;
      isOpen = open;
      if (state.active) renderDom();
    },
    getState() {
      return state;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      built = false;
      isOpen = false;
      lastBeaconKey = '';
      try {
        doc.removeEventListener(GEAR_HUD_EVENT, onGearEvent);
      } catch {
        // Ignore teardown errors on minimal host documents.
      }
      closeDialog(false);
      root.hidden = true;
      root.textContent = '';
      openBtn = null;
      dialog = null;
      statLensVal = null;
      statSuitVal = null;
      statSignalsVal = null;
      statRepairVal = null;
      deployBtn = null;
      beaconCountEl = null;
      beaconsWrap = null;
      relaysWrap = null;
      lensControls.clear();
      suitControls.clear();
      relayButtons.length = 0;
      if (styleAcquired) {
        styleAcquired = false;
        releaseStyle(doc);
      }
    },
  };
}

const gearPanel: Panel = {
  id: 'gear',
  area: 'bottom-left',
  order: 75,
  mount(ctx): PanelInstance {
    ctx.el.hidden = true;
    const handle = mountGearPanel(ctx.el, {
      exitPointerLock: ctx.api.exitPointerLock,
      releaseGameInput: ctx.api.releaseGameInput,
    });
    return {
      render() {
        // Driven on demand by GEAR_HUD_EVENT; 0 per-frame work when dormant or idle.
      },
      destroy() {
        handle.destroy();
      },
    };
  },
};

export default gearPanel;
