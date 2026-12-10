// Accessible M5 Opt-In Survival Field Operations & Craft Progression Drawer (`?flags=survival`).
// Zero `innerHTML`, zero `!important`, `#5106`- & `pr-quality-guards`-clean CSS,
// WCAG 2.2 AA (`>= 4.5:1`), full `@media (forced-colors: active)` system colors,
// collision-free `Alt+Shift+B` toggle, guarded capture-phase `Escape`, Clean View safe, idempotent `stop()`.
import { INVENTORY_ACTION_EVENT, type InventoryActionDetail } from '@arcward/sim';
import {
  SURVIVAL_FIELD_ACTION_EVENT,
  SURVIVAL_FIELD_TOGGLE_KEY,
  type SurvivalFieldActionDetail,
  type SurvivalFieldActionKind,
  type SurvivalProgressionSnapshot,
} from './progression.ts';

const STYLE_ATTR = 'data-aw-survival-field-style';

export const SURVIVAL_FIELD_HUD_CSS = `
.aw-sf-trigger {
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100vw - 24px);
  box-sizing: border-box;
  z-index: var(--aw-z-hud-pill, 15);
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.52);
  border-radius: 999px;
  background: rgba(12, 18, 28, 0.94);
  color: #f8fafc;
  padding: 6px 12px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  min-height: 32px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-sf-trigger:hover {
  background: rgba(20, 32, 48, 0.98);
  border-color: #7dd3fc;
}
:where(body:has(.aw-oneill-pill:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-first-light:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-live-presence:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-mcpc-trigger:not([hidden]))) .aw-sf-trigger {
  top: 108px;
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-live-presence:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-first-light:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-sf-trigger {
  top: 152px;
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-sf-trigger,
:where(body:has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-sf-trigger {
  top: 196px;
}
html.aw-clean .aw-sf-trigger,
body.aw-clean .aw-sf-trigger,
.aw-clean .aw-sf-trigger,
.aw-ui.aw-clean .aw-sf-trigger,
body:has(.aw-ui.aw-clean) .aw-sf-trigger,
html.aw-clean dialog.aw-sf-dialog,
body.aw-clean dialog.aw-sf-dialog,
.aw-clean dialog.aw-sf-dialog,
.aw-ui.aw-clean dialog.aw-sf-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-sf-dialog {
  display: none;
}
.aw-sf-trigger:focus-visible,
.aw-sf-btn:focus-visible,
.aw-sf-btn-primary:focus-visible,
.aw-sf-craft-btn:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
dialog.aw-sf-dialog {
  box-sizing: border-box;
  width: min(600px, calc(100vw - 28px));
  max-width: calc(100vw - 20px);
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.45);
  background: #0c121a;
  color: #f1f5f9;
  padding: 16px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
}
@media (max-width: 600px) {
  dialog.aw-sf-dialog {
    width: min(600px, calc(100vw - 20px));
    padding: 12px;
    max-height: calc(100dvh - 80px);
  }
}
dialog.aw-sf-dialog::backdrop {
  background: rgba(2, 6, 14, 0.68);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-sf-dialog,
:where(body:has(.aw-toast.aw-show)) dialog.aw-sf-dialog {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-sf-dialog,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-sf-dialog {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-sf-dialog {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-sf-dialog {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-sf-dialog,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-sf-dialog {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-sf-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-sf-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.aw-sf-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-sf-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.aw-sf-badge {
  font-size: 11px;
  font-weight: 600;
  color: #e0f2fe;
  background: #10253c;
  border: 1px solid rgba(125, 211, 252, 0.45);
  border-radius: 999px;
  padding: 2px 8px;
}
.aw-sf-meta {
  font-size: 12px;
  color: #cbd5e1;
  margin: 0 0 10px 0;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.aw-sf-section {
  margin-top: 12px;
}
.aw-sf-section-title {
  margin: 0 0 8px 0;
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #e2e8f0;
}
.aw-sf-actions-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 8px;
}
.aw-sf-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.48);
  border-radius: 8px;
  background: #1e293b;
  color: #f8fafc;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  min-height: 34px;
  text-align: left;
}
.aw-sf-btn:hover:not(:disabled) {
  background: #334155;
  border-color: #7dd3fc;
}
.aw-sf-btn:disabled {
  background: #172030;
  color: #94a3b8;
  border-color: rgba(148, 163, 184, 0.24);
  cursor: not-allowed;
}
.aw-sf-btn-primary {
  appearance: none;
  border: 1px solid #7dd3fc;
  border-radius: 8px;
  background: #075985;
  color: #f8fafc;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  min-height: 34px;
  text-align: left;
}
.aw-sf-btn-primary:hover:not(:disabled) {
  background: #0369a1;
  border-color: #bae6fd;
}
.aw-sf-btn-primary:disabled {
  background: #172030;
  color: #94a3b8;
  border-color: rgba(148, 163, 184, 0.24);
  cursor: not-allowed;
}
.aw-sf-recipe-list,
.aw-sf-milestone-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-sf-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: #111b2b;
  font-size: 12px;
  min-width: 0;
}
.aw-sf-row > div {
  min-width: 0;
}
.aw-sf-row-label {
  font-weight: 600;
  color: #f8fafc;
  overflow-wrap: anywhere;
}
.aw-sf-row-detail {
  color: #cbd5e1;
  font-size: 11px;
  overflow-wrap: anywhere;
}
.aw-sf-craft-btn {
  appearance: none;
  border: 1px solid #7dd3fc;
  border-radius: 7px;
  background: #075985;
  color: #f8fafc;
  padding: 4px 10px;
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
  min-height: 28px;
  white-space: nowrap;
}
.aw-sf-craft-btn:hover:not(:disabled) {
  background: #0369a1;
}
.aw-sf-craft-btn:disabled {
  background: #172030;
  color: #94a3b8;
  border-color: rgba(148, 163, 184, 0.24);
  cursor: not-allowed;
}
.aw-sf-pill-done {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  background: #064e3b;
  color: #ecfdf5;
  border: 1px solid #6ee7b7;
}
.aw-sf-pill-open {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  background: #1e293b;
  color: #e2e8f0;
  border: 1px solid rgba(148, 163, 184, 0.45);
}
.aw-sf-status {
  margin-top: 10px;
  min-height: 18px;
  font-size: 12px;
  color: #fde68a;
  overflow-wrap: anywhere;
}
@media (max-width: 600px) {
  .aw-sf-trigger,
  .aw-sf-btn,
  .aw-sf-btn-primary,
  .aw-sf-craft-btn {
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-sf-trigger,
  .aw-sf-btn,
  .aw-sf-btn-primary,
  .aw-sf-craft-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-sf-dialog,
  .aw-sf-row,
  .aw-sf-badge,
  .aw-sf-pill-open {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-sf-title,
  .aw-sf-meta,
  .aw-sf-section-title,
  .aw-sf-row-label,
  .aw-sf-row-detail,
  .aw-sf-status {
    color: CanvasText;
  }
  .aw-sf-pill-done {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border: 1px solid Highlight;
  }
  .aw-sf-trigger,
  .aw-sf-trigger:hover,
  .aw-sf-btn,
  .aw-sf-btn:hover:not(:disabled),
  .aw-sf-btn-primary,
  .aw-sf-btn-primary:hover:not(:disabled),
  .aw-sf-craft-btn,
  .aw-sf-craft-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-sf-trigger:disabled,
  .aw-sf-btn:disabled,
  .aw-sf-btn-primary:disabled,
  .aw-sf-craft-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-sf-trigger:hover,
  .aw-sf-btn:hover:not(:disabled),
  .aw-sf-btn-primary:hover:not(:disabled),
  .aw-sf-craft-btn:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-sf-trigger:focus-visible,
  .aw-sf-btn:focus-visible,
  .aw-sf-btn-primary:focus-visible,
  .aw-sf-craft-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleRefCounts = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

function acquireStyle(doc: Document): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseStyle(doc);
  }
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ATTR, '1');
  style.textContent = SURVIVAL_FIELD_HUD_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1 });
  return () => releaseStyle(doc);
}

function releaseStyle(doc: Document): void {
  const rec = styleRefCounts.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleRefCounts.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already detached style elements.
    }
  }
}

function isCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    if (typeof doc.querySelector === 'function' && doc.querySelector('.aw-ui.aw-clean') !== null) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isEditableNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  }
  return false;
}

function shouldCloseOnEscape(
  ev: KeyboardEvent,
  doc: Document,
  ownDialog: HTMLDialogElement | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.code !== 'Escape' && ev.key !== 'Escape') return false;
  if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return false;
  if (isCleanViewActive(doc)) return false;
  if (typeof doc.querySelectorAll === 'function' && ownDialog) {
    const modals = Array.from(
      doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])'),
    );
    if (modals.length > 0) {
      const idx = modals.indexOf(ownDialog);
      if (idx < 0 || idx < modals.length - 1) return false;
    }
  }
  return true;
}

function shouldToggleDialog(
  ev: KeyboardEvent,
  doc: Document,
  ownDialog: HTMLDialogElement | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.code !== SURVIVAL_FIELD_TOGGLE_KEY) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (isEditableNode(ev.target) || isEditableNode(doc.activeElement)) return false;
  if (isCleanViewActive(doc)) return false;
  if (typeof doc.querySelector === 'function') {
    const openModal = doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])');
    if (openModal !== null && openModal !== ownDialog) return false;
  }
  return true;
}

export interface SurvivalFieldHudController {
  readonly open: boolean;
  setOpen(open: boolean): void;
  update(snapshot: SurvivalProgressionSnapshot): void;
  stop(): void;
}

export function mountSurvivalFieldHud(
  doc: Document,
  win: Window | null | undefined,
  onExitPointerLock?: () => void,
): SurvivalFieldHudController {
  let stopped = false;
  let dialogOpen = false;
  let releaseStyleFn: (() => void) | null = acquireStyle(doc);

  const triggerBtn = doc.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.className = 'aw-sf-trigger';
  triggerBtn.setAttribute('data-panel', 'survival-field');
  triggerBtn.setAttribute('aria-haspopup', 'dialog');
  triggerBtn.setAttribute('aria-expanded', 'false');
  triggerBtn.textContent = 'Field Craft · 0/5';

  const dialogEl = doc.createElement('dialog');
  dialogEl.className = 'aw-sf-dialog';
  dialogEl.setAttribute('aria-label', 'M5 Survival Field Craft & Progression');

  const head = doc.createElement('div');
  head.className = 'aw-sf-head';
  const headLeft = doc.createElement('div');
  const title = doc.createElement('h2');
  title.className = 'aw-sf-title';
  title.textContent = 'Survival Field Craft & Progression';
  const badgesEl = doc.createElement('div');
  badgesEl.className = 'aw-sf-badges';
  const biomeBadge = doc.createElement('span');
  biomeBadge.className = 'aw-sf-badge';
  biomeBadge.setAttribute('data-sf-badge', 'biome');
  const habitatBadge = doc.createElement('span');
  habitatBadge.className = 'aw-sf-badge';
  habitatBadge.setAttribute('data-sf-badge', 'habitat');
  const campBadge = doc.createElement('span');
  campBadge.className = 'aw-sf-badge';
  campBadge.setAttribute('data-sf-badge', 'camp');
  const relayBadge = doc.createElement('span');
  relayBadge.className = 'aw-sf-badge';
  relayBadge.setAttribute('data-sf-badge', 'relays');
  const liveEnvBadge = doc.createElement('span');
  liveEnvBadge.className = 'aw-sf-badge';
  liveEnvBadge.setAttribute('data-sf-badge', 'live-env');
  liveEnvBadge.hidden = true;
  badgesEl.append(biomeBadge, habitatBadge, campBadge, relayBadge, liveEnvBadge);
  headLeft.append(title, badgesEl);

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-sf-btn';
  closeBtn.textContent = 'Close';
  closeBtn.setAttribute('aria-label', 'Close Survival Field Craft');
  head.append(headLeft, closeBtn);

  const climateMeta = doc.createElement('p');
  climateMeta.className = 'aw-sf-meta';
  climateMeta.setAttribute('data-sf-climate', 'true');

  const actionsSec = doc.createElement('section');
  actionsSec.className = 'aw-sf-section';
  const actionsTitle = doc.createElement('h3');
  actionsTitle.className = 'aw-sf-section-title';
  actionsTitle.textContent = 'Field Operations';
  const actionsGrid = doc.createElement('div');
  actionsGrid.className = 'aw-sf-actions-grid';

  const makeActionBtn = (
    action: SurvivalFieldActionKind,
    label: string,
    primary = false,
  ): HTMLButtonElement => {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = primary ? 'aw-sf-btn-primary' : 'aw-sf-btn';
    btn.setAttribute('data-sf-action', action);
    btn.textContent = label;
    btn.addEventListener('click', () => {
      const detail: SurvivalFieldActionDetail = { action };
      doc.dispatchEvent(new CustomEvent(SURVIVAL_FIELD_ACTION_EVENT, { detail }));
    });
    return btn;
  };

  const forageBtn = makeActionBtn('forage', 'Forage Native Flora', true);
  const gatherBtn = makeActionBtn('gather', 'Gather Local Terrain', true);
  const salvageBtn = makeActionBtn('salvage', 'Salvage Builders’ Ruins', true);
  const torchBtn = makeActionBtn('light-torch', 'Light Ember Torch (0)');
  const beaconBtn = makeActionBtn('deploy-beacon', 'Deploy Shelter Beacon (0)');
  const relayBtn = makeActionBtn('repair-relay', 'Repair Transit Relay (0)');
  actionsGrid.append(forageBtn, gatherBtn, salvageBtn, torchBtn, beaconBtn, relayBtn);
  actionsSec.append(actionsTitle, actionsGrid);

  const craftSec = doc.createElement('section');
  craftSec.className = 'aw-sf-section';
  const craftTitle = doc.createElement('h3');
  craftTitle.className = 'aw-sf-section-title';
  craftTitle.textContent = 'Field & Shelter Recipes';
  const recipeListEl = doc.createElement('div');
  recipeListEl.className = 'aw-sf-recipe-list';
  recipeListEl.setAttribute('data-sf-recipes', 'true');
  craftSec.append(craftTitle, recipeListEl);

  const mileSec = doc.createElement('section');
  mileSec.className = 'aw-sf-section';
  const mileTitle = doc.createElement('h3');
  mileTitle.className = 'aw-sf-section-title';
  mileTitle.textContent = 'M5 Progression Milestones';
  const milestoneListEl = doc.createElement('div');
  milestoneListEl.className = 'aw-sf-milestone-list';
  milestoneListEl.setAttribute('data-sf-milestones', 'true');
  mileSec.append(mileTitle, milestoneListEl);

  const statusEl = doc.createElement('div');
  statusEl.className = 'aw-sf-status';
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  dialogEl.append(head, climateMeta, actionsSec, craftSec, mileSec, statusEl);

  const restoreFocus = (): void => {
    if (!isCleanViewActive(doc) && triggerBtn.isConnected !== false && !triggerBtn.hidden) {
      try {
        triggerBtn.focus();
      } catch {
        // Ignore focus errors in synthetic environments.
      }
    }
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const want = Boolean(next);
    if (want === dialogOpen) return;
    dialogOpen = want;
    triggerBtn.setAttribute('aria-expanded', dialogOpen ? 'true' : 'false');
    if (dialogOpen) {
      try {
        onExitPointerLock?.();
      } catch {
        // Ignore pointer lock exit errors.
      }
      try {
        if (typeof dialogEl.showModal === 'function' && !dialogEl.open) {
          dialogEl.showModal();
        } else {
          dialogEl.setAttribute('open', '');
        }
      } catch {
        dialogEl.setAttribute('open', '');
      }
    } else {
      try {
        if (typeof dialogEl.close === 'function' && dialogEl.open) {
          dialogEl.close();
        } else {
          dialogEl.removeAttribute('open');
        }
      } catch {
        dialogEl.removeAttribute('open');
      }
      restoreFocus();
    }
  };

  const onTriggerClick = (): void => setOpen(!dialogOpen);
  const onCloseClick = (): void => setOpen(false);
  const onDialogClick = (ev: Event): void => {
    if (ev.target !== dialogEl || !dialogOpen) return;
    const me = ev as MouseEvent;
    if (
      typeof dialogEl.getBoundingClientRect === 'function' &&
      typeof me.clientX === 'number' &&
      typeof me.clientY === 'number'
    ) {
      const rect = dialogEl.getBoundingClientRect();
      if (
        rect.width > 0 &&
        rect.height > 0 &&
        me.clientX >= rect.left &&
        me.clientX <= rect.right &&
        me.clientY >= rect.top &&
        me.clientY <= rect.bottom
      ) {
        return;
      }
    }
    setOpen(false);
  };
  const onDialogCancel = (ev: Event): void => {
    ev.preventDefault?.();
    setOpen(false);
  };
  const onDialogClose = (): void => {
    if (stopped || !dialogOpen) return;
    dialogOpen = false;
    triggerBtn.setAttribute('aria-expanded', 'false');
    restoreFocus();
  };
  const onWindowKeyDown = (ev: Event): void => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if ((ke.code === 'Escape' || ke.key === 'Escape') && dialogOpen) {
      if (!shouldCloseOnEscape(ke, doc, dialogEl)) return;
      ke.preventDefault?.();
      ke.stopPropagation?.();
      setOpen(false);
      return;
    }
    if (!shouldToggleDialog(ke, doc, dialogEl)) return;
    ke.preventDefault?.();
    setOpen(!dialogOpen);
  };

  triggerBtn.addEventListener('click', onTriggerClick);
  closeBtn.addEventListener('click', onCloseClick);
  dialogEl.addEventListener('click', onDialogClick);
  dialogEl.addEventListener('cancel', onDialogCancel);
  dialogEl.addEventListener('close', onDialogClose);
  win?.addEventListener?.('keydown', onWindowKeyDown, true);

  (doc.body ?? doc.documentElement)?.append(triggerBtn, dialogEl);

  const recipeRows = new Map<
    string,
    {
      row: HTMLDivElement;
      nameEl: HTMLDivElement;
      detailEl: HTMLDivElement;
      craftBtn: HTMLButtonElement;
    }
  >();
  const milestoneRows = new Map<
    string,
    {
      row: HTMLDivElement;
      nameEl: HTMLDivElement;
      detailEl: HTMLDivElement;
      pillEl: HTMLSpanElement;
    }
  >();

  const update = (snap: SurvivalProgressionSnapshot): void => {
    if (stopped) return;
    triggerBtn.hidden = !snap.active || !snap.visible;
    triggerBtn.textContent = `Field Craft · ${snap.completedMilestones}/${snap.totalMilestones}`;
    biomeBadge.textContent = `${snap.biomeLabel} (${snap.biomeHeatC >= 0 ? '+' : ''}${snap.biomeHeatC}°C)`;
    habitatBadge.textContent = snap.habitatLabel;
    campBadge.textContent = snap.sheltered
      ? snap.buildingSheltered
        ? (snap.hearthWarmth ?? 0) >= 0.25
          ? 'Hearth Shelter'
          : 'Modular Shelter'
        : `Sheltered · ${snap.activeCampLabel}`
      : `Camp ${snap.shelterDistanceM} m`;
    relayBadge.textContent = `Relays: ${snap.repairedRelayCount}`;
    const liveParts: string[] = [];
    if (snap.craftEnvelopeShielded && snap.craftEnvelopeRegime) {
      liveParts.push(`Cabin Shield · ${snap.craftEnvelopeRegime}`);
    }
    if (snap.seasonLabel && snap.seasonTempDeltaC !== undefined) {
      const sign = snap.seasonTempDeltaC >= 0 ? '+' : '';
      liveParts.push(`${snap.seasonLabel} ${sign}${Math.round(snap.seasonTempDeltaC)}°C`);
    }
    if (liveParts.length > 0) {
      liveEnvBadge.hidden = false;
      liveEnvBadge.textContent = liveParts.join(' · ');
    } else {
      liveEnvBadge.hidden = true;
      liveEnvBadge.textContent = '';
    }
    climateMeta.textContent = `${snap.climateHint}${snap.hasInsulatedCloak ? ' · Insulated Rim Cloak active' : ''}`;

    forageBtn.disabled = !snap.active || snap.onOptionBWindow;
    gatherBtn.disabled = !snap.active || snap.onOptionBWindow;
    salvageBtn.disabled = !snap.active || snap.onOptionBWindow;
    torchBtn.textContent = `Light Ember Torch (${snap.torchCount})`;
    torchBtn.disabled = !snap.active || snap.torchCount < 1;
    beaconBtn.textContent = `Deploy Shelter Beacon (${snap.beaconCount})`;
    beaconBtn.disabled = !snap.active || snap.onOptionBWindow || snap.beaconCount < 1;
    relayBtn.textContent = snap.currentSectorRepaired
      ? `Relay ${snap.currentSectorId} Online`
      : `Repair Transit Relay (${snap.relayKitCount})`;
    relayBtn.disabled =
      !snap.active || snap.onOptionBWindow || snap.currentSectorRepaired || snap.relayKitCount < 1;

    // Reconcile recipe rows in place by r.id so 2 Hz polls preserve Craft button DOM nodes & keyboard focus.
    const seenRecipes = new Set<string>();
    for (const r of snap.recipes) {
      seenRecipes.add(r.id);
      const reqText = r.inputs.map((inp) => `${inp.count}× ${inp.itemId}`).join(', ');
      const detailText = `${r.station === 'shelter' ? 'Shelter' : 'Hand'} · ${reqText}`;
      const existing = recipeRows.get(r.id);
      if (existing) {
        if (existing.nameEl.textContent !== r.label) existing.nameEl.textContent = r.label;
        if (existing.detailEl.textContent !== detailText)
          existing.detailEl.textContent = detailText;
        existing.craftBtn.disabled = !snap.active || !r.craftable;
        continue;
      }
      const row = doc.createElement('div');
      row.className = 'aw-sf-row';
      const left = doc.createElement('div');
      const nameEl = doc.createElement('div');
      nameEl.className = 'aw-sf-row-label';
      nameEl.textContent = r.label;
      const detailEl = doc.createElement('div');
      detailEl.className = 'aw-sf-row-detail';
      detailEl.textContent = detailText;
      left.append(nameEl, detailEl);

      const craftBtn = doc.createElement('button');
      craftBtn.type = 'button';
      craftBtn.className = 'aw-sf-craft-btn';
      craftBtn.setAttribute('data-sf-craft', r.id);
      craftBtn.textContent = 'Craft';
      craftBtn.disabled = !snap.active || !r.craftable;
      const recipeId = r.id;
      craftBtn.addEventListener('click', () => {
        const d: InventoryActionDetail = { action: 'craft', recipeId };
        doc.dispatchEvent(new CustomEvent(INVENTORY_ACTION_EVENT, { detail: d }));
      });
      row.append(left, craftBtn);
      recipeListEl.append(row);
      recipeRows.set(r.id, { row, nameEl, detailEl, craftBtn });
    }
    for (const [id, rec] of recipeRows) {
      if (!seenRecipes.has(id)) {
        rec.row.remove();
        recipeRows.delete(id);
      }
    }

    // Reconcile milestone rows in place by m.id so DOM stays stable across 2 Hz updates.
    const seenMilestones = new Set<string>();
    for (const m of snap.milestones) {
      seenMilestones.add(m.id);
      const pillClass = m.done ? 'aw-sf-pill-done' : 'aw-sf-pill-open';
      const pillText = m.done ? 'DONE' : 'OPEN';
      const existing = milestoneRows.get(m.id);
      if (existing) {
        if (existing.nameEl.textContent !== m.label) existing.nameEl.textContent = m.label;
        if (existing.detailEl.textContent !== m.detail) existing.detailEl.textContent = m.detail;
        if (existing.pillEl.className !== pillClass) existing.pillEl.className = pillClass;
        if (existing.pillEl.textContent !== pillText) existing.pillEl.textContent = pillText;
        continue;
      }
      const row = doc.createElement('div');
      row.className = 'aw-sf-row';
      row.setAttribute('data-sf-milestone', m.id);
      const left = doc.createElement('div');
      const nameEl = doc.createElement('div');
      nameEl.className = 'aw-sf-row-label';
      nameEl.textContent = m.label;
      const detailEl = doc.createElement('div');
      detailEl.className = 'aw-sf-row-detail';
      detailEl.textContent = m.detail;
      left.append(nameEl, detailEl);

      const pillEl = doc.createElement('span');
      pillEl.className = pillClass;
      pillEl.textContent = pillText;
      row.append(left, pillEl);
      milestoneListEl.append(row);
      milestoneRows.set(m.id, { row, nameEl, detailEl, pillEl });
    }
    for (const [id, rec] of milestoneRows) {
      if (!seenMilestones.has(id)) {
        rec.row.remove();
        milestoneRows.delete(id);
      }
    }

    statusEl.textContent = snap.notice;
  };

  return {
    get open() {
      return dialogOpen && !stopped;
    },
    setOpen,
    update,
    stop() {
      if (stopped) return;
      stopped = true;
      if (dialogOpen) {
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) dialogEl.close();
          else dialogEl.removeAttribute('open');
        } catch {
          // Ignore teardown close errors.
        }
      }
      dialogOpen = false;
      triggerBtn.removeEventListener('click', onTriggerClick);
      closeBtn.removeEventListener('click', onCloseClick);
      dialogEl.removeEventListener('click', onDialogClick);
      dialogEl.removeEventListener('cancel', onDialogCancel);
      dialogEl.removeEventListener('close', onDialogClose);
      win?.removeEventListener?.('keydown', onWindowKeyDown, true);
      try {
        triggerBtn.remove();
      } catch {
        // Ignore already detached nodes.
      }
      try {
        dialogEl.remove();
      } catch {
        // Ignore already detached nodes.
      }
      recipeRows.clear();
      milestoneRows.clear();
      releaseStyleFn?.();
      releaseStyleFn = null;
    },
  };
}
