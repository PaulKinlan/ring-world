// Dormant Wave M4-D Builders' Script Decoder panel (`?flags=lore-decoder`, #1297).
// Strictly hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `SCRIPT_DECODER_EVENT`. Zero `@arcward/worldgen` imports.
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import { renderGlyphSvg } from './svg.ts';
import {
  formatScriptBearing,
  formatScriptHistoryAge,
  normalizeScriptDecoderDetail,
  SCRIPT_DECODER_ACTION_EVENT,
  SCRIPT_DECODER_EVENT,
  SCRIPT_DECODER_READY_EVENT,
  type ScriptDecoderActionDetail,
  type ScriptDecoderPanelDetail,
  UI_BUILDER_STYLE_LABELS,
  UI_LORE_CONCEPT_IDS,
  UI_LORE_CONCEPT_LABELS,
  type UiBuilderGlyph,
  type UiBuilderStyleFamily,
  type UiDecodedInscription,
  type UiHistoryEvent,
  type UiLoreConceptId,
} from './types.ts';

type FilterKind = 'all' | 'decoded' | 'locked';

const STYLE_ID = 'aw-script-decoder-style';

export const SCRIPT_DECODER_CSS = `
.aw-panel.aw-p-script-decoder {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-script-decoder[hidden],
.aw-clean .aw-panel.aw-p-script-decoder,
html.aw-clean .aw-panel.aw-p-script-decoder,
body.aw-clean .aw-panel.aw-p-script-decoder,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-script-decoder,
.aw-ui.aw-clean .aw-panel.aw-p-script-decoder {
  display: none;
}
.aw-ui button.aw-decoder-open,
button.aw-decoder-open {
  display: inline-flex;
  align-items: center;
  gap: 0.48em;
  padding: 0.4em 0.78em;
  min-height: 32px;
  border-radius: 999px;
  border: 1px solid rgba(203, 213, 225, 0.34);
  background: rgba(15, 23, 36, var(--aw-bg-alpha, 0.88));
  color: #f8fafc;
  font: 600 0.84em/1.2 var(--aw-font, system-ui, sans-serif);
  cursor: pointer;
}
.aw-ui button.aw-decoder-open:hover:not(:disabled),
.aw-ui button.aw-decoder-open:focus-visible,
button.aw-decoder-open:hover:not(:disabled),
button.aw-decoder-open:focus-visible {
  background: #18263a;
  border-color: #93c5fd;
  outline: 2px solid #93c5fd;
  outline-offset: 2px;
}
.aw-decoder-count {
  padding: 0.1em 0.45em;
  border-radius: 999px;
  background: #0c4a6e;
  color: #e0f2fe;
  font-size: 0.86em;
  font-variant-numeric: tabular-nums;
}
dialog.aw-decoder-dialog {
  width: min(720px, calc(100dvw - 24px));
  max-height: min(86dvh, 760px);
  padding: 1.05em 1.2em;
  border-radius: 12px;
  border: 1px solid rgba(203, 213, 225, 0.34);
  background: #0f1724;
  color: #f8fafc;
  box-shadow: 0 22px 58px rgba(0, 0, 0, 0.64);
  font: 400 0.92em/1.45 var(--aw-font, system-ui, sans-serif);
  pointer-events: auto;
  overflow: auto;
}
/* #3053 / #3088 HUD-yield clearance so open dialog respects active top pills & bottom captions/toast. */
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-decoder-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-decoder-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-decoder-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-decoder-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-decoder-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-decoder-dialog {
  max-height: calc(100dvh - 328px);
}
dialog.aw-decoder-dialog::backdrop {
  background: rgba(2, 6, 23, 0.66);
}
.aw-decoder-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75em;
  margin-bottom: 0.75em;
}
.aw-decoder-title {
  margin: 0;
  font-size: 1.15em;
  font-weight: 700;
  color: #f8fafc;
}
.aw-decoder-sub {
  margin: 0.2em 0 0;
  font-size: 0.86em;
  color: #cbd5e1;
}
.aw-decoder-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45em;
  margin-bottom: 0.85em;
}
.aw-ui button.aw-decoder-tab,
button.aw-decoder-tab,
.aw-ui button.aw-decoder-close,
button.aw-decoder-close,
.aw-ui button.aw-decoder-study,
button.aw-decoder-study {
  padding: 0.36em 0.74em;
  min-height: 32px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.42);
  background: #172336;
  color: #f8fafc;
  font: 600 0.85em/1.25 var(--aw-font, system-ui, sans-serif);
  cursor: pointer;
}
.aw-ui button.aw-decoder-tab[aria-pressed="true"],
button.aw-decoder-tab[aria-pressed="true"] {
  background: #0369a1;
  border-color: #7dd3fc;
  color: #ffffff;
}
.aw-ui button.aw-decoder-study,
button.aw-decoder-study {
  background: #0369a1;
  border-color: #7dd3fc;
  color: #ffffff;
}
.aw-ui button.aw-decoder-tab:hover:not(:disabled),
.aw-ui button.aw-decoder-close:hover:not(:disabled),
.aw-ui button.aw-decoder-study:hover:not(:disabled) {
  background: #1e3454;
  border-color: #93c5fd;
}
.aw-decoder-section-title {
  margin: 0.9em 0 0.45em;
  font-size: 0.82em;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #cbd5e1;
}
.aw-decoder-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(6.6em, 1fr));
  gap: 0.5em;
}
.aw-ui button.aw-decoder-card,
button.aw-decoder-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.34em;
  padding: 0.55em 0.4em;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: #172336;
  color: #f8fafc;
  text-align: center;
  cursor: pointer;
}
.aw-ui button.aw-decoder-card[data-decoded="true"],
button.aw-decoder-card[data-decoded="true"] {
  border-color: rgba(103, 232, 249, 0.58);
  background: #132c3d;
  color: #e0f2fe;
}
.aw-ui button.aw-decoder-card[aria-pressed="true"],
button.aw-decoder-card[aria-pressed="true"] {
  border-color: #93c5fd;
  box-shadow: 0 0 0 2px #93c5fd;
}
.aw-decoder-glyph-svg {
  width: 2.6em;
  height: 2.6em;
  display: block;
}
.aw-decoder-card-lbl {
  font-size: 0.82em;
  font-weight: 600;
  line-height: 1.2;
}
.aw-decoder-card-sub {
  font-size: 0.74em;
  color: #cbd5e1;
  font-variant-numeric: tabular-nums;
}
.aw-decoder-inspector {
  margin-top: 0.65em;
  padding: 0.68em 0.85em;
  border-radius: 8px;
  border: 1px solid rgba(125, 211, 252, 0.36);
  background: #132238;
  color: #f8fafc;
  display: flex;
  align-items: center;
  gap: 0.85em;
}
.aw-decoder-list {
  display: flex;
  flex-direction: column;
  gap: 0.52em;
  margin: 0;
  padding: 0;
  list-style: none;
}
.aw-decoder-item {
  padding: 0.62em 0.78em;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.26);
  background: #172336;
  color: #f8fafc;
}
.aw-decoder-item-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-decoder-tokens {
  display: flex;
  flex-wrap: wrap;
  gap: 0.38em;
  margin: 0.45em 0 0;
}
.aw-decoder-token {
  display: inline-flex;
  align-items: center;
  gap: 0.3em;
  padding: 0.2em 0.45em;
  border-radius: 6px;
  background: #0f1724;
  border: 1px solid rgba(148, 163, 184, 0.3);
  color: #f8fafc;
  font-size: 0.84em;
}
.aw-decoder-token-svg {
  width: 1.3em;
  height: 1.3em;
}
.aw-decoder-empty {
  margin: 0.4em 0;
  font-size: 0.88em;
  color: #cbd5e1;
}
.aw-decoder-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
${progressiveDialogCss('dialog.aw-decoder-dialog', [
  { selector: '.aw-decoder-item', intrinsicHeightPx: 68 },
  { selector: '.aw-ui button.aw-decoder-card, button.aw-decoder-card', intrinsicHeightPx: 88 },
])}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-decoder-dialog,
  .aw-ui button.aw-decoder-open,
  .aw-ui button.aw-decoder-card {
    transition: none;
    animation: none;
    translate: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-decoder-dialog,
  .aw-decoder-item,
  .aw-decoder-inspector,
  .aw-decoder-token {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-decoder-title,
  .aw-decoder-sub,
  .aw-decoder-section-title,
  .aw-decoder-empty {
    color: CanvasText;
  }
  .aw-ui button.aw-decoder-open,
  button.aw-decoder-open,
  .aw-ui button.aw-decoder-open:hover:not(:disabled),
  button.aw-decoder-open:hover:not(:disabled),
  .aw-ui button.aw-decoder-tab,
  button.aw-decoder-tab,
  .aw-ui button.aw-decoder-tab:hover:not(:disabled),
  button.aw-decoder-tab:hover:not(:disabled),
  .aw-ui button.aw-decoder-close,
  button.aw-decoder-close,
  .aw-ui button.aw-decoder-close:hover:not(:disabled),
  button.aw-decoder-close:hover:not(:disabled),
  .aw-ui button.aw-decoder-card,
  button.aw-decoder-card,
  .aw-ui button.aw-decoder-card[data-decoded="true"],
  button.aw-decoder-card[data-decoded="true"] {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    box-shadow: none;
  }
  .aw-decoder-card-sub,
  .aw-decoder-count {
    color: inherit;
    background: transparent;
  }
  .aw-ui button.aw-decoder-tab[aria-pressed="true"],
  button.aw-decoder-tab[aria-pressed="true"],
  .aw-ui button.aw-decoder-tab[aria-pressed="true"]:hover:not(:disabled),
  button.aw-decoder-tab[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-decoder-study,
  button.aw-decoder-study,
  .aw-ui button.aw-decoder-study:hover:not(:disabled),
  button.aw-decoder-study:hover:not(:disabled),
  .aw-ui button.aw-decoder-card[aria-pressed="true"],
  button.aw-decoder-card[aria-pressed="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
    box-shadow: none;
  }
  .aw-ui button.aw-decoder-open:focus-visible,
  .aw-ui button.aw-decoder-tab:focus-visible,
  .aw-ui button.aw-decoder-close:focus-visible,
  .aw-ui button.aw-decoder-study:focus-visible,
  .aw-ui button.aw-decoder-card:focus-visible,
  button.aw-decoder-open:focus-visible,
  button.aw-decoder-tab:focus-visible,
  button.aw-decoder-close:focus-visible,
  button.aw-decoder-study:focus-visible,
  button.aw-decoder-card:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = SCRIPT_DECODER_CSS;

interface StyleEntry {
  style: HTMLStyleElement;
  refs: number;
}

const STYLE_REFS = new WeakMap<Document, StyleEntry>();

function acquireStyles(doc: Document): boolean {
  if (!doc || typeof doc.getElementById !== 'function') return false;
  const existing = STYLE_REFS.get(doc);
  if (existing) {
    existing.refs++;
    if (!existing.style.isConnected) {
      const parent = doc.head ?? doc.documentElement;
      parent?.append(existing.style);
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
  parent.append(style);
  STYLE_REFS.set(doc, { style, refs: 1 });
  return true;
}

function releaseStyles(doc: Document): void {
  const entry = STYLE_REFS.get(doc);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    STYLE_REFS.delete(doc);
    entry.style.remove?.();
  }
}

function isFocusableElement(value: unknown): value is HTMLElement {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as HTMLElement).focus === 'function'
  );
}

export interface ScriptDecoderPanelHandle extends PanelInstance {
  applySnapshot(detail: ScriptDecoderPanelDetail): void;
  destroy(): void;
}

export interface ScriptDecoderMountOptions {
  readonly exitPointerLock?: () => void;
  readonly releaseGameInput?: () => void;
}

/**
 * Mounts the dormant Builders' Script Decoder panel onto `host`.
 * Stays `hidden` with zero child nodes and zero `<style>` injection until activated.
 */
export function mountScriptDecoderPanel(
  host: HTMLElement,
  opts?: ScriptDecoderMountOptions,
): ScriptDecoderPanelHandle {
  const doc = host.ownerDocument ?? document;
  host.classList.add('aw-panel', 'aw-p-script-decoder');
  host.hidden = true;
  host.setAttribute('aria-label', "Builders' Script Decoder");

  let destroyed = false;
  let built = false;
  let ownsStyle = false;
  let filter: FilterKind = 'all';
  let ringLabel = '';
  let styleFamily: UiBuilderStyleFamily = 'monolith';
  let ageBillionsY: number | undefined;
  let glyphs: readonly UiBuilderGlyph[] = [];
  let inscriptions: readonly UiDecodedInscription[] = [];
  let events: readonly UiHistoryEvent[] = [];
  let selectedConcept: UiLoreConceptId = 'water';
  let prevDecodedCount = 0;

  let openBtn: HTMLButtonElement | null = null;
  let countSpan: HTMLSpanElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let subtitleEl: HTMLParagraphElement | null = null;
  let gridEl: HTMLDivElement | null = null;
  let inspectorEl: HTMLDivElement | null = null;
  let inscriptionsListEl: HTMLUListElement | null = null;
  let inscriptionsEmptyEl: HTMLParagraphElement | null = null;
  let eventsListEl: HTMLUListElement | null = null;
  let eventsEmptyEl: HTMLParagraphElement | null = null;
  let liveEl: HTMLDivElement | null = null;
  const tabBtns = new Map<FilterKind, HTMLButtonElement>();
  let returnFocusEl: HTMLElement | null = null;

  const dispatchAction = (detail: ScriptDecoderActionDetail): void => {
    if (destroyed) return;
    try {
      doc.dispatchEvent(new CustomEvent(SCRIPT_DECODER_ACTION_EVENT, { detail }));
    } catch {
      // Isolate action listener failures from script decoder controls.
    }
  };

  const openDialog = (): void => {
    if (destroyed || !dialog || dialog.open) return;
    const ae = doc.activeElement;
    returnFocusEl = isFocusableElement(ae) ? ae : openBtn;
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
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    } else {
      dialog.setAttribute('open', '');
    }
    renderDialogBody();
  };

  let closingDialog = false;
  const finishClosedDialog = (): void => {
    if (!destroyed) {
      if (isFocusableElement(returnFocusEl) && doc.contains(returnFocusEl)) {
        returnFocusEl.focus();
      } else if (typeof openBtn?.focus === 'function') {
        openBtn.focus();
      }
    }
    returnFocusEl = null;
  };

  const closeDialog = (): void => {
    if (!dialog || (!dialog.open && !dialog.hasAttribute?.('open'))) {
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
  };

  const glyphMap = (): Map<UiLoreConceptId, UiBuilderGlyph> => {
    const m = new Map<UiLoreConceptId, UiBuilderGlyph>();
    for (const g of glyphs) m.set(g.concept, g);
    return m;
  };

  const renderInspector = (byConcept: ReadonlyMap<UiLoreConceptId, UiBuilderGlyph>): void => {
    if (!inspectorEl) return;
    inspectorEl.replaceChildren();
    const g = byConcept.get(selectedConcept);
    const decoded = Boolean(g?.decoded);
    const svg = renderGlyphSvg(doc, g?.strokes ?? [], {
      sizePx: 44,
      className: 'aw-decoder-glyph-svg',
    });
    const copy = doc.createElement('div');
    const heading = doc.createElement('strong');
    heading.textContent = decoded
      ? `${UI_LORE_CONCEPT_LABELS[selectedConcept]} (${selectedConcept})`
      : 'Undecoded Builder Concept';
    const desc = doc.createElement('div');
    desc.className = 'aw-decoder-card-sub';
    desc.textContent = g
      ? `${g.sightings} sightings · ${decoded ? 'Vocabulary decoded' : 'Survey more ruins to decode'}`
      : 'No sightings recorded on this ring yet';
    copy.append(heading, desc);
    inspectorEl.append(svg, copy);
  };

  const renderDialogBody = (): void => {
    if (!built || !dialog) return;

    const byConcept = glyphMap();
    const decodedCount = glyphs.filter((g) => g.decoded).length;

    if (subtitleEl) {
      const styleText = UI_BUILDER_STYLE_LABELS[styleFamily];
      const ageText = ageBillionsY !== undefined ? ` · ${ageBillionsY.toFixed(2)} Ga` : '';
      const ringText = ringLabel ? `${ringLabel} · ` : '';
      subtitleEl.textContent = `${ringText}${styleText}${ageText} · ${decodedCount}/${UI_LORE_CONCEPT_IDS.length} concepts decoded`;
    }

    for (const [k, btn] of tabBtns) {
      btn.setAttribute('aria-pressed', String(k === filter));
    }

    if (gridEl) {
      gridEl.replaceChildren();
      for (const concept of UI_LORE_CONCEPT_IDS) {
        const g = byConcept.get(concept);
        const decoded = Boolean(g?.decoded);
        if (filter === 'decoded' && !decoded) continue;
        if (filter === 'locked' && decoded) continue;

        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'aw-decoder-card';
        btn.dataset.concept = concept;
        btn.dataset.decoded = String(decoded);
        btn.setAttribute('aria-pressed', String(concept === selectedConcept));
        btn.setAttribute(
          'aria-label',
          decoded
            ? `${UI_LORE_CONCEPT_LABELS[concept]}: decoded, ${g?.sightings ?? 0} sightings`
            : `Undecoded glyph: ${g?.sightings ?? 0} sightings`,
        );

        const svg = renderGlyphSvg(doc, g?.strokes ?? [], {
          sizePx: 40,
          className: 'aw-decoder-glyph-svg',
        });
        const lbl = doc.createElement('span');
        lbl.className = 'aw-decoder-card-lbl';
        lbl.textContent = decoded ? UI_LORE_CONCEPT_LABELS[concept] : '???';
        const sub = doc.createElement('span');
        sub.className = 'aw-decoder-card-sub';
        sub.textContent = `${g?.sightings ?? 0}×`;

        btn.append(svg, lbl, sub);
        btn.addEventListener('click', () => {
          if (destroyed) return;
          selectedConcept = concept;
          renderDialogBody();
          dispatchAction({ action: 'select-concept', concept });
        });
        gridEl.append(btn);
      }
    }

    renderInspector(byConcept);

    if (inscriptionsListEl && inscriptionsEmptyEl) {
      inscriptionsListEl.replaceChildren();
      inscriptionsEmptyEl.hidden = inscriptions.length > 0;
      for (const ins of inscriptions) {
        const li = doc.createElement('li');
        li.className = 'aw-decoder-item';

        const row = doc.createElement('div');
        row.className = 'aw-decoder-item-head';
        const title = doc.createElement('strong');
        title.textContent = `${ins.text || 'Unmarked'} · ${formatScriptBearing(ins.bearing, ins.distanceKm)}`;

        const studyBtn = doc.createElement('button');
        studyBtn.type = 'button';
        studyBtn.className = 'aw-decoder-study';
        studyBtn.textContent = 'Study Inscription';
        studyBtn.addEventListener('click', () => {
          if (destroyed) return;
          dispatchAction({ action: 'study-inscription', siteId: ins.siteId });
        });
        row.append(title, studyBtn);

        const tokWrap = doc.createElement('div');
        tokWrap.className = 'aw-decoder-tokens';
        for (const tok of ins.tokens) {
          const pill = doc.createElement('span');
          pill.className = 'aw-decoder-token';
          const strokes = tok.glyph?.strokes ?? byConcept.get(tok.concept)?.strokes ?? [];
          pill.append(
            renderGlyphSvg(doc, strokes, { sizePx: 20, className: 'aw-decoder-token-svg' }),
          );
          const text = doc.createElement('span');
          text.textContent = tok.decoded ? UI_LORE_CONCEPT_LABELS[tok.concept] : '?';
          pill.append(text);
          tokWrap.append(pill);
        }

        li.append(row, tokWrap);
        inscriptionsListEl.append(li);
      }
    }

    if (eventsListEl && eventsEmptyEl) {
      eventsListEl.replaceChildren();
      eventsEmptyEl.hidden = events.length > 0;
      for (const ev of events) {
        const li = doc.createElement('li');
        li.className = 'aw-decoder-item';
        const row = doc.createElement('div');
        row.className = 'aw-decoder-item-head';
        const when = doc.createElement('strong');
        when.textContent = formatScriptHistoryAge(ev.yearsAgoB);
        const headline = doc.createElement('span');
        headline.textContent = ev.headline;
        row.append(when, headline);
        li.append(row);
        eventsListEl.append(li);
      }
    }
  };

  const ensureDom = (): void => {
    if (built) return;
    built = true;
    ownsStyle = acquireStyles(doc);

    countSpan = h('span', { class: 'aw-decoder-count' }, '0/24');
    openBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-decoder-open',
        'aria-label': "Open Builders' Script Decoder",
      },
      doc.createTextNode('Script '),
      countSpan,
    ) as HTMLButtonElement;
    openBtn.addEventListener('click', () => {
      if (!destroyed) openDialog();
    });

    dialog = doc.createElement('dialog');
    dialog.className = 'aw-decoder-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-labelledby', 'aw-decoder-title');
    dialog.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      if (!destroyed) closeDialog();
    });
    dialog.addEventListener?.('close', () => {
      if (!closingDialog && !destroyed) finishClosedDialog();
    });

    const head = doc.createElement('div');
    head.className = 'aw-decoder-head';
    const titleWrap = doc.createElement('div');
    const title = doc.createElement('h2');
    title.id = 'aw-decoder-title';
    title.className = 'aw-decoder-title';
    title.textContent = "Builders' Script Decoder";
    subtitleEl = doc.createElement('p');
    subtitleEl.className = 'aw-decoder-sub';
    titleWrap.append(title, subtitleEl);

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-decoder-close';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => {
      if (!destroyed) closeDialog();
    });
    head.append(titleWrap, closeBtn);

    const tabs = doc.createElement('div');
    tabs.className = 'aw-decoder-tabs';
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Filter script concepts');
    const tabDefs: readonly [FilterKind, string][] = [
      ['all', 'All (24)'],
      ['decoded', 'Decoded'],
      ['locked', 'Undecoded'],
    ];
    for (const [k, label] of tabDefs) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'aw-decoder-tab';
      b.textContent = label;
      setAttr(b, 'aria-pressed', String(k === filter));
      b.addEventListener('click', () => {
        if (destroyed) return;
        filter = k;
        renderDialogBody();
      });
      tabBtns.set(k, b);
      tabs.append(b);
    }

    gridEl = doc.createElement('div');
    gridEl.className = 'aw-decoder-grid';
    inspectorEl = doc.createElement('div');
    inspectorEl.className = 'aw-decoder-inspector';

    const insHeading = doc.createElement('h3');
    insHeading.className = 'aw-decoder-section-title';
    insHeading.textContent = 'Surveyed Site Inscriptions';
    inscriptionsEmptyEl = doc.createElement('p');
    inscriptionsEmptyEl.className = 'aw-decoder-empty';
    inscriptionsEmptyEl.textContent = 'No inscriptions surveyed yet on this ring.';
    inscriptionsListEl = doc.createElement('ul');
    inscriptionsListEl.className = 'aw-decoder-list';

    const histHeading = doc.createElement('h3');
    histHeading.className = 'aw-decoder-section-title';
    histHeading.textContent = 'Reconstructed Ring Timeline';
    eventsEmptyEl = doc.createElement('p');
    eventsEmptyEl.className = 'aw-decoder-empty';
    eventsEmptyEl.textContent = 'Survey builders’ monuments to reconstruct ring epochs.';
    eventsListEl = doc.createElement('ul');
    eventsListEl.className = 'aw-decoder-list';

    liveEl = doc.createElement('div');
    liveEl.className = 'aw-decoder-live';
    liveEl.setAttribute('aria-live', 'polite');
    liveEl.setAttribute('aria-atomic', 'true');

    dialog.append(
      head,
      tabs,
      gridEl,
      inspectorEl,
      insHeading,
      inscriptionsEmptyEl,
      inscriptionsListEl,
      histHeading,
      eventsEmptyEl,
      eventsListEl,
      liveEl,
    );
    host.append(openBtn, dialog);
  };

  const applySnapshot = (rawDetail: ScriptDecoderPanelDetail): void => {
    if (destroyed) return;
    const detail = normalizeScriptDecoderDetail(rawDetail);
    if (!detail) return;
    if (!detail.active) {
      closeDialog();
      host.hidden = true;
      return;
    }

    ensureDom();
    host.hidden = false;
    if (detail.ringLabel !== undefined) ringLabel = detail.ringLabel;
    if (detail.styleFamily !== undefined) styleFamily = detail.styleFamily;
    if (detail.ageBillionsY !== undefined) ageBillionsY = detail.ageBillionsY;
    if (detail.glyphs !== undefined) glyphs = detail.glyphs;
    if (detail.inscriptions !== undefined) inscriptions = detail.inscriptions;
    if (detail.events !== undefined) events = detail.events;

    const decodedCount = glyphs.filter((g) => g.decoded).length;
    if (countSpan) {
      setText(countSpan, `${decodedCount}/${UI_LORE_CONCEPT_IDS.length}`);
    }
    if (liveEl && decodedCount > prevDecodedCount) {
      setText(
        liveEl,
        `Decoded ${decodedCount} of ${UI_LORE_CONCEPT_IDS.length} builders' script concepts`,
      );
    }
    prevDecodedCount = decodedCount;

    if (detail.openDialog === true) {
      openDialog();
    } else if (detail.openDialog === false) {
      closeDialog();
    } else if (dialog?.open) {
      renderDialogBody();
    }
  };

  const onDecoderEvent = (ev: Event): void => {
    if (destroyed || !ev || typeof ev !== 'object') return;
    const norm = normalizeScriptDecoderDetail((ev as CustomEvent<unknown>).detail);
    if (!norm) return;
    applySnapshot(norm);
  };

  try {
    doc.addEventListener(SCRIPT_DECODER_EVENT, onDecoderEvent);
  } catch {
    // Ignore host document listener attachment failures.
  }
  try {
    doc.dispatchEvent(new CustomEvent(SCRIPT_DECODER_READY_EVENT));
  } catch {
    // Isolate ready handshake listener failures.
  }

  return {
    applySnapshot,
    render() {
      // Strictly dormant: zero per-frame DOM touches (event-driven only).
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      built = false;
      prevDecodedCount = 0;
      glyphs = [];
      inscriptions = [];
      events = [];
      try {
        doc.removeEventListener(SCRIPT_DECODER_EVENT, onDecoderEvent);
      } catch {
        // Ignore host document listener removal failures.
      }
      closeDialog();
      host.replaceChildren();
      host.hidden = true;
      if (ownsStyle) {
        ownsStyle = false;
        releaseStyles(doc);
      }
      openBtn = null;
      countSpan = null;
      dialog = null;
      subtitleEl = null;
      gridEl = null;
      inspectorEl = null;
      inscriptionsListEl = null;
      inscriptionsEmptyEl = null;
      eventsListEl = null;
      eventsEmptyEl = null;
      liveEl = null;
      tabBtns.clear();
      returnFocusEl = null;
    },
  };
}

const panel: Panel = {
  id: 'script-decoder',
  area: 'bottom-left',
  order: 70,
  mount({ el, api }) {
    return mountScriptDecoderPanel(el, api);
  },
};

export default panel;
