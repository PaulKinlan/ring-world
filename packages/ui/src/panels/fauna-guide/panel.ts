// Dormant Creature Field Guide / Bestiary HUD panel (`?flags=fauna`, Wave M3-B #1624).
// Starts hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `FAUNA_GUIDE_EVENT`. Zero `style.ts` edits.
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import {
  FAUNA_GUIDE_ACTION_EVENT,
  FAUNA_GUIDE_EVENT,
  FAUNA_GUIDE_READY_EVENT,
  type FaunaGuideActionDetail,
  type FaunaGuideDetail,
  formatFaunaGuidePillLabel,
  type NormalizedFaunaGuideDetail,
  normalizeFaunaGuideDetail,
  summarizeScatterStatus,
} from './types.ts';

const STYLE_ID = 'aw-fauna-guide-style';

export const FAUNA_GUIDE_CSS = `
.aw-panel.aw-p-fauna-guide {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-fauna-guide[hidden],
.aw-clean .aw-panel.aw-p-fauna-guide,
html.aw-clean .aw-panel.aw-p-fauna-guide,
body.aw-clean .aw-panel.aw-p-fauna-guide,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-fauna-guide,
.aw-ui.aw-clean .aw-panel.aw-p-fauna-guide {
  display: none;
}
.aw-ui button.aw-fguide-open,
button.aw-fguide-open {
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
.aw-ui button.aw-fguide-open[data-fguide-alert="true"],
button.aw-fguide-open[data-fguide-alert="true"] {
  border-color: #ffd166;
  background: #2d1c10;
  background-color: #2d1c10;
  color: #fff6dc;
}
.aw-ui button.aw-fguide-open:hover:not(:disabled),
button.aw-fguide-open:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #baefff;
}
dialog.aw-fguide-dialog {
  box-sizing: border-box;
  width: min(46rem, calc(100dvw - 2rem));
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
/* #3053 / #3088 HUD-yield clearance so open dialog respects active top pills & bottom captions/toast. */
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-fguide-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-fguide-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-fguide-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-fguide-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-fguide-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-fguide-dialog {
  max-height: calc(100dvh - 328px);
}
dialog.aw-fguide-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-fguide-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}
.aw-fguide-title {
  margin: 0;
  font-size: 1.08em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-fguide-sub {
  margin: 0.2rem 0 0.65rem;
  font-size: 0.84em;
  color: #cbd7ea;
}
.aw-ui button.aw-fguide-close,
.aw-ui button.aw-fguide-action,
button.aw-fguide-close,
button.aw-fguide-action {
  padding: 0.38em 0.72em;
  border-radius: 0.45em;
  border: 1px solid #7292c0;
  background: #1a2438;
  background-color: #1a2438;
  color: #f4f7fc;
  font-size: 0.8em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-fguide-action[aria-pressed="true"],
button.aw-fguide-action[aria-pressed="true"] {
  border-color: #9be6ff;
  background: #16425b;
  background-color: #16425b;
  color: #f8fcff;
}
.aw-ui button.aw-fguide-action:disabled,
button.aw-fguide-action:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.aw-fguide-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
  gap: 0.45rem;
  margin-bottom: 0.75rem;
}
.aw-fguide-stat {
  padding: 0.48rem 0.6rem;
  border-radius: 0.55em;
  border: 1px solid #354768;
  background: #131b2b;
}
.aw-fguide-stat-label {
  font-size: 0.74em;
  color: #cbd7ea;
}
.aw-fguide-stat-val {
  margin-top: 0.14rem;
  font-size: 0.9em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-fguide-stat[data-fguide-scatter="true"] {
  border-color: #ffd166;
  background: #2d1c10;
}
.aw-fguide-stat[data-fguide-scatter="true"] .aw-fguide-stat-val {
  color: #ffd166;
}
.aw-fguide-layout {
  display: grid;
  grid-template-columns: minmax(14rem, 1.1fr) minmax(14rem, 0.9fr);
  gap: 0.65rem;
}
@media (max-width: 42rem) {
  .aw-fguide-layout {
    grid-template-columns: 1fr;
  }
}
.aw-fguide-list {
  display: flex;
  flex-direction: column;
  gap: 0.42rem;
  max-height: 17.5rem;
  overflow-y: auto;
  padding-right: 0.15rem;
}
.aw-ui button.aw-fguide-card,
button.aw-fguide-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.22rem;
  width: 100%;
  flex-shrink: 0;
  padding: 0.52rem 0.62rem;
  border-radius: 0.55em;
  border: 1px solid #485e82;
  background: #141f32;
  background-color: #141f32;
  color: #f4f7fc;
  text-align: left;
  cursor: pointer;
}
.aw-ui button.aw-fguide-card[aria-pressed="true"],
button.aw-fguide-card[aria-pressed="true"] {
  border-color: #9be6ff;
  background: #163a52;
  background-color: #163a52;
}
.aw-fguide-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
}
.aw-fguide-card-name {
  font-size: 0.9em;
  font-weight: 700;
  color: inherit;
}
.aw-fguide-badge {
  font-size: 0.72em;
  font-weight: 700;
  padding: 0.1em 0.44em;
  border-radius: 999px;
  border: 1px solid #5d7ea8;
  background: #0e1420;
  color: #bae6fd;
}
.aw-fguide-badge[data-alert="true"] {
  border-color: #ffd166;
  background: #2d161b;
  color: #ffd166;
}
.aw-fguide-card-meta {
  font-size: 0.77em;
  line-height: 1.32;
  color: #d1def0;
}
.aw-fguide-dossier {
  display: flex;
  flex-direction: column;
  gap: 0.48rem;
  padding: 0.68rem 0.78rem;
  border-radius: 0.6em;
  border: 1px solid #354768;
  background: #131b2b;
}
.aw-fguide-dossier-title {
  margin: 0;
  font-size: 0.98em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-fguide-kv {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.25rem 0.7rem;
  font-size: 0.8em;
}
.aw-fguide-kv-key {
  color: #bae6fd;
  font-weight: 600;
}
.aw-fguide-kv-val {
  color: #f4f7fc;
}
.aw-fguide-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  margin-top: 0.3rem;
}
.aw-fguide-status {
  margin-top: 0.55rem;
  font-size: 0.78em;
  color: #cbd7ea;
}
.aw-ui button.aw-fguide-open:focus-visible,
.aw-ui button.aw-fguide-close:focus-visible,
.aw-ui button.aw-fguide-action:focus-visible,
.aw-ui button.aw-fguide-card:focus-visible,
button.aw-fguide-open:focus-visible,
button.aw-fguide-close:focus-visible,
button.aw-fguide-action:focus-visible,
button.aw-fguide-card:focus-visible {
  outline: 2px solid #93e5ff;
  outline-offset: 2px;
}
${progressiveDialogCss('dialog.aw-fguide-dialog', [
  { selector: 'button.aw-fguide-card', intrinsicHeightPx: 72 },
])}
@media (prefers-reduced-motion: reduce) {
  .aw-ui button.aw-fguide-open,
  .aw-ui button.aw-fguide-close,
  .aw-ui button.aw-fguide-action,
  .aw-ui button.aw-fguide-card,
  dialog.aw-fguide-dialog,
  .aw-fguide-list {
    transition: none;
    animation: none;
    scale: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  dialog.aw-fguide-dialog,
  .aw-fguide-stat,
  .aw-fguide-stat[data-fguide-scatter="true"],
  .aw-fguide-dossier,
  .aw-fguide-badge,
  .aw-fguide-badge[data-alert="true"] {
    forced-color-adjust: auto;
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-fguide-title,
  .aw-fguide-sub,
  .aw-fguide-stat-label,
  .aw-fguide-stat-val,
  .aw-fguide-stat[data-fguide-scatter="true"] .aw-fguide-stat-val,
  .aw-fguide-dossier-title,
  .aw-fguide-kv-key,
  .aw-fguide-kv-val,
  .aw-fguide-status {
    color: CanvasText;
  }
  .aw-ui button.aw-fguide-open,
  button.aw-fguide-open,
  .aw-ui button.aw-fguide-open[data-fguide-alert="true"],
  button.aw-fguide-open[data-fguide-alert="true"],
  .aw-ui button.aw-fguide-open:hover:not(:disabled),
  button.aw-fguide-open:hover:not(:disabled),
  .aw-ui button.aw-fguide-close,
  button.aw-fguide-close,
  .aw-ui button.aw-fguide-action,
  button.aw-fguide-action,
  .aw-ui button.aw-fguide-card,
  button.aw-fguide-card {
    forced-color-adjust: auto;
    border: 2px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
    box-shadow: none;
  }
  .aw-fguide-card-meta {
    color: inherit;
  }
  .aw-ui button.aw-fguide-card[aria-pressed="true"],
  button.aw-fguide-card[aria-pressed="true"],
  .aw-ui button.aw-fguide-action[aria-pressed="true"],
  button.aw-fguide-action[aria-pressed="true"] {
    forced-color-adjust: auto;
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-ui button.aw-fguide-action:disabled,
  button.aw-fguide-action:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-fguide-open:focus-visible,
  .aw-ui button.aw-fguide-close:focus-visible,
  .aw-ui button.aw-fguide-action:focus-visible,
  .aw-ui button.aw-fguide-card:focus-visible,
  button.aw-fguide-open:focus-visible,
  button.aw-fguide-close:focus-visible,
  button.aw-fguide-action:focus-visible,
  button.aw-fguide-card:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = FAUNA_GUIDE_CSS;

export interface FaunaGuidePanelOptions extends Partial<FaunaGuideDetail> {
  readonly onAction?: (detail: FaunaGuideActionDetail) => void;
}

export interface FaunaGuidePanelHandle {
  apply(detail: FaunaGuideDetail): void;
  setOpen(open: boolean): void;
  getState(): NormalizedFaunaGuideDetail;
  destroy(): void;
}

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
      const host = doc.head ?? doc.documentElement;
      host?.appendChild(existing.style);
    }
    return true;
  }
  const existingEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (existingEl) {
    STYLE_REFS.set(doc, { style: existingEl, refs: 1 });
    return true;
  }
  const host = doc.head ?? doc.documentElement;
  if (!host) return false;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  host.appendChild(style);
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

export function mountFaunaGuidePanel(
  root: HTMLElement,
  initial: FaunaGuidePanelOptions = {},
): FaunaGuidePanelHandle {
  let state = normalizeFaunaGuideDetail(initial);
  let isOpen = state.openDialog ?? false;
  let built = false;
  let ownsStyle = false;
  let destroyed = false;

  let openBtn: HTMLButtonElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let subtitleEl: HTMLElement | null = null;
  let statDiscoveredEl: HTMLElement | null = null;
  let statHerdsEl: HTMLElement | null = null;
  let statSunEl: HTMLElement | null = null;
  let statScatterWrap: HTMLElement | null = null;
  let statScatterEl: HTMLElement | null = null;
  let listWrap: HTMLElement | null = null;
  let dossierTitleEl: HTMLElement | null = null;
  let dossierKvEl: HTMLElement | null = null;
  let trackBtn: HTMLButtonElement | null = null;
  let quietBtn: HTMLButtonElement | null = null;
  let statusEl: HTMLElement | null = null;

  const doc = root.ownerDocument ?? document;

  function emitAction(detail: FaunaGuideActionDetail): void {
    if (destroyed) return;
    try {
      initial.onAction?.(detail);
    } catch {
      // Isolate callback failures from DOM event dispatch.
    }
    try {
      doc.dispatchEvent(
        new CustomEvent<FaunaGuideActionDetail>(FAUNA_GUIDE_ACTION_EVENT, { detail }),
      );
    } catch {
      // Isolate event listener failures from fauna guide controls.
    }
  }

  function openDialog(): void {
    if (!dialog) return;
    isOpen = true;
    try {
      if (doc.pointerLockElement) {
        doc.exitPointerLock?.();
      }
    } catch {
      // ignore pointer lock exit failures
    }
    if (!dialog.open) {
      root.hidden = false;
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

  function closeDialog(): void {
    isOpen = false;
    if (dialog) {
      if (typeof dialog.close === 'function' && dialog.open) {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute?.('open');
        }
      } else {
        dialog.removeAttribute?.('open');
      }
    }
    if (openBtn) setAttr(openBtn, 'aria-expanded', 'false');
    if (state.showTrigger === false || !state.active) root.hidden = true;
  }

  function makeStat(label: string): { wrap: HTMLElement; val: HTMLElement } {
    const wrap = h('div', { class: 'aw-fguide-stat' });
    const lbl = h('div', { class: 'aw-fguide-stat-label' }, label);
    const val = h('div', { class: 'aw-fguide-stat-val' }, '-');
    wrap.append(lbl, val);
    return { wrap, val };
  }

  function ensureBuilt(): void {
    if (built) return;
    built = true;
    ownsStyle = acquireStyle(doc);

    const titleId = 'aw-fguide-title';
    openBtn = h('button', {
      type: 'button',
      class: 'aw-fguide-open',
      'data-fguide-trigger': 'true',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
    }) as HTMLButtonElement;
    setText(openBtn, 'Fauna Guide');
    openBtn.addEventListener('click', () => {
      if (isOpen) closeDialog();
      else openDialog();
    });

    dialog = h('dialog', {
      class: 'aw-fguide-dialog',
      closedby: 'any',
      'data-fguide-dialog': 'true',
      'aria-labelledby': titleId,
    }) as HTMLDialogElement;

    const head = h('div', { class: 'aw-fguide-head' });
    const titleWrap = h('div', {});
    titleWrap.appendChild(
      h('h2', { id: titleId, class: 'aw-fguide-title' }, 'Creature Field Guide'),
    );
    subtitleEl = h(
      'p',
      { class: 'aw-fguide-sub' },
      'Ring-seeded lineages, ecological diets, circadian rhythms, and nearby herd status.',
    );
    titleWrap.appendChild(subtitleEl);

    const closeBtn = h('button', {
      type: 'button',
      class: 'aw-fguide-close',
      'data-fguide-close': 'true',
      'aria-label': 'Close Creature Field Guide',
    }) as HTMLButtonElement;
    setText(closeBtn, 'Close');
    closeBtn.addEventListener('click', () => closeDialog());
    head.append(titleWrap, closeBtn);

    const stats = h('div', { class: 'aw-fguide-stats' });
    const sDisc = makeStat('Lineages Discovered');
    const sHerds = makeStat('Active Herds (< 400 m)');
    const sSun = makeStat('Circadian / Light');
    const sScat = makeStat('Scatter Status');
    statDiscoveredEl = sDisc.val;
    statHerdsEl = sHerds.val;
    statSunEl = sSun.val;
    statScatterWrap = sScat.wrap;
    statScatterEl = sScat.val;
    stats.append(sDisc.wrap, sHerds.wrap, sSun.wrap, sScat.wrap);

    const layout = h('div', { class: 'aw-fguide-layout' });
    listWrap = h('div', {
      class: 'aw-fguide-list',
      role: 'group',
      'aria-label': 'Ring creature lineages',
    });

    const dossier = h('section', { class: 'aw-fguide-dossier', 'data-fguide-dossier': 'true' });
    dossierTitleEl = h('h3', { class: 'aw-fguide-dossier-title' }, 'No species selected');
    dossierKvEl = h('div', { class: 'aw-fguide-kv' });

    const actions = h('div', { class: 'aw-fguide-actions' });
    trackBtn = h('button', {
      type: 'button',
      class: 'aw-fguide-action',
      'data-fguide-track': 'true',
    }) as HTMLButtonElement;
    setText(trackBtn, 'Track Closest Herd');
    trackBtn.addEventListener('click', () => {
      if (state.selectedSpeciesId !== null) {
        emitAction({ action: 'track-herd', speciesId: state.selectedSpeciesId });
      }
    });

    quietBtn = h('button', {
      type: 'button',
      class: 'aw-fguide-action',
      'data-fguide-quiet': 'true',
      'aria-pressed': 'false',
    }) as HTMLButtonElement;
    setText(quietBtn, 'Quiet Observe: Off');
    quietBtn.addEventListener('click', () => {
      emitAction({ action: 'quiet-observe', enabled: !state.quietObserve });
    });
    actions.append(trackBtn, quietBtn);
    dossier.append(dossierTitleEl, dossierKvEl, actions);

    layout.append(listWrap, dossier);
    statusEl = h('div', { class: 'aw-fguide-status', 'data-fguide-status': 'true' });

    dialog.append(head, stats, layout, statusEl);
    dialog.addEventListener('close', () => {
      isOpen = false;
      if (openBtn) setAttr(openBtn, 'aria-expanded', 'false');
      if (state.showTrigger === false || !state.active) root.hidden = true;
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeDialog();
    });

    root.append(openBtn, dialog);
  }

  function appendKvRow(container: HTMLElement, key: string, value: string): void {
    container.append(
      h('span', { class: 'aw-fguide-kv-key' }, key),
      h('span', { class: 'aw-fguide-kv-val' }, value),
    );
  }

  function renderDom(): void {
    if (destroyed) return;
    if (!state.active) {
      root.hidden = true;
      if (isOpen) closeDialog();
      return;
    }

    ensureBuilt();
    const showTrigger = state.showTrigger !== false;
    root.hidden = !showTrigger && !isOpen;

    if (openBtn) {
      openBtn.hidden = !showTrigger;
      setText(openBtn, formatFaunaGuidePillLabel(state));
      setAttr(openBtn, 'data-fguide-alert', state.scatterCount > 0 ? 'true' : 'false');
      setAttr(openBtn, 'aria-expanded', isOpen ? 'true' : 'false');
    }

    if (subtitleEl) {
      const pct = Math.round(state.strangeness * 100);
      setText(
        subtitleEl,
        `${state.ringLabel} · Biospheric strangeness ${pct}% · Select a lineage to inspect herd & circadian behaviour.`,
      );
    }

    if (statDiscoveredEl) {
      setText(statDiscoveredEl, `${state.discoveredCount} / ${state.totalSpeciesCount}`);
    }
    if (statHerdsEl) {
      setText(statHerdsEl, `${state.activeHerdCount} herds (${state.creatureCount} creatures)`);
    }
    if (statSunEl) setText(statSunEl, state.sunPhaseLabel);
    if (statScatterWrap && statScatterEl) {
      setAttr(statScatterWrap, 'data-fguide-scatter', state.scatterCount > 0 ? 'true' : 'false');
      setText(statScatterEl, summarizeScatterStatus(state));
    }

    if (listWrap) {
      listWrap.textContent = '';
      for (const sp of state.species) {
        const selected = state.selectedSpeciesId === sp.id;
        const btn = h('button', {
          type: 'button',
          class: 'aw-fguide-card',
          'data-fguide-species': String(sp.id),
          'aria-pressed': selected ? 'true' : 'false',
        }) as HTMLButtonElement;
        const top = h('div', { class: 'aw-fguide-card-top' });
        const title = h(
          'span',
          { class: 'aw-fguide-card-name' },
          sp.discovered ? sp.name : `Uncharted Clade #${sp.id + 1}`,
        );
        const badge = h(
          'span',
          { class: 'aw-fguide-badge', 'data-alert': sp.scattered ? 'true' : 'false' },
          sp.scattered ? 'Scattered!' : sp.behavior,
        );
        top.append(title, badge);
        const meta = h(
          'div',
          { class: 'aw-fguide-card-meta' },
          `${sp.lineageLabel} · ${sp.diet} · ${sp.activityCycle} · ${sp.herdCount} herds (${sp.creatureCount})`,
        );
        btn.append(top, meta);
        btn.addEventListener('click', () => {
          emitAction({ action: 'select-species', speciesId: sp.id });
        });
        listWrap.appendChild(btn);
      }
    }

    const selected = state.species.find((s) => s.id === state.selectedSpeciesId) ?? null;
    if (dossierTitleEl && dossierKvEl) {
      dossierKvEl.textContent = '';
      if (!selected) {
        setText(dossierTitleEl, 'No creature lineages logged yet');
        appendKvRow(dossierKvEl, 'Status', 'Explore biomes to catalogue local herds.');
      } else {
        setText(
          dossierTitleEl,
          selected.discovered ? selected.name : `Uncharted Clade #${selected.id + 1}`,
        );
        appendKvRow(dossierKvEl, 'Lineage', selected.lineageLabel);
        appendKvRow(dossierKvEl, 'Body Plan', selected.bodyPlan);
        appendKvRow(dossierKvEl, 'Diet Role', selected.diet);
        appendKvRow(dossierKvEl, 'Circadian', selected.activityCycle);
        appendKvRow(
          dossierKvEl,
          'Herd State',
          selected.scattered ? `${selected.behavior} (Scatter alert)` : selected.behavior,
        );
        appendKvRow(
          dossierKvEl,
          'Population',
          `${selected.herdCount} herds · ${selected.creatureCount} local individuals`,
        );
        appendKvRow(dossierKvEl, 'Habitat', selected.habitatHint);
        if (selected.cruiseSpeedMps > 0) {
          appendKvRow(dossierKvEl, 'Cruise Speed', `${selected.cruiseSpeedMps.toFixed(1)} m/s`);
        }
      }
    }

    if (trackBtn) {
      trackBtn.disabled = !selected || selected.herdCount <= 0;
    }
    if (quietBtn) {
      setAttr(quietBtn, 'aria-pressed', state.quietObserve ? 'true' : 'false');
      setText(quietBtn, state.quietObserve ? 'Quiet Observe: On' : 'Quiet Observe: Off');
    }
    if (statusEl) {
      setText(
        statusEl,
        state.statusMessage ||
          'Use Quiet Observe while approaching shy herds to reduce startle & scatter radius.',
      );
    }

    if (isOpen) openDialog();
    else closeDialog();
  }

  function apply(detail: FaunaGuideDetail): void {
    if (destroyed) return;
    state = normalizeFaunaGuideDetail(detail);
    if (state.openDialog !== undefined) isOpen = state.openDialog;
    renderDom();
  }

  function onGuideEvent(event: Event): void {
    if (destroyed || !event || typeof event !== 'object') return;
    const custom = event as CustomEvent<FaunaGuideDetail>;
    if (!custom.detail || typeof custom.detail !== 'object' || Array.isArray(custom.detail)) return;
    apply(custom.detail);
  }

  try {
    doc.addEventListener(FAUNA_GUIDE_EVENT, onGuideEvent);
  } catch {
    // Ignore host document listener attachment failures.
  }

  if (state.active) {
    renderDom();
  } else {
    root.hidden = true;
  }

  try {
    doc.dispatchEvent(new CustomEvent(FAUNA_GUIDE_READY_EVENT));
  } catch {
    // Isolate ready handshake listener failures.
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
      try {
        doc.removeEventListener(FAUNA_GUIDE_EVENT, onGuideEvent);
      } catch {
        // Ignore host document listener removal failures.
      }
      closeDialog();
      root.hidden = true;
      root.textContent = '';
      if (ownsStyle) {
        ownsStyle = false;
        releaseStyle(doc);
      }
      openBtn = null;
      dialog = null;
      subtitleEl = null;
      statDiscoveredEl = null;
      statHerdsEl = null;
      statSunEl = null;
      statScatterWrap = null;
      statScatterEl = null;
      listWrap = null;
      dossierTitleEl = null;
      dossierKvEl = null;
      trackBtn = null;
      quietBtn = null;
      statusEl = null;
    },
  };
}

const faunaGuidePanel: Panel = {
  id: 'fauna-guide',
  area: 'bottom-left',
  order: 60,
  mount(ctx): PanelInstance {
    ctx.el.hidden = true;
    const handle = mountFaunaGuidePanel(ctx.el);
    return {
      render() {
        // Driven on demand by FAUNA_GUIDE_EVENT; 0 per-frame work when dormant or idle.
      },
      destroy() {
        handle.destroy();
      },
    };
  },
};

export default faunaGuidePanel;
