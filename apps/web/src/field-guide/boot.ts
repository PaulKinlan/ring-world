// Live Naturalist & Astrophysics Field Guide (`?flags=field-guide`).
// Zero `innerHTML`, WCAG 2.2 AA (>= 4.5:1), `#5106`-clean CSS, bottom-center zero-overlap pill
// (`bottom: 14px; left: 50%; transform: translateX(-50%)` — clear of COMPASS, `.aw-lock-hint`,
// and corner HUDs on <= 1280px viewports), centered accessible `<dialog>`, collision-free
// `Alt+Shift+3` (`Digit3`), capture-phase `Escape` via shared `keyboard-guards.ts`, native
// `<dialog>` `close` sync, cross-tab `localStorage` sync, and full idempotent `stop()`.
import { floorMod, type RingPos } from '@arcward/core';
import type { App } from '../app.ts';
import {
  isCleanViewActive,
  type KeyboardGuardDocumentLike,
  shouldHandlePanelEscape,
} from '../keyboard-guards.ts';
import { tAt } from '../world.ts';
import {
  evaluateFieldGuideContext,
  FIELD_GUIDE_ENTRIES,
  FIELD_GUIDE_EVENT,
  FIELD_GUIDE_MILESTONES,
  FIELD_GUIDE_STORAGE_KEY,
  FIELD_GUIDE_WEATHER_EVENT,
  type FieldGuideContext,
  type FieldGuideMilestoneId,
  loadDiscoveredMilestones,
  normalizeDiscoveredMilestones,
  type StorageLike,
  saveDiscoveredMilestones,
  shouldToggleFieldGuide,
} from './entries.ts';

const STYLE_ID = 'aw-field-guide-style';
const DIALOG_ID = 'aw-field-guide-dialog';
const TITLE_ID = 'aw-field-guide-title';
const SUB_ID = 'aw-field-guide-sub';
const DEFAULT_SAMPLE_MS = 500;
const styleRefCounts = new WeakMap<Document, number>();

export const FIELD_GUIDE_CSS = `
.aw-fg-host {
  position: fixed;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 36;
  max-width: calc(100vw - 24px);
  pointer-events: none;
  font: 500 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6ff;
}
.aw-fg-pill {
  pointer-events: auto;
  appearance: none;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 999px;
  background: rgba(10, 16, 26, 0.88);
  color: #f0f6ff;
  font: inherit;
  padding: 6px 12px;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(8px);
}
.aw-fg-pill:hover,
.aw-fg-pill:focus-visible {
  background: rgba(18, 28, 44, 0.94);
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-fg-dialog {
  width: min(560px, calc(100vw - 28px));
  max-height: min(82vh, 680px);
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 14px;
  background: rgba(10, 16, 26, 0.95);
  color: #f0f6ff;
  padding: 16px;
  box-shadow: 0 18px 46px rgba(0, 0, 0, 0.56);
  font: 500 13px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  overflow-y: auto;
}
.aw-fg-dialog::backdrop {
  background: rgba(4, 8, 16, 0.62);
  backdrop-filter: blur(4px);
}
.aw-fg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}
.aw-fg-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #f4f9ff;
}
.aw-fg-sub {
  margin: 2px 0 0;
  font-size: 11px;
  color: #b8d4f0;
}
.aw-fg-btn {
  appearance: none;
  border: 1px solid rgba(190, 224, 255, 0.38);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.09);
  color: #f0f6ff;
  font: inherit;
  font-size: 12px;
  padding: 4px 10px;
  cursor: pointer;
}
.aw-fg-btn:hover,
.aw-fg-btn:focus-visible {
  background: rgba(255, 255, 255, 0.2);
  outline: 2px solid #93d5ff;
  outline-offset: 1px;
}
.aw-fg-sec-title {
  margin: 12px 0 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #93d5ff;
}
.aw-fg-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-fg-card {
  border: 1px solid rgba(176, 222, 255, 0.24);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aw-fg-card[data-live="true"] {
  border-color: rgba(110, 231, 183, 0.65);
  background: rgba(16, 62, 52, 0.34);
}
.aw-fg-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-fg-card-name {
  font-weight: 600;
  color: #f4f9ff;
}
.aw-fg-chip {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid rgba(176, 222, 255, 0.35);
  color: #c8def5;
}
.aw-fg-formula {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: #93d5ff;
}
.aw-fg-note {
  font-size: 11px;
  color: #86efac;
}
.aw-fg-body {
  margin: 0;
  font-size: 12px;
  color: #d9ebff;
}
.aw-fg-check-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 12px;
}
.aw-fg-milestones {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 6px;
  margin-top: 6px;
}
.aw-fg-ms {
  border: 1px solid rgba(176, 222, 255, 0.22);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-fg-ms[data-done="true"] {
  border-color: rgba(110, 231, 183, 0.55);
  background: rgba(16, 62, 52, 0.28);
}
.aw-fg-ms-title {
  font-size: 12px;
  font-weight: 600;
  color: #f4f9ff;
}
.aw-fg-ms-hint {
  font-size: 11px;
  color: #b8d4f0;
}
@media (prefers-reduced-motion: reduce) {
  .aw-fg-dialog,
  .aw-fg-pill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-fg-dialog {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid CanvasText;
  }
  .aw-fg-pill,
  .aw-fg-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-fg-card,
  .aw-fg-ms,
  .aw-fg-chip {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
}
html.aw-clean .aw-fg-host,
body:has(.aw-ui.aw-clean) .aw-fg-host,
.aw-clean .aw-fg-host {
  display: none;
}
`;

