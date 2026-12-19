// Dormant Wave M4-C Modular Building Palette & Shelter HUD (`?flags=building`, #1383).
// Strictly hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `BUILDING_HUD_EVENT`. Zero `@arcward/sim` imports.
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import {
  BUILDING_ACTION_EVENT,
  BUILDING_GRID_M,
  BUILDING_HUD_EVENT,
  BUILDING_PART_KINDS,
  BUILDING_PART_META,
  BUILDING_READY_EVENT,
  BUILDING_STEP_H_M,
  type BuildingActionDetail,
  type BuildingHudDetail,
  type BuildingPartKind,
  normalizeBuildingHudDetail,
} from './types.ts';

const STYLE_ID = 'aw-building-style';

export const BUILDING_CSS = `
.aw-panel.aw-p-building {
  min-width: 18.5em;
  max-width: min(24em, calc(100vw - 24px));
  max-width: min(24em, calc(100dvw - 24px));
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.62em 0.8em;
  border-radius: var(--aw-radius, 0.8em);
  background: var(--aw-bg, rgb(10 15 26 / var(--aw-bg-alpha, 0.88)));
  background-color: var(--aw-bg, rgb(10 15 26 / var(--aw-bg-alpha, 0.88)));
  color: var(--aw-text, #f4f7fc);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.26));
}
.aw-panel.aw-p-building[hidden],
html.aw-clean .aw-panel.aw-p-building,
body.aw-clean .aw-panel.aw-p-building,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-building,
.aw-ui.aw-clean .aw-panel.aw-p-building,
.aw-clean .aw-panel.aw-p-building {
  display: none;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-building,
:where(body:has(.aw-toast.aw-show)) .aw-panel.aw-p-building {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-building,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-building {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-building {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-panel.aw-p-building {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-building,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-building {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-building {
  max-height: calc(100dvh - 328px);
}
.aw-bld-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
}
.aw-bld-title {
  font-size: 0.88em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-bld-shelter {
  padding: 0.12em 0.48em;
  border-radius: 999px;
  font-size: 0.72em;
  font-weight: 700;
  border: 1px solid #485b7a;
  background: #141a28;
  color: #dbe7f5;
  white-space: nowrap;
}
.aw-bld-shelter[data-sheltered="true"] {
  background: #142b22;
  color: #b8f7d9;
  border-color: #6ee7b7;
}
.aw-bld-meta {
  margin-top: 0.22em;
  font-size: 0.75em;
  font-variant-numeric: tabular-nums;
  color: #cbd7ea;
}
.aw-bld-palette {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 0.28em;
  margin-top: 0.42em;
}
.aw-ui button.aw-bld-part,
button.aw-bld-part {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.12em;
  padding: 0.34em 0.24em;
  border-radius: 0.44em;
  border: 1px solid #425370;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.72em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-bld-part:hover:not(:disabled),
button.aw-bld-part:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #93e5ff;
}
.aw-ui button.aw-bld-part[aria-pressed="true"],
button.aw-bld-part[aria-pressed="true"] {
  background: #2c2416;
  background-color: #2c2416;
  color: #ffe3ab;
  border-color: #ffc872;
}
.aw-ui button.aw-bld-part:disabled,
button.aw-bld-part:disabled {
  background: #1a2130;
  background-color: #1a2130;
  color: #8f9bb3;
  border-color: #343e52;
  cursor: not-allowed;
}
.aw-bld-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.34em;
  margin-top: 0.42em;
}
.aw-ui button.aw-bld-rotate,
button.aw-bld-rotate,
.aw-ui button.aw-bld-snap,
button.aw-bld-snap,
.aw-ui button.aw-bld-remove,
button.aw-bld-remove {
  padding: 0.26em 0.56em;
  border-radius: 0.42em;
  border: 1px solid #596c8c;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-bld-rotate:hover:not(:disabled),
button.aw-bld-rotate:hover:not(:disabled),
.aw-ui button.aw-bld-snap:hover:not(:disabled),
button.aw-bld-snap:hover:not(:disabled),
.aw-ui button.aw-bld-remove:hover:not(:disabled),
button.aw-bld-remove:hover:not(:disabled) {
  background: #1f2a40;
  background-color: #1f2a40;
  border-color: #93e5ff;
}
.aw-ui button.aw-bld-snap[aria-pressed="true"],
button.aw-bld-snap[aria-pressed="true"] {
  background: #182b3a;
  background-color: #182b3a;
  color: #b8f3ff;
  border-color: #67e8f9;
}
.aw-ui button.aw-bld-place,
button.aw-bld-place {
  padding: 0.28em 0.72em;
  border-radius: 0.42em;
  border: 1px solid #ffd28a;
  background: #f0b65a;
  background-color: #f0b65a;
  color: #0b111c;
  font-size: 0.76em;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-bld-place:hover:not(:disabled),
button.aw-bld-place:hover:not(:disabled) {
  background: #ffc872;
  background-color: #ffc872;
}
.aw-ui button.aw-bld-place:disabled,
button.aw-bld-place:disabled {
  background: #232c3d;
  background-color: #232c3d;
  color: #9ba8bf;
  border-color: #414e66;
  cursor: not-allowed;
}
.aw-ui button.aw-bld-part:focus-visible,
button.aw-bld-part:focus-visible,
.aw-ui button.aw-bld-rotate:focus-visible,
button.aw-bld-rotate:focus-visible,
.aw-ui button.aw-bld-snap:focus-visible,
button.aw-bld-snap:focus-visible,
.aw-ui button.aw-bld-place:focus-visible,
button.aw-bld-place:focus-visible,
.aw-ui button.aw-bld-remove:focus-visible,
button.aw-bld-remove:focus-visible {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-panel.aw-p-building,
  .aw-ui button.aw-bld-part,
  .aw-ui button.aw-bld-rotate,
  .aw-ui button.aw-bld-snap,
  .aw-ui button.aw-bld-place,
  .aw-ui button.aw-bld-remove {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-building,
  .aw-bld-shelter {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid CanvasText;
  }
  .aw-bld-shelter[data-sheltered="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-bld-part,
  .aw-ui button.aw-bld-part:hover:not(:disabled),
  button.aw-bld-part,
  button.aw-bld-part:hover:not(:disabled),
  .aw-ui button.aw-bld-rotate,
  .aw-ui button.aw-bld-rotate:hover:not(:disabled),
  button.aw-bld-rotate,
  button.aw-bld-rotate:hover:not(:disabled),
  .aw-ui button.aw-bld-snap,
  .aw-ui button.aw-bld-snap:hover:not(:disabled),
  button.aw-bld-snap,
  button.aw-bld-snap:hover:not(:disabled),
  .aw-ui button.aw-bld-place,
  .aw-ui button.aw-bld-place:hover:not(:disabled),
  button.aw-bld-place,
  button.aw-bld-place:hover:not(:disabled),
  .aw-ui button.aw-bld-remove,
  .aw-ui button.aw-bld-remove:hover:not(:disabled),
  button.aw-bld-remove,
  button.aw-bld-remove:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
  }
  .aw-ui button.aw-bld-part[aria-pressed="true"],
  .aw-ui button.aw-bld-part[aria-pressed="true"]:hover:not(:disabled),
  button.aw-bld-part[aria-pressed="true"],
  button.aw-bld-part[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-bld-snap[aria-pressed="true"],
  .aw-ui button.aw-bld-snap[aria-pressed="true"]:hover:not(:disabled),
  button.aw-bld-snap[aria-pressed="true"],
  button.aw-bld-snap[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-bld-part:disabled,
  button.aw-bld-part:disabled,
  .aw-ui button.aw-bld-rotate:disabled,
  button.aw-bld-rotate:disabled,
  .aw-ui button.aw-bld-snap:disabled,
  button.aw-bld-snap:disabled,
  .aw-ui button.aw-bld-place:disabled,
  button.aw-bld-place:disabled,
  .aw-ui button.aw-bld-remove:disabled,
  button.aw-bld-remove:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-bld-part:focus-visible,
  button.aw-bld-part:focus-visible,
  .aw-ui button.aw-bld-rotate:focus-visible,
  button.aw-bld-rotate:focus-visible,
  .aw-ui button.aw-bld-snap:focus-visible,
  button.aw-bld-snap:focus-visible,
  .aw-ui button.aw-bld-place:focus-visible,
  button.aw-bld-place:focus-visible,
  .aw-ui button.aw-bld-remove:focus-visible,
  button.aw-bld-remove:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const CSS = BUILDING_CSS;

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

export interface BuildingPanelHandle extends PanelInstance {
  readonly applySnapshot: (detail: BuildingHudDetail) => void;
}

/**
 * Mount the dormant Wave M4-C Modular Building Palette & Shelter HUD inside `host`.
 * Zero DOM nodes and zero `<style>` injection until activated via `BUILDING_HUD_EVENT`.
 */
export function mountBuildingPanel(host: HTMLElement): BuildingPanelHandle {
  const doc = host.ownerDocument ?? document;
  host.hidden = true;
  host.replaceChildren();

  let built = false;
  let headStyleOwned = false;
  let destroyed = false;
  let lastDetail: BuildingHudDetail | null = null;
  let lastMsg = '';

  let shelterEl: HTMLElement | null = null;
  let metaEl: HTMLElement | null = null;
  let rotateBtn: HTMLButtonElement | null = null;
  let snapBtn: HTMLButtonElement | null = null;
  let placeBtn: HTMLButtonElement | null = null;
  let removeBtn: HTMLButtonElement | null = null;
  let liveEl: HTMLElement | null = null;
  const partBtns = new Map<BuildingPartKind, HTMLButtonElement>();

  function emitAction(detail: BuildingActionDetail): void {
    if (destroyed) return;
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(BUILDING_ACTION_EVENT, { detail }));
      }
    } catch {
      // Isolate throwing host action listeners so building controls remain responsive.
    }
  }

  let expanded = false;
  let finishBtn: HTMLButtonElement | null = null;
  function buildDom(showExtra: boolean): void {
    if (built && expanded === showExtra) return;
    if (built) {
      host.replaceChildren();
      partBtns.clear();
    }
    expanded = showExtra;
    built = true;
    if (!headStyleOwned) headStyleOwned = acquireHeadStyle(doc);

    shelterEl = h('span', { class: 'aw-bld-shelter', 'data-sheltered': 'false' }, 'Open · 0W/0R');
    metaEl = h('div', { class: 'aw-bld-meta' }, 'Ready');

    const paletteEl = h('div', {
      class: 'aw-bld-palette',
      role: 'group',
      'aria-label': 'Modular building parts',
    });
    for (const kind of expanded ? BUILDING_PART_KINDS : BUILDING_PART_KINDS.slice(0, 5)) {
      const meta = BUILDING_PART_META[kind];
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-bld-part',
          'data-part': kind,
          'aria-pressed': 'false',
          'aria-label': `${meta.label} (${meta.role})`,
        },
        h('span', undefined, meta.glyph),
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        if (destroyed) return;
        emitAction({ action: 'select-part', partKind: kind });
      });
      partBtns.set(kind, btn);
      paletteEl.appendChild(btn);
    }

    rotateBtn = h(
      'button',
      { type: 'button', class: 'aw-bld-rotate' },
      'Rot 0°',
    ) as HTMLButtonElement;
    rotateBtn.addEventListener('click', () => {
      if (destroyed) return;
      emitAction({ action: 'rotate-step', deltaDeg: 90 });
    });

    snapBtn = h(
      'button',
      { type: 'button', class: 'aw-bld-snap', 'aria-pressed': 'true' },
      `Snap ${BUILDING_GRID_M.toFixed(1)}m`,
    ) as HTMLButtonElement;
    snapBtn.addEventListener('click', () => {
      if (destroyed) return;
      const next = !(lastDetail?.snapEnabled ?? true);
      emitAction({ action: 'toggle-snap', snapEnabled: next });
    });

    placeBtn = h('button', { type: 'button', class: 'aw-bld-place' }, 'Place') as HTMLButtonElement;
    placeBtn.addEventListener('click', () => {
      if (destroyed || !lastDetail?.validPlacement) return;
      emitAction({
        action: 'place-part',
        partKind: lastDetail.selectedPart,
        yawDeg: lastDetail.yawDeg,
        snapEnabled: lastDetail.snapEnabled,
      });
    });

    removeBtn = h(
      'button',
      { type: 'button', class: 'aw-bld-remove', 'aria-label': 'Remove nearest building part' },
      'Remove',
    ) as HTMLButtonElement;
    removeBtn.addEventListener('click', () => {
      if (destroyed) return;
      emitAction({ action: 'remove-nearest' });
    });

    finishBtn = expanded
      ? (h(
          'button',
          { type: 'button', class: 'aw-bld-snap aw-bld-finish' },
          'Finish: Original',
        ) as HTMLButtonElement)
      : null;
    finishBtn?.addEventListener('click', () => {
      if (destroyed || !lastDetail) return;
      emitAction({
        action: 'select-part',
        partKind: lastDetail.selectedPart,
        mat: ((lastDetail.selectedMat ?? 0) + 1) % 3,
      });
    });
    liveEl = h('div', { class: 'aw-sr-only', 'aria-live': 'polite' }, '');

    host.append(
      h(
        'div',
        { class: 'aw-bld-head' },
        h('span', { class: 'aw-bld-title' }, 'Builder Kit'),
        shelterEl,
      ),
      metaEl,
      paletteEl,
      ...(finishBtn ? [finishBtn] : []),
      h('div', { class: 'aw-bld-controls' }, rotateBtn, snapBtn, placeBtn, removeBtn),
      liveEl,
    );
  }

  function applySnapshot(rawDetail: BuildingHudDetail): void {
    if (destroyed) return;
    const detail = normalizeBuildingHudDetail(rawDetail);
    if (!detail) return;
    lastDetail = detail;
    if (!detail.active || detail.visible === false) {
      host.hidden = true;
      return;
    }
    buildDom((detail.unlockedKinds?.length ?? 0) > 5);
    if (finishBtn)
      setText(
        finishBtn,
        `Finish: ${['Original', 'Verdigris', 'Red sandstone'][detail.selectedMat ?? 0]}`,
      );
    host.hidden = false;

    const enc = detail.enclosedShelter;
    if (shelterEl) {
      setAttr(shelterEl, 'data-sheltered', enc.sheltered ? 'true' : 'false');
      setText(
        shelterEl,
        enc.sheltered
          ? `Sheltered · ${enc.wallCount}W/${enc.roofCount}R`
          : `Open · ${enc.wallCount}W/${enc.roofCount}R`,
      );
    }

    const partMeta = BUILDING_PART_META[detail.selectedPart];
    if (metaEl) {
      setText(
        metaEl,
        `${partMeta.label} · ${detail.count}/${detail.maxParts} · ${detail.placementReason}`,
      );
    }

    const unlockedSet = detail.unlockedKinds ? new Set(detail.unlockedKinds) : null;
    for (const [kind, btn] of partBtns) {
      setAttr(btn, 'aria-pressed', kind === detail.selectedPart ? 'true' : 'false');
      btn.disabled = unlockedSet ? !unlockedSet.has(kind) : false;
    }

    if (rotateBtn) setText(rotateBtn, `Rot ${detail.yawDeg}°`);
    if (snapBtn) {
      setAttr(snapBtn, 'aria-pressed', detail.snapEnabled ? 'true' : 'false');
      setText(
        snapBtn,
        detail.snapEnabled
          ? `Snap ${BUILDING_GRID_M.toFixed(0)}×${BUILDING_STEP_H_M.toFixed(1)}m`
          : 'Free Place',
      );
    }
    if (placeBtn) placeBtn.disabled = !detail.validPlacement || detail.count >= detail.maxParts;
    if (removeBtn) removeBtn.disabled = detail.count <= 0;

    const msgKey = detail.statusMessage ?? (enc.sheltered ? 'sheltered' : '');
    if (liveEl && msgKey && msgKey !== lastMsg) {
      lastMsg = msgKey;
      setText(
        liveEl,
        detail.statusMessage ??
          `Enclosed shelter active (${enc.wallCount} walls, ${enc.roofCount} roof parts).`,
      );
    }
  }

  function onBuildingEvent(ev: Event): void {
    if (destroyed || !ev || typeof ev !== 'object') return;
    const clean = normalizeBuildingHudDetail((ev as CustomEvent).detail);
    if (!clean) return;
    applySnapshot(clean);
  }

  try {
    doc.addEventListener(BUILDING_HUD_EVENT, onBuildingEvent);
  } catch {
    // Isolate minimal host documents without event listener support.
  }
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(BUILDING_READY_EVENT));
    }
  } catch {
    // Isolate throwing replay listeners on mount.
  }

  return {
    applySnapshot,
    render() {
      // Strictly dormant: zero per-frame DOM touches.
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      built = false;
      lastDetail = null;
      lastMsg = '';
      try {
        doc.removeEventListener(BUILDING_HUD_EVENT, onBuildingEvent);
      } catch {
        // Ignore teardown errors on minimal host documents.
      }
      if (headStyleOwned) {
        headStyleOwned = false;
        releaseHeadStyle(doc);
      }
      host.replaceChildren();
      host.hidden = true;
      shelterEl = null;
      metaEl = null;
      rotateBtn = null;
      snapBtn = null;
      placeBtn = null;
      removeBtn = null;
      liveEl = null;
      partBtns.clear();
    },
  };
}

const panel: Panel = {
  id: 'building',
  area: 'top-right',
  order: 8,
  mount({ el }) {
    return mountBuildingPanel(el);
  },
};

export default panel;
