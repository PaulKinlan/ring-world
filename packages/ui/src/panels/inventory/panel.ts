// Dormant Wave M5-B Field Pack & Hand-Crafting HUD (`?flags=survival`, #1350).
// Strictly hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `INVENTORY_HUD_EVENT`. Zero `@arcward/sim` imports.
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import {
  formatLoadBadge,
  formatWeightKg,
  INVENTORY_ACTION_EVENT,
  INVENTORY_HUD_EVENT,
  INVENTORY_READY_EVENT,
  type InventoryActionDetail,
  type InventoryHudDetail,
  type InventorySlot,
  normalizeInventoryHudDetail,
  UI_INVENTORY_KIND_LABELS,
} from './types.ts';

type PackFilter = 'all' | 'terrain-gear' | 'flora-salvage';

const STYLE_ID = 'aw-inventory-style';

export const INVENTORY_HUD_CSS = `
.aw-panel.aw-p-inventory {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-inventory[hidden],
html.aw-clean .aw-panel.aw-p-inventory,
body.aw-clean .aw-panel.aw-p-inventory,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-inventory,
.aw-ui.aw-clean .aw-panel.aw-p-inventory,
.aw-clean .aw-panel.aw-p-inventory {
  display: none;
}
.aw-ui button.aw-inv-open,
button.aw-inv-open {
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
.aw-ui button.aw-inv-open:hover:not(:disabled),
button.aw-inv-open:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #baefff;
}
dialog.aw-inv-dialog {
  width: min(44rem, calc(100vw - 2rem));
  width: min(44rem, calc(100dvw - 2rem));
  max-height: calc(100dvh - 2.5rem);
  margin: auto;
  padding: 1rem 1.15rem;
  border-radius: 0.85em;
  border: 1px solid #67a5cc;
  background: #0e1420;
  color: #f4f7fc;
  box-shadow: 0 22px 48px rgb(0 0 0 / 0.72);
  overflow-y: auto;
  font-size: calc(0.84rem * clamp(0.75, var(--aw-scale, 1), 2));
}
dialog.aw-inv-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-inv-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem;
}
.aw-inv-title {
  margin: 0;
  font-size: 1.08em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-inv-weight-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  margin: 0.35rem 0 0.65rem;
  font-size: 0.82em;
  color: #cbd7ea;
}
.aw-inv-weight-bar {
  flex: 1;
  height: 0.44em;
  border-radius: 999px;
  background: #1c2538;
  border: 1px solid #3c4d6b;
  overflow: hidden;
}
.aw-inv-weight-fill {
  height: 100%;
  width: 0%;
  background: #7fe3a8;
  border-radius: 999px;
}
.aw-inv-weight-fill[data-load="HEAVY"] {
  background: #ffc872;
}
.aw-inv-weight-fill[data-load="FULL"] {
  background: #ff8f8f;
}
.aw-inv-load-badge {
  padding: 0.12em 0.48em;
  border-radius: 999px;
  font-weight: 700;
  font-size: 0.88em;
  background: #142b22;
  border: 1px solid #6ee7b7;
  color: #b8f7d9;
}
.aw-inv-load-badge[data-load="HEAVY"] {
  background: #332312;
  border-color: #f59e0b;
  color: #ffd089;
}
.aw-inv-load-badge[data-load="FULL"] {
  background: #3d1820;
  border-color: #f87171;
  color: #ffe2e2;
}
.aw-inv-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-bottom: 0.6rem;
}
.aw-ui button.aw-inv-close,
button.aw-inv-close,
.aw-ui button.aw-inv-tab,
button.aw-inv-tab,
.aw-ui button.aw-inv-drop,
button.aw-inv-drop,
.aw-ui button.aw-inv-overflow,
button.aw-inv-overflow {
  padding: 0.3em 0.66em;
  border-radius: 0.44em;
  border: 1px solid #596c8c;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.8em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-inv-overflow[hidden],
button.aw-inv-overflow[hidden] {
  display: none;
}
.aw-ui button.aw-inv-close:hover:not(:disabled),
button.aw-inv-close:hover:not(:disabled),
.aw-ui button.aw-inv-tab:hover:not(:disabled),
button.aw-inv-tab:hover:not(:disabled),
.aw-ui button.aw-inv-drop:hover:not(:disabled),
button.aw-inv-drop:hover:not(:disabled),
.aw-ui button.aw-inv-overflow:hover:not(:disabled),
button.aw-inv-overflow:hover:not(:disabled) {
  background: #1f2a40;
  background-color: #1f2a40;
  border-color: #93e5ff;
}
.aw-ui button.aw-inv-tab[aria-pressed="true"],
button.aw-inv-tab[aria-pressed="true"] {
  background: #2c2416;
  background-color: #2c2416;
  color: #ffe3ab;
  border-color: #ffc872;
}
.aw-inv-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 0.75rem;
}
@media (max-width: 660px) {
  .aw-inv-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
.aw-inv-pane {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.6rem 0.7rem;
  border-radius: 0.55em;
  background: #121826;
  border: 1px solid #33425c;
}
.aw-inv-pane-title {
  margin: 0;
  font-size: 0.86em;
  font-weight: 700;
  color: #93e5ff;
}
.aw-inv-slots {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.35rem;
}
.aw-ui button.aw-inv-slot,
button.aw-inv-slot {
  display: flex;
  flex-direction: column;
  gap: 0.16rem;
  padding: 0.42rem 0.52rem;
  border-radius: 0.45em;
  border: 1px solid #3c4d6b;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  text-align: left;
  cursor: pointer;
}
.aw-ui button.aw-inv-slot:hover:not(:disabled),
button.aw-inv-slot:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #93e5ff;
}
.aw-ui button.aw-inv-slot[aria-pressed="true"],
button.aw-inv-slot[aria-pressed="true"] {
  background: #182b3a;
  background-color: #182b3a;
  border-color: #67e8f9;
}
.aw-inv-slot-top {
  display: flex;
  justify-content: space-between;
  gap: 0.3rem;
  font-weight: 700;
  font-size: 0.84em;
}
.aw-inv-slot-meta {
  display: flex;
  justify-content: space-between;
  font-size: 0.74em;
  color: #cbd7ea;
}
.aw-inv-slot-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-top: 0.25rem;
}
.aw-ui button.aw-inv-use,
button.aw-inv-use,
.aw-ui button.aw-inv-craft,
button.aw-inv-craft {
  padding: 0.32em 0.72em;
  border-radius: 0.44em;
  border: 1px solid #ffd28a;
  background: #f0b65a;
  background-color: #f0b65a;
  color: #0b111c;
  font-size: 0.8em;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-inv-use:hover:not(:disabled),
button.aw-inv-use:hover:not(:disabled),
.aw-ui button.aw-inv-craft:hover:not(:disabled),
button.aw-inv-craft:hover:not(:disabled) {
  background: #ffc872;
  background-color: #ffc872;
}
.aw-ui button.aw-inv-use:disabled,
button.aw-inv-use:disabled,
.aw-ui button.aw-inv-craft:disabled,
button.aw-inv-craft:disabled,
.aw-ui button.aw-inv-drop:disabled,
button.aw-inv-drop:disabled {
  background: #232c3d;
  background-color: #232c3d;
  color: #9ba8bf;
  border-color: #414e66;
  cursor: not-allowed;
}
.aw-inv-recipes {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  max-height: 16rem;
  overflow-y: auto;
}
.aw-inv-recipe-card {
  display: flex;
  flex-direction: column;
  gap: 0.22rem;
  padding: 0.45rem 0.55rem;
  border-radius: 0.45em;
  background: #141a28;
  border: 1px solid #33425c;
}
.aw-inv-recipe-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.85em;
  font-weight: 700;
}
.aw-inv-recipe-ing {
  font-size: 0.75em;
  color: #cbd7ea;
}
.aw-ui button.aw-inv-open:focus-visible,
.aw-ui button.aw-inv-close:focus-visible,
.aw-ui button.aw-inv-tab:focus-visible,
.aw-ui button.aw-inv-slot:focus-visible,
.aw-ui button.aw-inv-use:focus-visible,
.aw-ui button.aw-inv-craft:focus-visible,
.aw-ui button.aw-inv-drop:focus-visible,
.aw-ui button.aw-inv-overflow:focus-visible {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 2px;
}
${progressiveDialogCss('dialog.aw-inv-dialog', [
  { selector: '.aw-ui button.aw-inv-slot, button.aw-inv-slot', intrinsicHeightPx: 72 },
  { selector: '.aw-inv-recipe-card', intrinsicHeightPx: 76 },
])}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-inv-dialog,
  .aw-inv-weight-fill,
  .aw-ui button.aw-inv-open,
  .aw-ui button.aw-inv-close,
  .aw-ui button.aw-inv-tab,
  .aw-ui button.aw-inv-slot,
  .aw-ui button.aw-inv-use,
  .aw-ui button.aw-inv-craft,
  .aw-ui button.aw-inv-drop,
  .aw-ui button.aw-inv-overflow {
    transition: none;
    animation: none;
    translate: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-inv-dialog,
  .aw-inv-weight-bar,
  .aw-inv-recipe-card {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid CanvasText;
  }
  .aw-inv-weight-fill {
    background: Highlight;
    forced-color-adjust: none;
  }
  .aw-ui button.aw-inv-open,
  .aw-ui button.aw-inv-open:hover:not(:disabled),
  button.aw-inv-open,
  button.aw-inv-open:hover:not(:disabled),
  .aw-ui button.aw-inv-close,
  .aw-ui button.aw-inv-close:hover:not(:disabled),
  button.aw-inv-close,
  button.aw-inv-close:hover:not(:disabled),
  .aw-ui button.aw-inv-tab,
  .aw-ui button.aw-inv-tab:hover:not(:disabled),
  button.aw-inv-tab,
  button.aw-inv-tab:hover:not(:disabled),
  .aw-ui button.aw-inv-slot,
  .aw-ui button.aw-inv-slot:hover:not(:disabled),
  button.aw-inv-slot,
  button.aw-inv-slot:hover:not(:disabled),
  .aw-ui button.aw-inv-use,
  .aw-ui button.aw-inv-use:hover:not(:disabled),
  button.aw-inv-use,
  button.aw-inv-use:hover:not(:disabled),
  .aw-ui button.aw-inv-craft,
  .aw-ui button.aw-inv-craft:hover:not(:disabled),
  button.aw-inv-craft,
  button.aw-inv-craft:hover:not(:disabled),
  .aw-ui button.aw-inv-drop,
  .aw-ui button.aw-inv-drop:hover:not(:disabled),
  button.aw-inv-drop,
  button.aw-inv-drop:hover:not(:disabled),
  .aw-ui button.aw-inv-overflow,
  .aw-ui button.aw-inv-overflow:hover:not(:disabled),
  button.aw-inv-overflow,
  button.aw-inv-overflow:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
  }
  .aw-ui button.aw-inv-use:disabled,
  button.aw-inv-use:disabled,
  .aw-ui button.aw-inv-craft:disabled,
  button.aw-inv-craft:disabled,
  .aw-ui button.aw-inv-drop:disabled,
  button.aw-inv-drop:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border: 2px solid GrayText;
  }
  .aw-ui button.aw-inv-tab[aria-pressed="true"],
  .aw-ui button.aw-inv-tab[aria-pressed="true"]:hover:not(:disabled),
  button.aw-inv-tab[aria-pressed="true"],
  .aw-ui button.aw-inv-slot[aria-pressed="true"],
  .aw-ui button.aw-inv-slot[aria-pressed="true"]:hover:not(:disabled),
  button.aw-inv-slot[aria-pressed="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-inv-open:focus-visible,
  .aw-ui button.aw-inv-close:focus-visible,
  .aw-ui button.aw-inv-tab:focus-visible,
  .aw-ui button.aw-inv-slot:focus-visible,
  .aw-ui button.aw-inv-use:focus-visible,
  .aw-ui button.aw-inv-craft:focus-visible,
  .aw-ui button.aw-inv-drop:focus-visible,
  .aw-ui button.aw-inv-overflow:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-inv-dialog {
  max-height: calc(100dvh - 8.5rem);
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty)), body:has(.aw-toast.aw-show)) dialog.aw-inv-dialog {
  max-height: calc(100dvh - 11.5rem);
}
`;