export interface AttachFieldGuideOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: StorageLike | null;
  readonly sampleMs?: number;
  readonly readGroundH?: (pos: Readonly<RingPos>) => number | undefined;
  readonly readDaylight?: () => number | undefined;
  readonly mountHud?: boolean;
}

export interface FieldGuideController {
  readonly open: boolean;
  setOpen(next: boolean): void;
  toggleOpen(): boolean;
  sampleNow(): FieldGuideContext;
  getContext(): FieldGuideContext;
  getDiscovered(): readonly FieldGuideMilestoneId[];
  resetDiscoveries(): void;
  stop(): void;
}

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

function acquireStyle(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && typeof doc.createElement === 'function') {
    try {
      const host = doc.head ?? doc.documentElement;
      const existing =
        typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
      if (host && typeof host.appendChild === 'function' && !existing) {
        const style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = FIELD_GUIDE_CSS;
        host.appendChild(style);
      }
    } catch {
      // Tolerate stub documents.
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefCounts.get(doc) ?? 0;
    if (cur <= 1) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById?.(STYLE_ID)?.remove?.();
      } catch {
        // Ignore cleanup errors.
      }
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

function dispatchDocEvent(doc: Document | null | undefined, name: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
    } else {
      doc.dispatchEvent({ type: name, detail } as unknown as Event);
    }
  } catch {
    // Isolate listener errors.
  }
}

function resolveWeatherSeverity(detail: unknown): string | null {
  if (!detail || typeof detail !== 'object') return null;
  const rec = detail as {
    severity?: unknown;
    stormCellDistM?: unknown;
    precipRate?: unknown;
    windSpeedMps?: unknown;
  };
  if (typeof rec.severity === 'string' && rec.severity.length > 0) {
    return rec.severity;
  }
  const hasDist = typeof rec.stormCellDistM === 'number' && Number.isFinite(rec.stormCellDistM);
  const hasPrecip = typeof rec.precipRate === 'number' && Number.isFinite(rec.precipRate);
  const hasWind = typeof rec.windSpeedMps === 'number' && Number.isFinite(rec.windSpeedMps);
  if (!hasDist && !hasPrecip && !hasWind) return null;
  if (hasDist && (rec.stormCellDistM as number) < 8_000) return 'warning';
  if (
    (hasPrecip && (rec.precipRate as number) >= 0.35) ||
    (hasWind && (rec.windSpeedMps as number) >= 14)
  ) {
    return 'watch';
  }
  return 'calm';
}

function defaultStorage(win: Window | null): StorageLike | null {
  try {
    return win?.localStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  } catch {
    return null;
  }
}

function clearNode(el: HTMLElement): void {
  if (!el || typeof el.removeChild !== 'function') return;
  while (el.firstChild) el.removeChild(el.firstChild);
}

