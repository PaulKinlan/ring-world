// Dormant Wave M6-B Universe Star Chart & Builders' Gate Jump panel (`?flags=system-space`, #1393).
// Strictly hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `UNIVERSE_CHART_EVENT`. Zero `@arcward/sim` imports.
import { h, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import { renderUniverseChartSvg } from './svg.ts';
import {
  formatDistanceLy,
  formatStarRangeAu,
  normalizeUniverseChartDetail,
  UI_UNIVERSE_MODE_LABELS,
  UNIVERSE_CHART_ACTION_EVENT,
  UNIVERSE_CHART_EVENT,
  UNIVERSE_CHART_READY_EVENT,
  type UniverseChartActionDetail,
  type UniverseChartPanelDetail,
  type UniverseSystemEntry,
} from './types.ts';

const STYLE_ID = 'aw-universe-chart-style';

export const UNIVERSE_CHART_CSS = `
.aw-panel.aw-p-universe-chart {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-universe-chart[hidden],
.aw-clean .aw-panel.aw-p-universe-chart,
html.aw-clean .aw-panel.aw-p-universe-chart,
body.aw-clean .aw-panel.aw-p-universe-chart,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-universe-chart,
.aw-ui.aw-clean .aw-panel.aw-p-universe-chart {
  display: none;
}
.aw-ui button.aw-uchart-open,
button.aw-uchart-open {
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
.aw-ui button.aw-uchart-open:hover:not(:disabled),
button.aw-uchart-open:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #baefff;
}
dialog.aw-uchart-dialog {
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
/* #3053 / #3088 HUD-yield clearance so open dialog respects active top pills & bottom captions/toast. */
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 328px);
}
dialog.aw-uchart-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-uchart-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem;
}
.aw-uchart-title {
  margin: 0;
  font-size: 1.08em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-uchart-sub {
  margin: 0.25rem 0 0.65rem;
  font-size: 0.82em;
  color: #cbd7ea;
  font-variant-numeric: tabular-nums;
}
.aw-uchart-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
  gap: 0.75rem;
}
@media (max-width: 660px) {
  .aw-uchart-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
.aw-uchart-map-pane,
.aw-uchart-list-pane {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.6rem 0.7rem;
  border-radius: 0.55em;
  background: #121826;
  border: 1px solid #33425c;
}
.aw-uchart-svg {
  display: block;
  width: 100%;
  height: 9.5rem;
  border-radius: 0.38em;
  background: #090d16;
  border: 1px solid #2b3952;
}
.aw-uchart-systems {
  display: flex;
  flex-direction: column;
  gap: 0.32rem;
  max-height: 12.5rem;
  overflow-y: auto;
}
.aw-ui button.aw-uchart-sys-btn,
button.aw-uchart-sys-btn {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  align-items: stretch;
  width: 100%;
  gap: 0.14rem;
  padding: 0.42rem 0.55rem;
  border-radius: 0.44em;
  border: 1px solid #3c4d6b;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  text-align: left;
  cursor: pointer;
}
.aw-ui button.aw-uchart-sys-btn:hover:not(:disabled),
button.aw-uchart-sys-btn:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #93e5ff;
}
.aw-ui button.aw-uchart-sys-btn[aria-pressed="true"],
button.aw-uchart-sys-btn[aria-pressed="true"] {
  background: #182b3a;
  background-color: #182b3a;
  border-color: #67e8f9;
}
.aw-uchart-sys-top {
  display: flex;
  justify-content: space-between;
  gap: 0.35rem;
  font-weight: 700;
  font-size: 0.85em;
}
.aw-uchart-sys-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  font-size: 0.74em;
  color: #cbd7ea;
}
.aw-uchart-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.42rem;
  margin-top: 0.25rem;
}
.aw-ui button.aw-uchart-close,
button.aw-uchart-close,
.aw-ui button.aw-uchart-launch,
button.aw-uchart-launch {
  padding: 0.34em 0.72em;
  border-radius: 0.44em;
  border: 1px solid #596c8c;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.8em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-uchart-close:hover:not(:disabled),
button.aw-uchart-close:hover:not(:disabled),
.aw-ui button.aw-uchart-launch:hover:not(:disabled),
button.aw-uchart-launch:hover:not(:disabled) {
  background: #1f2a40;
  background-color: #1f2a40;
  border-color: #93e5ff;
}
.aw-ui button.aw-uchart-jump,
button.aw-uchart-jump {
  padding: 0.36em 0.82em;
  border-radius: 0.44em;
  border: 1px solid #ffd28a;
  background: #f0b65a;
  background-color: #f0b65a;
  color: #0b111c;
  font-size: 0.82em;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-uchart-jump:hover:not(:disabled),
button.aw-uchart-jump:hover:not(:disabled) {
  background: #ffc872;
  background-color: #ffc872;
}
.aw-ui button.aw-uchart-jump:disabled,
button.aw-uchart-jump:disabled {
  background: #232c3d;
  background-color: #232c3d;
  color: #9ba8bf;
  border-color: #414e66;
  cursor: not-allowed;
}
@media (prefers-reduced-motion: no-preference) {
  dialog.aw-uchart-dialog[open] {
    opacity: 1;
    translate: 0 0;
    transition: opacity 0.16s ease, translate 0.16s ease;
  }
  @starting-style {
    dialog.aw-uchart-dialog[open] {
      opacity: 0.01;
      translate: 0 8px;
    }
  }
}
@supports (content-visibility: auto) {
  .aw-ui button.aw-uchart-sys-btn,
  button.aw-uchart-sys-btn {
    content-visibility: auto;
    contain-intrinsic-size: auto 52px;
  }
}
@supports (reading-flow: grid-rows) {
  .aw-uchart-layout {
    reading-flow: grid-rows;
  }
}
@supports (text-box: trim-both cap alphabetic) {
  .aw-ui button.aw-uchart-open,
  button.aw-uchart-open,
  .aw-ui button.aw-uchart-close,
  button.aw-uchart-close,
  .aw-ui button.aw-uchart-launch,
  button.aw-uchart-launch,
  .aw-ui button.aw-uchart-jump,
  button.aw-uchart-jump {
    text-box: trim-both cap alphabetic;
  }
}
@supports (color: contrast-color(red)) {
  .aw-ui button.aw-uchart-jump,
  button.aw-uchart-jump {
    color: contrast-color(#f0b65a);
  }
  .aw-ui button.aw-uchart-jump:hover:not(:disabled),
  button.aw-uchart-jump:hover:not(:disabled) {
    color: contrast-color(#ffc872);
  }
}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-uchart-dialog,
  .aw-ui button.aw-uchart-open,
  .aw-ui button.aw-uchart-close,
  .aw-ui button.aw-uchart-launch,
  .aw-ui button.aw-uchart-sys-btn,
  .aw-ui button.aw-uchart-jump {
    transition: none;
    animation: none;
    translate: none;
  }
}
.aw-ui button.aw-uchart-open:focus-visible,
.aw-ui button.aw-uchart-close:focus-visible,
.aw-ui button.aw-uchart-launch:focus-visible,
.aw-ui button.aw-uchart-sys-btn:focus-visible,
.aw-ui button.aw-uchart-jump:focus-visible {
  outline: 2px solid #93e5ff;
  outline-offset: 2px;
}
@media (forced-colors: active) {
  dialog.aw-uchart-dialog,
  .aw-uchart-map-pane,
  .aw-uchart-list-pane,
  .aw-uchart-svg {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid ButtonText;
  }
  .aw-uchart-title,
  .aw-uchart-sub {
    color: CanvasText;
  }
  .aw-ui button.aw-uchart-open,
  button.aw-uchart-open,
  .aw-ui button.aw-uchart-open:hover:not(:disabled),
  button.aw-uchart-open:hover:not(:disabled),
  .aw-ui button.aw-uchart-close,
  button.aw-uchart-close,
  .aw-ui button.aw-uchart-close:hover:not(:disabled),
  button.aw-uchart-close:hover:not(:disabled),
  .aw-ui button.aw-uchart-launch,
  button.aw-uchart-launch,
  .aw-ui button.aw-uchart-launch:hover:not(:disabled),
  button.aw-uchart-launch:hover:not(:disabled),
  .aw-ui button.aw-uchart-sys-btn,
  button.aw-uchart-sys-btn,
  .aw-ui button.aw-uchart-sys-btn:hover:not(:disabled),
  button.aw-uchart-sys-btn:hover:not(:disabled),
  .aw-ui button.aw-uchart-jump,
  button.aw-uchart-jump,
  .aw-ui button.aw-uchart-jump:hover:not(:disabled),
  button.aw-uchart-jump:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
    box-shadow: none;
  }
  .aw-uchart-sys-meta {
    color: inherit;
  }
  .aw-ui button.aw-uchart-sys-btn[aria-pressed="true"],
  button.aw-uchart-sys-btn[aria-pressed="true"],
  .aw-ui button.aw-uchart-sys-btn[aria-pressed="true"]:hover:not(:disabled),
  button.aw-uchart-sys-btn[aria-pressed="true"]:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-uchart-jump:disabled,
  button.aw-uchart-jump:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-uchart-open:focus-visible,
  .aw-ui button.aw-uchart-close:focus-visible,
  .aw-ui button.aw-uchart-launch:focus-visible,
  .aw-ui button.aw-uchart-sys-btn:focus-visible,
  .aw-ui button.aw-uchart-jump:focus-visible,
  button.aw-uchart-open:focus-visible,
  button.aw-uchart-close:focus-visible,
  button.aw-uchart-launch:focus-visible,
  button.aw-uchart-sys-btn:focus-visible,
  button.aw-uchart-jump:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = UNIVERSE_CHART_CSS;

interface StyleEntry {
  style: HTMLStyleElement;
  refs: number;
}

const STYLE_REFS = new WeakMap<Document, StyleEntry>();

function acquireStyle(doc: Document): boolean {
  if (!doc || typeof doc.getElementById !== 'function') return false;
  const existing = STYLE_REFS.get(doc);
  if (existing) {
    existing.refs++;
    if (!existing.style.isConnected) {
      const parent = doc.head ?? doc.documentElement;
      parent?.appendChild(existing.style);
    }
    return true;
  }
  const existingEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (existingEl) {
    STYLE_REFS.set(doc, { style: existingEl, refs: 1 });
    return true;
  }
  const parent = doc.head ?? doc.documentElement;
  if (!parent) return false;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  parent.appendChild(style);
  STYLE_REFS.set(doc, { style, refs: 1 });
  return true;
}

function releaseStyle(doc: Document): void {
  const entry = STYLE_REFS.get(doc);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    STYLE_REFS.delete(doc);
    entry.style.remove?.();
  }
}

export interface UniverseChartPanelHandle extends PanelInstance {
  readonly applySnapshot: (detail: UniverseChartPanelDetail) => void;
}

export interface UniverseChartMountOptions {
  readonly exitPointerLock?: () => void;
  readonly releaseGameInput?: () => void;
}

/**
 * Mount the dormant Wave M6-B Universe Star Chart & Builders' Gate Jump panel inside `host`.
 * Zero DOM nodes and zero `<style>` injection until activated via `UNIVERSE_CHART_EVENT`.
 */
export function mountUniverseChartPanel(
  host: HTMLElement,
  opts?: UniverseChartMountOptions,
): UniverseChartPanelHandle {
  const doc = host.ownerDocument;
  host.hidden = true;
  host.replaceChildren();

  let built = false;
  let ownsStyle = false;
  let destroyed = false;
  let selectedSystemId: string | null = null;
  let lastDetail: UniverseChartPanelDetail | null = null;
  let lastMsg = '';
  let returnFocusEl: HTMLElement | null = null;

  let openBtn: HTMLButtonElement | null = null;
  let openSpan: HTMLSpanElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let subEl: HTMLElement | null = null;
  let svgEl: SVGSVGElement | null = null;
  let systemsEl: HTMLElement | null = null;
  let inspectorEl: HTMLElement | null = null;
  let launchBtn: HTMLButtonElement | null = null;
  let jumpBtn: HTMLButtonElement | null = null;
  let liveEl: HTMLElement | null = null;

  function emitAction(detail: UniverseChartActionDetail): void {
    if (destroyed) return;
    try {
      doc.dispatchEvent(new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, { detail }));
    } catch {
      // A throwing host listener must not break the chart.
    }
  }

  function closeDialog(): void {
    if (!dialog) return;
    if (!dialog.open && !dialog.hasAttribute('open')) {
      dialog.removeAttribute('aria-modal');
      returnFocusEl = null;
      return;
    }
    if (typeof dialog.close === 'function' && dialog.open) {
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
    } else {
      dialog.removeAttribute('open');
    }
    dialog.removeAttribute('aria-modal');
    const target = returnFocusEl;
    returnFocusEl = null;
    if (!destroyed && target?.isConnected && typeof target.focus === 'function') {
      target.focus();
    }
  }

  function openDialog(): void {
    if (destroyed || !dialog) return;
    if (!dialog.open) {
      returnFocusEl = (doc.activeElement as HTMLElement | null) ?? openBtn;
      try {
        if (opts?.exitPointerLock) opts.exitPointerLock();
        else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
          doc.exitPointerLock();
        }
      } catch {
        // Ignore pointer lock exit errors when opening modal.
      }
      try {
        opts?.releaseGameInput?.();
      } catch {
        // Ignore input release errors when opening modal.
      }
      let modal = false;
      if (dialog.isConnected && typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
          modal = true;
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
      // Only claim modality when the browser really made the dialog modal.
      if (modal) dialog.setAttribute('aria-modal', 'true');
      else dialog.removeAttribute('aria-modal');
    }
  }

  function pickSelectedSystem(detail: UniverseChartPanelDetail): UniverseSystemEntry | null {
    if (!Array.isArray(detail.systems) || detail.systems.length === 0) return null;
    if (selectedSystemId) {
      const hit = detail.systems.find((s) => s.id === selectedSystemId);
      if (hit) return hit;
    }
    return (
      detail.systems.find((s) => s.id !== detail.currentSystemId && s.discovered) ??
      detail.systems.find((s) => s.id !== detail.currentSystemId) ??
      detail.systems[0] ??
      null
    );
  }

  function buildDom(): void {
    if (built || destroyed) return;
    built = true;
    ownsStyle = acquireStyle(doc);

    openSpan = h('span', undefined, 'Universe · 0/0') as HTMLSpanElement;
    openBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-uchart-open',
        'aria-label': 'Open Discovered Universe Star Chart',
      },
      openSpan,
    ) as HTMLButtonElement;
    openBtn.addEventListener('click', () => {
      if (!destroyed) openDialog();
    });

    const closeBtn = h(
      'button',
      { type: 'button', class: 'aw-uchart-close', 'aria-label': 'Close universe chart' },
      'Close',
    ) as HTMLButtonElement;
    closeBtn.addEventListener('click', () => {
      if (!destroyed) closeDialog();
    });

    subEl = h('p', { class: 'aw-uchart-sub' }, 'Whole-ring spin reveal & Builders’ Gates');

    svgEl = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svgEl.setAttribute('class', 'aw-uchart-svg');
    svgEl.setAttribute('viewBox', '0 0 260 150');
    svgEl.setAttribute('aria-hidden', 'true');

    inspectorEl = h('div', { class: 'aw-uchart-sub' }, 'Select a charted system');

    launchBtn = h(
      'button',
      { type: 'button', class: 'aw-uchart-launch' },
      'Launch Rim Port',
    ) as HTMLButtonElement;
    launchBtn.addEventListener('click', () => {
      if (destroyed || !lastDetail) return;
      emitAction({
        action: lastDetail.mode === 'on-ring' ? 'launch-rim-port' : 'return-rim-port',
      });
    });

    jumpBtn = h(
      'button',
      { type: 'button', class: 'aw-uchart-jump', disabled: true },
      'Board Gate Jump',
    ) as HTMLButtonElement;
    jumpBtn.addEventListener('click', () => {
      if (destroyed || !lastDetail) return;
      const sel = pickSelectedSystem(lastDetail);
      if (!sel || sel.id === lastDetail.currentSystemId || !sel.discovered) return;
      const method =
        sel.gateLinked && lastDetail.gateNearby
          ? 'gate'
          : lastDetail.hasJumpDrive
            ? 'jump-drive'
            : null;
      if (!method) return;
      emitAction({ action: 'jump-system', systemId: sel.id, method });
    });

    systemsEl = h('div', { class: 'aw-uchart-systems' });
    liveEl = h('div', { class: 'aw-sr-only', 'aria-live': 'polite' }, '');

    dialog = doc.createElement('dialog');
    dialog.className = 'aw-uchart-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-label', 'Discovered Universe Star Chart');
    dialog.append(
      h(
        'div',
        { class: 'aw-uchart-head' },
        h('h2', { class: 'aw-uchart-title' }, 'Discovered Universe Chart'),
        closeBtn,
      ),
      subEl,
      h(
        'div',
        { class: 'aw-uchart-layout' },
        h(
          'div',
          { class: 'aw-uchart-map-pane' },
          svgEl,
          inspectorEl,
          h('div', { class: 'aw-uchart-actions' }, launchBtn, jumpBtn),
        ),
        h('div', { class: 'aw-uchart-list-pane' }, systemsEl),
      ),
    );
    dialog.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      closeDialog();
    });

    host.append(openBtn, dialog, liveEl);
  }

  function renderContents(detail: UniverseChartPanelDetail): void {
    if (!svgEl || !systemsEl || !inspectorEl || !launchBtn || !jumpBtn) return;
    const sel = pickSelectedSystem(detail);
    selectedSystemId = sel?.id ?? null;

    renderUniverseChartSvg(doc, svgEl, detail.systems, detail.currentSystemId, selectedSystemId);

    systemsEl.replaceChildren();
    for (const s of detail.systems) {
      const isSelected = sel?.id === s.id;
      const badge =
        s.id === detail.currentSystemId
          ? 'Current'
          : s.gateLinked
            ? 'Gate Linked'
            : s.discovered
              ? 'Charted'
              : 'Uncharted';
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-uchart-sys-btn',
          'data-system-id': s.id,
          'aria-pressed': isSelected ? 'true' : 'false',
        },
        h(
          'div',
          { class: 'aw-uchart-sys-top' },
          h('span', undefined, s.discovered ? s.name : 'Uncharted Signal'),
          h('span', undefined, badge),
        ),
        h(
          'div',
          { class: 'aw-uchart-sys-meta' },
          h('span', undefined, `${s.starClass} · ${s.ringClass}`),
          h('span', undefined, formatDistanceLy(s.distanceLy)),
        ),
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        if (destroyed) return;
        selectedSystemId = s.id;
        emitAction({ action: 'select-system', systemId: s.id });
        if (lastDetail) renderContents(lastDetail);
      });
      systemsEl.appendChild(btn);
    }

    setText(launchBtn, detail.mode === 'on-ring' ? 'Launch From Rim Port' : 'Return to Rim Port');

    if (!sel) {
      setText(inspectorEl, 'No discovered ring systems yet.');
      jumpBtn.disabled = true;
      return;
    }

    const canGate = sel.discovered && sel.gateLinked && detail.gateNearby;
    const canDrive = sel.discovered && detail.hasJumpDrive;
    const sameSystem = sel.id === detail.currentSystemId;
    jumpBtn.disabled = sameSystem || (!canGate && !canDrive);
    setText(
      jumpBtn,
      canGate ? 'Board Gate Jump' : detail.hasJumpDrive ? 'Engage Jump Drive' : 'Gate Unavailable',
    );
    setText(
      inspectorEl,
      `${sel.discovered ? sel.name : 'Uncharted'} · ${sel.starClass} ${sel.ringClass} · ${formatDistanceLy(sel.distanceLy)} · ${sel.address}`,
    );
  }

  function applySnapshot(raw: UniverseChartPanelDetail): void {
    if (destroyed) return;
    // Direct callers get the same validation as the document event (null, arrays,
    // NaN/Infinity, prototype keys); normalizing a normalized detail is a no-op.
    const detail = normalizeUniverseChartDetail(raw);
    if (!detail) return;
    lastDetail = detail;
    if (!detail.active) {
      closeDialog();
      host.hidden = true;
      return;
    }
    buildDom();
    host.hidden = false;

    const discoveredCount = detail.systems.filter((s) => s.discovered).length;
    if (openSpan) {
      setText(
        openSpan,
        `Universe · ${discoveredCount}/${detail.systems.length} · ${formatStarRangeAu(detail.starRangeAu)}`,
      );
    }
    if (subEl) {
      setText(
        subEl,
        `${UI_UNIVERSE_MODE_LABELS[detail.mode]} · ${detail.currentSystemName} · ${Math.round(detail.speedKms).toLocaleString('en-US')} km/s · ${formatStarRangeAu(detail.starRangeAu)}`,
      );
    }

    renderContents(detail);

    if (detail.openDialog === true) openDialog();
    else if (detail.openDialog === false) closeDialog();

    const msgKey = detail.statusMessage ?? detail.mode;
    if (liveEl && msgKey !== lastMsg) {
      lastMsg = msgKey;
      setText(
        liveEl,
        detail.statusMessage ??
          `${UI_UNIVERSE_MODE_LABELS[detail.mode]} at ${formatStarRangeAu(detail.starRangeAu)}.`,
      );
    }
  }

  function onChartEvent(ev: Event): void {
    if (destroyed || !ev || typeof ev !== 'object') return;
    applySnapshot((ev as CustomEvent<UniverseChartPanelDetail>).detail);
  }

  try {
    doc.addEventListener(UNIVERSE_CHART_EVENT, onChartEvent);
  } catch {
    // Ignore host document listener attachment failures.
  }
  try {
    doc.dispatchEvent(new CustomEvent(UNIVERSE_CHART_READY_EVENT));
  } catch {
    // Best-effort replay request; a throwing host listener must not abort mount.
  }

  return {
    applySnapshot,
    render() {
      // Strictly dormant: zero per-frame DOM updates.
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        doc.removeEventListener(UNIVERSE_CHART_EVENT, onChartEvent);
      } catch {
        // Ignore host document listener removal failures.
      }
      closeDialog();
      host.replaceChildren();
      host.hidden = true;
      built = false;
      if (ownsStyle) {
        ownsStyle = false;
        releaseStyle(doc);
      }
      selectedSystemId = null;
      lastDetail = null;
      lastMsg = '';
      openBtn = null;
      openSpan = null;
      dialog = null;
      subEl = null;
      svgEl = null;
      systemsEl = null;
      inspectorEl = null;
      launchBtn = null;
      jumpBtn = null;
      liveEl = null;
      returnFocusEl = null;
    },
  };
}

const panel: Panel = {
  id: 'universe-chart',
  area: 'bottom-left',
  order: 76,
  mount({ el, api }) {
    return mountUniverseChartPanel(el, api);
  },
};

export default panel;