const CSS = INVENTORY_HUD_CSS;

const styleRefs = new WeakMap<Document, { style: HTMLStyleElement; refs: number }>();

function acquireHeadStyle(doc: Document): boolean {
  if (!doc || typeof doc.createElement !== 'function') return false;
  const parent = doc.head ?? doc.documentElement;
  if (!parent) return false;
  const existing = styleRefs.get(doc);
  if (existing) {
    existing.refs += 1;
    if (!existing.style.isConnected) {
      parent.appendChild(existing.style);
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
  parent.appendChild(style);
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

function isConsumableKind(slot: InventorySlot): boolean {
  return slot.kind === 'flora' || slot.kind === 'ration';
}

export interface InventoryPanelHandle extends PanelInstance {
  readonly applySnapshot: (detail: InventoryHudDetail) => void;
}

export interface InventoryMountOptions {
  readonly exitPointerLock?: () => void;
  readonly releaseGameInput?: () => void;
}

/**
 * Mount the dormant Wave M5-B Field Pack & Crafting panel inside `host`.
 * Starts hidden with zero DOM nodes until activated via `INVENTORY_HUD_EVENT`.
 */
export function mountInventoryPanel(
  host: HTMLElement,
  opts?: InventoryMountOptions,
): InventoryPanelHandle {
  const doc = host.ownerDocument ?? document;
  host.hidden = true;
  host.replaceChildren();

  let built = false;
  let headStyleOwned = false;
  let destroyed = false;
  let filter: PackFilter = 'all';
  let selectedSlotIndex = 0;
  let lastDetail: InventoryHudDetail | null = null;
  let lastMsg = '';
  let returnFocusEl: HTMLElement | null = null;

  let openBtn: HTMLButtonElement | null = null;
  let openSpan: HTMLSpanElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let contextEl: HTMLElement | null = null;
  let weightBarTrack: HTMLElement | null = null;
  let weightBarFill: HTMLElement | null = null;
  let weightTextEl: HTMLElement | null = null;
  let loadBadgeEl: HTMLElement | null = null;
  let slotsEl: HTMLElement | null = null;
  let selectedInfoEl: HTMLElement | null = null;
  let consumeBtn: HTMLButtonElement | null = null;
  let dropBtn: HTMLButtonElement | null = null;
  let overflowBtn: HTMLButtonElement | null = null;
  let recipesEl: HTMLElement | null = null;
  let liveEl: HTMLElement | null = null;
  const tabBtns = new Map<PackFilter, HTMLButtonElement>();

  function emitAction(detail: InventoryActionDetail): void {
    if (destroyed) return;
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(INVENTORY_ACTION_EVENT, { detail }));
      }
    } catch {
      // Isolate throwing host listeners so inventory actions remain responsive.
    }
  }

  let closingDialog = false;
  function finishClosedDialog(): void {
    dialog?.removeAttribute('aria-modal');
    const target = returnFocusEl;
    returnFocusEl = null;
    if (!destroyed && target?.isConnected && typeof target.focus === 'function') {
      target.focus();
    }
  }

  function closeDialog(): void {
    if (!dialog) return;
    if (!dialog.open && !dialog.hasAttribute('open')) {
      dialog.removeAttribute('aria-modal');
      returnFocusEl = null;
      return;
    }
    closingDialog = true;
    try {
      if (dialog.open && typeof dialog.close === 'function') {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      } else {
        dialog.removeAttribute('open');
      }
    } finally {
      closingDialog = false;
    }
    finishClosedDialog();
  }

  function openDialog(): void {
    if (destroyed || !dialog) return;
    if (!dialog.open) {
      const ae = doc.activeElement;
      returnFocusEl =
        ae && typeof (ae as HTMLElement).focus === 'function' ? (ae as HTMLElement) : openBtn;
      try {
        if (opts?.exitPointerLock) opts.exitPointerLock();
        else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
          doc.exitPointerLock();
        }
      } catch {
        // Ignore pointer-lock exit failures so dialog still opens cleanly.
      }
      try {
        opts?.releaseGameInput?.();
      } catch {
        // Ignore input-release failures so dialog still opens cleanly.
      }
      if (dialog.isConnected && typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
          dialog.setAttribute('aria-modal', 'true');
        } catch {
          dialog.removeAttribute('aria-modal');
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.removeAttribute('aria-modal');
        dialog.setAttribute('open', '');
      }
    }
  }

  function buildDom(): void {
    if (built) return;
    built = true;
    headStyleOwned = acquireHeadStyle(doc);

    openSpan = h('span', undefined, 'Pack · 0/16') as HTMLSpanElement;
    openBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-inv-open',
        'aria-label': 'Open Field Pack and Crafting menu',
      },
      openSpan,
    ) as HTMLButtonElement;
    openBtn.addEventListener('click', () => {
      if (!destroyed) openDialog();
    });

    const closeBtn = h(
      'button',
      { type: 'button', class: 'aw-inv-close', 'aria-label': 'Close field pack' },
      'Close',
    ) as HTMLButtonElement;
    closeBtn.addEventListener('click', () => {
      if (!destroyed) closeDialog();
    });

    contextEl = h('span', undefined, 'Field Hand-Craft');
    weightTextEl = h('span', undefined, '0.0 / 36.0 kg');
    loadBadgeEl = h('span', { class: 'aw-inv-load-badge', 'data-load': 'OK' }, 'OK');
    weightBarFill = h('div', { class: 'aw-inv-weight-fill', 'data-load': 'OK' });
    weightBarTrack = h(
      'div',
      {
        class: 'aw-inv-weight-bar',
        role: 'progressbar',
        'aria-label': 'Pack weight ratio',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': '0',
      },
      weightBarFill,
    );

    const tabsEl = h('div', { class: 'aw-inv-tabs', role: 'group', 'aria-label': 'Pack filter' });
    const tabDefs: ReadonlyArray<readonly [PackFilter, string]> = [
      ['all', 'All'],
      ['terrain-gear', 'Materials & Gear'],
      ['flora-salvage', 'Flora, Salvage & Rations'],
    ];
    for (const [id, label] of tabDefs) {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-inv-tab',
          'data-filter': id,
          'aria-pressed': id === filter ? 'true' : 'false',
        },
        label,
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        if (destroyed) return;
        filter = id;
        for (const [k, b] of tabBtns) {
          setAttr(b, 'aria-pressed', k === filter ? 'true' : 'false');
        }
        if (lastDetail) renderContents(lastDetail);
      });
      tabBtns.set(id, btn);
      tabsEl.appendChild(btn);
    }

    slotsEl = h('div', { class: 'aw-inv-slots' });
    selectedInfoEl = h('div', { class: 'aw-inv-recipe-ing' }, 'Select an item slot');
    consumeBtn = h(
      'button',
      { type: 'button', class: 'aw-inv-use', disabled: true },
      'Consume',
    ) as HTMLButtonElement;
    consumeBtn.addEventListener('click', () => {
      if (destroyed || !lastDetail) return;
      const sel = lastDetail.slots[selectedSlotIndex];
      if (!sel || !isConsumableKind(sel)) return;
      emitAction({ action: 'consume', slotIndex: selectedSlotIndex, quantity: 1 });
    });

    dropBtn = h(
      'button',
      { type: 'button', class: 'aw-inv-drop', disabled: true },
      'Drop 1',
    ) as HTMLButtonElement;
    dropBtn.addEventListener('click', () => {
      if (destroyed || !lastDetail) return;
      if (!lastDetail.slots[selectedSlotIndex]) return;
      emitAction({ action: 'drop-slot', slotIndex: selectedSlotIndex, quantity: 1 });
    });

    overflowBtn = h(
      'button',
      { type: 'button', class: 'aw-inv-overflow', hidden: true },
      'Clear Overload',
    ) as HTMLButtonElement;
    overflowBtn.addEventListener('click', () => {
      if (destroyed) return;
      emitAction({ action: 'clear-overflow' });
    });

    const packPane = h(
      'div',
      { class: 'aw-inv-pane' },
      h('h3', { class: 'aw-inv-pane-title' }, 'Pack Slots'),
      slotsEl,
      selectedInfoEl,
      h('div', { class: 'aw-inv-slot-actions' }, consumeBtn, dropBtn, overflowBtn),
    );

    recipesEl = h('div', { class: 'aw-inv-recipes' });
    const craftPane = h(
      'div',
      { class: 'aw-inv-pane' },
      h('h3', { class: 'aw-inv-pane-title' }, 'Crafting'),
      recipesEl,
    );

    liveEl = h('div', { class: 'aw-sr-only', 'aria-live': 'polite' }, '');

    dialog = doc.createElement('dialog');
    dialog.className = 'aw-inv-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-label', 'Field Pack and Crafting');
    dialog.append(
      h(
        'div',
        { class: 'aw-inv-head' },
        h('h2', { class: 'aw-inv-title' }, 'Field Pack & Hand-Craft'),
        contextEl,
        closeBtn,
      ),
      h('div', { class: 'aw-inv-weight-row' }, weightTextEl, weightBarTrack, loadBadgeEl),
      tabsEl,
      h('div', { class: 'aw-inv-layout' }, packPane, craftPane),
    );
    dialog.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      closeDialog();
    });
    dialog.addEventListener?.('close', () => {
      if (!closingDialog) finishClosedDialog();
    });

    host.append(openBtn, dialog, liveEl);
  }

  function renderContents(detail: InventoryHudDetail): void {
    if (!slotsEl || !selectedInfoEl || !consumeBtn || !dropBtn || !overflowBtn || !recipesEl) {
      return;
    }
    const indexedSlots = detail.slots.map((slot, index) => ({ slot, index }));
    const filteredSlots = indexedSlots.filter(({ slot }) => {
      if (filter === 'terrain-gear') return slot.kind === 'terrain' || slot.kind === 'gear';
      if (filter === 'flora-salvage') {
        return slot.kind === 'flora' || slot.kind === 'salvage' || slot.kind === 'ration';
      }
      return true;
    });

    if (selectedSlotIndex < 0 || selectedSlotIndex >= detail.slots.length) {
      selectedSlotIndex = 0;
    }
    const selected = detail.slots[selectedSlotIndex] ?? null;

    slotsEl.replaceChildren();
    for (const { slot: s, index } of filteredSlots) {
      const isSelected = selectedSlotIndex === index;
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-inv-slot',
          'data-slot': String(index),
          'aria-pressed': isSelected ? 'true' : 'false',
        },
        h(
          'div',
          { class: 'aw-inv-slot-top' },
          h('span', undefined, s.label),
          h('span', undefined, `×${s.count}`),
        ),
        h(
          'div',
          { class: 'aw-inv-slot-meta' },
          h('span', undefined, UI_INVENTORY_KIND_LABELS[s.kind]),
          h('span', undefined, formatWeightKg(s.totalWeightKg)),
        ),
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        if (destroyed) return;
        selectedSlotIndex = index;
        if (lastDetail) renderContents(lastDetail);
      });
      slotsEl.appendChild(btn);
    }

    if (selected) {
      setText(
        selectedInfoEl,
        `${selected.label} · ${selected.count}/${selected.maxStack} (${formatWeightKg(selected.unitWeightKg)} ea)`,
      );
      consumeBtn.disabled = !isConsumableKind(selected);
      dropBtn.disabled = false;
    } else {
      setText(selectedInfoEl, 'Pack empty — gather flora, rock, or builders’ salvage.');
      consumeBtn.disabled = true;
      dropBtn.disabled = true;
    }
    overflowBtn.hidden = !detail.overloaded;

    recipesEl.replaceChildren();
    for (const r of detail.recipes) {
      const ingText = r.inputs.map((i) => `${i.itemId} ×${i.count}`).join(' · ');
      const craftBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-inv-craft',
          'data-recipe-id': r.id,
        },
        'Craft',
      ) as HTMLButtonElement;
      craftBtn.disabled = !r.craftable;
      craftBtn.addEventListener('click', () => {
        if (!destroyed) emitAction({ action: 'craft', recipeId: r.id });
      });
      recipesEl.appendChild(
        h(
          'div',
          { class: 'aw-inv-recipe-card' },
          h(
            'div',
            { class: 'aw-inv-recipe-head' },
            h('span', undefined, `${r.label} (${r.station === 'shelter' ? 'Shelter' : 'Hand'})`),
            craftBtn,
          ),
          h(
            'div',
            { class: 'aw-inv-recipe-ing' },
            `${ingText} → +${r.outputCount} ${r.outputLabel}`,
          ),
        ),
      );
    }
  }

  function applySnapshot(rawDetail: InventoryHudDetail): void {
    if (destroyed) return;
    const detail = normalizeInventoryHudDetail(rawDetail);
    if (!detail) return;
    lastDetail = detail;
    if (!detail.active || detail.visible === false) {
      closeDialog();
      host.hidden = true;
      return;
    }
    buildDom();
    host.hidden = false;

    const loadBadge = formatLoadBadge(detail.weightKg, detail.maxWeightKg, detail.overloaded);
    const rawPct = Math.round((detail.weightKg / detail.maxWeightKg) * 100);
    const pct = Number.isFinite(rawPct) ? Math.min(100, Math.max(0, rawPct)) : 0;
    if (openSpan) {
      setText(
        openSpan,
        `Pack · ${detail.usedSlots}/${detail.maxSlots} · ${formatWeightKg(detail.weightKg)} · ${loadBadge}`,
      );
    }
    if (contextEl) {
      setText(contextEl, detail.sheltered ? 'Shelter Bench Ready' : 'Field Hand-Craft');
    }
    if (weightTextEl) {
      setText(
        weightTextEl,
        `${formatWeightKg(detail.weightKg)} / ${formatWeightKg(detail.maxWeightKg)}`,
      );
    }
    if (weightBarFill) {
      weightBarFill.style.width = `${pct}%`;
      setAttr(weightBarFill, 'data-load', loadBadge);
    }
    if (weightBarTrack) {
      setAttr(weightBarTrack, 'aria-valuenow', String(pct));
    }
    if (loadBadgeEl) {
      setAttr(loadBadgeEl, 'data-load', loadBadge);
      setText(loadBadgeEl, loadBadge);
    }

    renderContents(detail);

    if (detail.openDialog === true) openDialog();
    else if (detail.openDialog === false) closeDialog();

    if (liveEl && detail.statusMessage && detail.statusMessage !== lastMsg) {
      lastMsg = detail.statusMessage;
      setText(liveEl, detail.statusMessage);
    }
  }

  function onInventoryEvent(ev: Event): void {
    if (destroyed || !ev || typeof ev !== 'object') return;
    const clean = normalizeInventoryHudDetail((ev as CustomEvent).detail);
    if (!clean) return;
    applySnapshot(clean);
  }

  try {
    doc.addEventListener(INVENTORY_HUD_EVENT, onInventoryEvent);
  } catch {
    // Isolate minimal host documents without event listener support.
  }
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(INVENTORY_READY_EVENT));
    }
  } catch {
    // Isolate throwing replay listeners on mount.
  }

  return {
    applySnapshot,
    render() {
      // Strictly dormant: zero per-frame DOM updates.
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      built = false;
      lastDetail = null;
      lastMsg = '';
      try {
        doc.removeEventListener(INVENTORY_HUD_EVENT, onInventoryEvent);
      } catch {
        // Ignore teardown errors on minimal host documents.
      }
      closeDialog();
      if (headStyleOwned) {
        headStyleOwned = false;
        releaseHeadStyle(doc);
      }
      host.replaceChildren();
      host.hidden = true;
      openBtn = null;
      openSpan = null;
      dialog = null;
      contextEl = null;
      weightBarTrack = null;
      weightBarFill = null;
      weightTextEl = null;
      loadBadgeEl = null;
      slotsEl = null;
      selectedInfoEl = null;
      consumeBtn = null;
      dropBtn = null;
      overflowBtn = null;
      recipesEl = null;
      liveEl = null;
      tabBtns.clear();
      returnFocusEl = null;
    },
  };
}

const panel: Panel = {
  id: 'inventory',
  area: 'bottom-left',
  order: 67,
  mount({ el, api }) {
    return mountInventoryPanel(el, api);
  },
};

export default panel;