function queryOtherModal(
  doc: Document,
  ownDialog: HTMLDialogElement | null,
  selector: string,
): unknown {
  try {
    if (typeof doc.querySelectorAll === 'function') {
      const nodes = doc.querySelectorAll(selector);
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (node && node !== ownDialog) return node;
      }
      return null;
    }
  } catch {
    // Fall through to querySelector when querySelectorAll throws on a stub.
  }
  try {
    if (typeof doc.querySelector === 'function') {
      const found = doc.querySelector(selector);
      return found && found !== ownDialog ? found : null;
    }
  } catch {
    // Tolerate throwing document.querySelector stubs.
  }
  return null;
}

function makeModalGuardDoc(
  doc: Document | null,
  getOwnDialog: () => HTMLDialogElement | null,
): KeyboardGuardDocumentLike | null {
  if (!doc) return null;
  return {
    get activeElement(): Element | null {
      try {
        return doc.activeElement ?? null;
      } catch {
        return null;
      }
    },
    get documentElement() {
      try {
        return doc.documentElement ?? null;
      } catch {
        return null;
      }
    },
    querySelector(selector: string): unknown {
      if (selector === 'dialog[open]' || selector === '[aria-modal="true"]:not([hidden])') {
        return queryOtherModal(doc, getOwnDialog(), selector);
      }
      try {
        return typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * Attaches the `?flags=field-guide` naturalist & astrophysics field guide controller.
 */
export function attachFieldGuide(
  app: App,
  opts: AttachFieldGuideOptions = {},
): FieldGuideController {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const storage = opts.storage !== undefined ? opts.storage : defaultStorage(win);
  const sampleMs =
    typeof opts.sampleMs === 'number' && Number.isFinite(opts.sampleMs) && opts.sampleMs >= 0
      ? opts.sampleMs
      : DEFAULT_SAMPLE_MS;
  const shouldMount = opts.mountHud !== false && doc != null;

  let stopped = false;
  let open = false;
  let stormSeverity = 'calm';
  let timer: ReturnType<typeof setInterval> | undefined;
  let releaseStyle: (() => void) | null = null;
  let discovered: FieldGuideMilestoneId[] = loadDiscoveredMilestones(storage);

  let hostEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let dialogEl: HTMLDialogElement | null = null;
  let subEl: HTMLParagraphElement | null = null;
  let liveListEl: HTMLDivElement | null = null;
  let allListEl: HTMLDivElement | null = null;
  let checklistTitleEl: HTMLHeadingElement | null = null;
  let milestonesEl: HTMLDivElement | null = null;

  const readCurrentContext = (): FieldGuideContext => {
    let live: ReturnType<NonNullable<App['readLiveView']>> | undefined;
    try {
      live = app.readLiveView?.();
    } catch {
      live = undefined;
    }
    const pos: RingPos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    let groundH: number | undefined;
    if (typeof opts.readGroundH === 'function') {
      try {
        groundH = opts.readGroundH(pos);
      } catch {
        groundH = undefined;
      }
    }
    let daylight: number | undefined;
    if (typeof opts.readDaylight === 'function') {
      try {
        daylight = opts.readDaylight();
      } catch {
        daylight = undefined;
      }
    } else if (app.spec) {
      try {
        const timeS = app.readCurrentView?.()?.timeS;
        if (typeof timeS === 'number' && Number.isFinite(timeS)) {
          const dayFrac = floorMod(tAt(app.spec, pos, timeS), 1);
          daylight = 0.5 - 0.5 * Math.cos(2 * Math.PI * dayFrac);
        }
      } catch {
        daylight = undefined;
      }
    }
    return evaluateFieldGuideContext({
      spec: app.spec,
      pos,
      groundH,
      daylight,
      stormSeverity,
    });
  };

  let latest: FieldGuideContext = readCurrentContext();

  const mergeDiscoveries = (incoming: readonly FieldGuideMilestoneId[]): boolean => {
    const prevCount = discovered.length;
    const merged = normalizeDiscoveredMilestones([...discovered, ...incoming]);
    if (merged.length !== prevCount) {
      discovered = merged;
      saveDiscoveredMilestones(storage, discovered);
      return true;
    }
    return false;
  };

  const renderCard = (
    container: HTMLDivElement,
    entryId: (typeof FIELD_GUIDE_ENTRIES)[number]['id'],
    isLive: boolean,
  ): void => {
    if (!doc) return;
    const entry = FIELD_GUIDE_ENTRIES.find((e) => e.id === entryId);
    if (!entry) return;
    const card = doc.createElement('article');
    card.className = 'aw-fg-card';
    card.setAttribute?.('data-live', String(isLive));

    const top = doc.createElement('div');
    top.className = 'aw-fg-card-top';
    const name = doc.createElement('span');
    name.className = 'aw-fg-card-name';
    name.textContent = entry.title;
    const chip = doc.createElement('span');
    chip.className = 'aw-fg-chip';
    chip.textContent = isLive ? `Live · ${entry.category}` : entry.category;
    top.appendChild(name);
    top.appendChild(chip);

    const formula = doc.createElement('div');
    formula.className = 'aw-fg-formula';
    formula.textContent = entry.formula;

    const body = doc.createElement('p');
    body.className = 'aw-fg-body';
    body.textContent = entry.summary;

    card.appendChild(top);
    card.appendChild(formula);
    const liveNote = latest.liveNotes[entry.id];
    if (liveNote) {
      const noteEl = doc.createElement('div');
      noteEl.className = 'aw-fg-note';
      noteEl.textContent = liveNote;
      card.appendChild(noteEl);
    }
    card.appendChild(body);
    container.appendChild(card);
  };

  const render = (): void => {
    if (stopped || !pillBtn) return;
    pillBtn.setAttribute('aria-expanded', String(open));
    pillBtn.textContent = `Field Guide · ${discovered.length}/${FIELD_GUIDE_MILESTONES.length} (Alt+Shift+3)`;

    if (
      !open ||
      !subEl ||
      !liveListEl ||
      !allListEl ||
      !checklistTitleEl ||
      !milestonesEl ||
      !doc
    ) {
      return;
    }
    subEl.textContent = latest.isCylinder
      ? `${latest.ringName} · O'Neill Cylinder (${latest.effectiveGravityG.toFixed(2)} g · ${latest.stripLabel})`
      : `${latest.ringName} · Open Ringworld (AGL ${Math.round(latest.aglM)} m)`;

    clearNode(liveListEl);
    const activeSet = new Set(latest.activeEntryIds);
    for (const id of latest.activeEntryIds) {
      renderCard(liveListEl, id, true);
    }

    checklistTitleEl.textContent = `Auto-Discovery Checklist (${discovered.length}/${FIELD_GUIDE_MILESTONES.length})`;
    clearNode(milestonesEl);
    const doneSet = new Set(discovered);
    for (const ms of FIELD_GUIDE_MILESTONES) {
      const done = doneSet.has(ms.id);
      const item = doc.createElement('div');
      item.className = 'aw-fg-ms';
      item.setAttribute?.('data-done', String(done));
      const t = doc.createElement('span');
      t.className = 'aw-fg-ms-title';
      t.textContent = `${done ? '✓' : '○'} ${ms.label}`;
      const h = doc.createElement('span');
      h.className = 'aw-fg-ms-hint';
      h.textContent = ms.hint;
      item.appendChild(t);
      item.appendChild(h);
      milestonesEl.appendChild(item);
    }

    clearNode(allListEl);
    for (const entry of FIELD_GUIDE_ENTRIES) {
      if (!activeSet.has(entry.id)) {
        renderCard(allListEl, entry.id, false);
      }
    }
  };

  const sampleNow = (): FieldGuideContext => {
    if (stopped) return latest;
    latest = readCurrentContext();
    mergeDiscoveries(latest.triggeredMilestones);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
    return latest;
  };

  const restorePillFocus = (): void => {
    if (isCleanViewActive(doc)) return;
    try {
      pillBtn?.focus?.();
    } catch {
      // Ignore focus errors on detached or stub buttons.
    }
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const target = Boolean(next);
    if (target === open) return;
    open = target;
    if (dialogEl) {
      if (open) {
        safeCall(() => dialogEl?.setAttribute?.('aria-modal', 'true'));
        try {
          if (typeof dialogEl.showModal === 'function') {
            if (!dialogEl.open) dialogEl.showModal();
          } else {
            dialogEl.setAttribute?.('open', '');
          }
        } catch {
          safeCall(() => dialogEl?.setAttribute?.('open', ''));
        }
      } else {
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) {
            dialogEl.close();
          } else {
            dialogEl.removeAttribute?.('open');
          }
        } catch {
          safeCall(() => dialogEl?.removeAttribute?.('open'));
        }
        safeCall(() => dialogEl?.removeAttribute?.('aria-modal'));
        restorePillFocus();
      }
    }
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };

  const toggleOpen = (): boolean => {
    setOpen(!open);
    return open;
  };

  const resetDiscoveries = (): void => {
    if (stopped) return;
    discovered = [];
    saveDiscoveredMilestones(storage, discovered);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };

  const onDialogClick = (ev: Event): void => {
    if (!ev || ev.target !== dialogEl || !dialogEl) return;
    const mouseEv = ev as MouseEvent;
    if (
      typeof dialogEl.getBoundingClientRect === 'function' &&
      typeof mouseEv.clientX === 'number' &&
      typeof mouseEv.clientY === 'number' &&
      mouseEv.detail !== 0
    ) {
      try {
        const rect = dialogEl.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) {
          const inside =
            mouseEv.clientX >= rect.left &&
            mouseEv.clientX <= rect.right &&
            mouseEv.clientY >= rect.top &&
            mouseEv.clientY <= rect.bottom;
          if (inside) return;
        }
      } catch {
        // Fall through to backdrop close if getBoundingClientRect throws on a stub.
      }
    }
    setOpen(false);
  };

  const onDialogCancel = (ev: Event): void => {
    ev?.preventDefault?.();
    setOpen(false);
  };

  const onDialogClose = (): void => {
    if (stopped) return;
    if (dialogEl?.open) return;
    safeCall(() => dialogEl?.removeAttribute?.('aria-modal'));
    if (!open) return;
    open = false;
    restorePillFocus();
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };

  if (shouldMount && doc && typeof doc.createElement === 'function') {
    let parent: Node | null = null;
    try {
      parent = doc.body ?? doc.documentElement ?? null;
    } catch {
      parent = null;
    }
    if (parent && typeof parent.appendChild === 'function') {
      releaseStyle = acquireStyle(doc);
      hostEl = doc.createElement('div');
      hostEl.className = 'aw-fg-host';
      hostEl.setAttribute?.('data-panel', 'field-guide');

      pillBtn = doc.createElement('button');
      pillBtn.type = 'button';
      pillBtn.className = 'aw-fg-pill';
      pillBtn.setAttribute?.('aria-expanded', 'false');
      pillBtn.setAttribute?.('aria-haspopup', 'dialog');
      pillBtn.setAttribute?.('aria-controls', DIALOG_ID);
      pillBtn.addEventListener?.('click', () => toggleOpen());
      hostEl.appendChild(pillBtn);

      dialogEl = doc.createElement('dialog');
      dialogEl.id = DIALOG_ID;
      dialogEl.className = 'aw-fg-dialog';
      dialogEl.setAttribute?.('aria-labelledby', TITLE_ID);
      dialogEl.setAttribute?.('aria-describedby', SUB_ID);
      dialogEl.addEventListener?.('click', onDialogClick);
      dialogEl.addEventListener?.('cancel', onDialogCancel);
      dialogEl.addEventListener?.('close', onDialogClose);

      const head = doc.createElement('div');
      head.className = 'aw-fg-head';
      const titleWrap = doc.createElement('div');
      const title = doc.createElement('h2');
      title.id = TITLE_ID;
      title.className = 'aw-fg-title';
      title.textContent = 'Naturalist & Astrophysics Field Guide';
      subEl = doc.createElement('p');
      subEl.id = SUB_ID;
      subEl.className = 'aw-fg-sub';
      titleWrap.appendChild(title);
      titleWrap.appendChild(subEl);

      const closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'aw-fg-btn';
      closeBtn.setAttribute?.('aria-label', 'Close Field Guide');
      closeBtn.textContent = 'Close';
      closeBtn.addEventListener?.('click', () => setOpen(false));
      head.appendChild(titleWrap);
      head.appendChild(closeBtn);

      const liveSecTitle = doc.createElement('h3');
      liveSecTitle.className = 'aw-fg-sec-title';
      liveSecTitle.textContent = 'Live Around You';
      liveListEl = doc.createElement('div');
      liveListEl.className = 'aw-fg-list';

      const checkHead = doc.createElement('div');
      checkHead.className = 'aw-fg-check-head';
      checklistTitleEl = doc.createElement('h3');
      checklistTitleEl.className = 'aw-fg-sec-title';
      const resetBtn = doc.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'aw-fg-btn';
      resetBtn.setAttribute?.('aria-label', 'Reset discovered milestones');
      resetBtn.textContent = 'Reset';
      resetBtn.addEventListener?.('click', () => resetDiscoveries());
      checkHead.appendChild(checklistTitleEl);
      checkHead.appendChild(resetBtn);
      milestonesEl = doc.createElement('div');
      milestonesEl.className = 'aw-fg-milestones';

      const refTitle = doc.createElement('h3');
      refTitle.className = 'aw-fg-sec-title';
      refTitle.textContent = 'Field Reference';
      allListEl = doc.createElement('div');
      allListEl.className = 'aw-fg-list';

      dialogEl.appendChild(head);
      dialogEl.appendChild(liveSecTitle);
      dialogEl.appendChild(liveListEl);
      dialogEl.appendChild(checkHead);
      dialogEl.appendChild(milestonesEl);
      dialogEl.appendChild(refTitle);
      dialogEl.appendChild(allListEl);

      parent.appendChild(hostEl);
      parent.appendChild(dialogEl);
    }
  }

  const modalGuardDoc = makeModalGuardDoc(doc, () => dialogEl);

  const onWindowKeyDown = (ev: Event): void => {
    if (stopped || !ev || typeof ev !== 'object') return;
    const keyEv = ev as KeyboardEvent;
    if (open && (keyEv.code === 'Escape' || keyEv.key === 'Escape')) {
      if (shouldHandlePanelEscape(keyEv, modalGuardDoc)) {
        keyEv.preventDefault?.();
        keyEv.stopPropagation?.();
        setOpen(false);
      }
      return;
    }
    if (!shouldToggleFieldGuide(keyEv, modalGuardDoc)) return;
    keyEv.preventDefault?.();
    toggleOpen();
  };
  safeCall(() => win?.addEventListener?.('keydown', onWindowKeyDown, true));

  const onWeather = (ev: Event): void => {
    if (stopped || !ev || typeof ev !== 'object') return;
    const nextSeverity = resolveWeatherSeverity((ev as CustomEvent<unknown>).detail);
    if (nextSeverity !== null) {
      stormSeverity = nextSeverity;
      sampleNow();
    }
  };
  safeCall(() => win?.addEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather));
  safeCall(() => doc?.addEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather));

  const onStorage = (ev: Event): void => {
    if (stopped || !ev || typeof ev !== 'object') return;
    const storageEv = ev as StorageEvent;
    if (storageEv.key !== null && storageEv.key !== FIELD_GUIDE_STORAGE_KEY) return;
    discovered = loadDiscoveredMilestones(storage);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };
  safeCall(() => win?.addEventListener?.('storage', onStorage));

  const offRing = app.onRingChange?.(() => {
    if (!stopped) sampleNow();
  });

  // Initial discovery & render.
  mergeDiscoveries(latest.triggeredMilestones);
  render();
  dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });

  if (sampleMs > 0) {
    timer = setInterval(() => {
      if (!stopped) sampleNow();
    }, sampleMs);
  }

  return {
    get open(): boolean {
      return open && !stopped;
    },
    setOpen,
    toggleOpen,
    sampleNow,
    getContext: () => latest,
    getDiscovered: () => [...discovered],
    resetDiscoveries,
    stop(): void {
      if (stopped) return;
      stopped = true;
      open = false;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      safeCall(offRing);
      safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
      safeCall(() => win?.removeEventListener?.('storage', onStorage));
      safeCall(() => win?.removeEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather));
      safeCall(() => doc?.removeEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather));
      safeCall(() => dialogEl?.removeEventListener?.('click', onDialogClick));
      safeCall(() => dialogEl?.removeEventListener?.('cancel', onDialogCancel));
      safeCall(() => dialogEl?.removeEventListener?.('close', onDialogClose));
      safeCall(() => dialogEl?.removeAttribute?.('aria-modal'));
      safeCall(() => {
        if (dialogEl?.open && typeof dialogEl.close === 'function') dialogEl.close();
      });
      safeCall(() => dialogEl?.remove?.());
      safeCall(() => hostEl?.remove?.());
      dialogEl = null;
      hostEl = null;
      pillBtn = null;
      subEl = null;
      liveListEl = null;
      allListEl = null;
      checklistTitleEl = null;
      milestonesEl = null;
      safeCall(releaseStyle);
      releaseStyle = null;
    },
  };
}
