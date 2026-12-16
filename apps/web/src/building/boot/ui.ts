import { buildAdjustLabel, buildAimLabel, buildMoveLabel } from '../aim.ts';
import {
  BUILDING_HOWTO_HINT,
  type BuildingBridgeState,
  type BuildingBridgeUiRefs,
  formatPartShortName,
} from './helpers.ts';

/** Style element id for the in-panel Building onboarding, biome palette & Option B anchor strip. */
export const BUILDING_V3_STYLE_ID = 'aw-building-v3-styles';

/** Ref-counted in-panel CSS (zero floating HUD pills, zero `!important`, mobile clamp, full forced-colors & Clean View parity). */
export const BUILDING_V3_CSS = `
.aw-bld-v3-hint {
  display: flex;
  flex-direction: column;
  gap: 0.28rem;
  margin-top: 0.44rem;
  padding: 0.38rem 0.52rem;
  border-radius: 0.44rem;
  border: 1px solid #3c5476;
  background: #131c2e;
  color: #e6eefb;
  font-size: 0.72em;
  line-height: 1.35;
  box-sizing: border-box;
  max-width: 100%;
}
.aw-bld-v3-hint[hidden],
html.aw-clean .aw-bld-v3-hint,
body.aw-clean .aw-bld-v3-hint,
.aw-clean .aw-bld-v3-hint,
.aw-ui.aw-clean .aw-bld-v3-hint,
body:has(.aw-ui.aw-clean) .aw-bld-v3-hint {
  display: none;
}
.aw-bld-v3-hint[data-glass-blocked="true"] {
  border-color: #67e8f9;
  background: #0f2536;
  color: #e9fbff;
}
.aw-bld-v4-howto {
  padding: 0.22rem 0.42rem;
  border-radius: 0.34rem;
  border: 1px solid #3a5275;
  background: #18253d;
  color: #e9f2ff;
  font-weight: 600;
}
.aw-bld-v3-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.3rem;
}
.aw-bld-v3-biome {
  font-weight: 700;
  color: #93e5ff;
}
.aw-bld-v3-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.1rem 0.42rem;
  border-radius: 999px;
  border: 1px solid #4c6487;
  background: #182338;
  color: #f4f7fc;
  font-weight: 600;
  white-space: nowrap;
}
.aw-bld-v3-hint[data-glass-blocked="true"] .aw-bld-v3-badge {
  border-color: #67e8f9;
  background: #0d3b4c;
  color: #b8f3ff;
}
.aw-bld-v3-copy {
  color: #cbd7ea;
}
.aw-bld-v4-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem;
  margin-top: 0.08rem;
}
.aw-ui button.aw-bld-v4-preset,
button.aw-bld-v4-preset,
.aw-ui button.aw-bld-v4-undo,
button.aw-bld-v4-undo {
  padding: 0.22rem 0.5rem;
  border-radius: 0.38rem;
  border: 1px solid #596c8c;
  background: #172338;
  background-color: #172338;
  color: #f4f7fc;
  font-size: 0.96em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-bld-v4-preset:hover:not(:disabled),
button.aw-bld-v4-preset:hover:not(:disabled),
.aw-ui button.aw-bld-v4-undo:hover:not(:disabled),
button.aw-bld-v4-undo:hover:not(:disabled) {
  background: #223250;
  background-color: #223250;
  border-color: #93e5ff;
}
.aw-ui button.aw-bld-v4-preset[aria-pressed="true"],
button.aw-bld-v4-preset[aria-pressed="true"] {
  background: #183044;
  background-color: #183044;
  color: #b8f3ff;
  border-color: #67e8f9;
}
.aw-ui button.aw-bld-v4-undo:disabled,
button.aw-bld-v4-undo:disabled {
  background: #1a2130;
  background-color: #1a2130;
  color: #8f9bb3;
  border-color: #343e52;
  cursor: not-allowed;
}
.aw-ui button.aw-bld-v4-preset:focus-visible,
button.aw-bld-v4-preset:focus-visible,
.aw-ui button.aw-bld-v4-undo:focus-visible,
button.aw-bld-v4-undo:focus-visible {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 2px;
}
@media (max-width: 640px) {
  .aw-panel.aw-p-building {
    min-width: 0;
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    box-sizing: border-box;
  }
  .aw-bld-v3-badge {
    white-space: normal;
  }
  .aw-ui button.aw-bld-v4-preset,
  button.aw-bld-v4-preset,
  .aw-ui button.aw-bld-v4-undo,
  button.aw-bld-v4-undo {
    min-height: 44px;
    padding: 0.36rem 0.68rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-bld-v3-hint,
  .aw-ui button.aw-bld-v4-preset,
  button.aw-bld-v4-preset,
  .aw-ui button.aw-bld-v4-undo,
  button.aw-bld-v4-undo {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-bld-v3-hint,
  .aw-bld-v3-hint[data-glass-blocked="true"],
  .aw-bld-v4-howto {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    forced-color-adjust: auto;
  }
  .aw-bld-v3-biome,
  .aw-bld-v3-copy {
    color: CanvasText;
  }
  .aw-bld-v3-badge {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-bld-v3-hint[data-glass-blocked="true"] .aw-bld-v3-badge {
    background: Canvas;
    color: Highlight;
    border: 1px solid Highlight;
  }
  .aw-ui button.aw-bld-v4-preset,
  .aw-ui button.aw-bld-v4-preset:hover:not(:disabled),
  button.aw-bld-v4-preset,
  button.aw-bld-v4-preset:hover:not(:disabled),
  .aw-ui button.aw-bld-v4-undo,
  .aw-ui button.aw-bld-v4-undo:hover:not(:disabled),
  button.aw-bld-v4-undo,
  button.aw-bld-v4-undo:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
  }
  .aw-ui button.aw-bld-v4-preset[aria-pressed="true"],
  .aw-ui button.aw-bld-v4-preset[aria-pressed="true"]:hover:not(:disabled),
  button.aw-bld-v4-preset[aria-pressed="true"],
  button.aw-bld-v4-preset[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-bld-v4-undo:disabled,
  button.aw-bld-v4-undo:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-bld-v4-preset:focus-visible,
  button.aw-bld-v4-preset:focus-visible,
  .aw-ui button.aw-bld-v4-undo:focus-visible,
  button.aw-bld-v4-undo:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
.aw-bld-reticle {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  z-index: 9;
  pointer-events: none;
  user-select: none;
  width: 0;
  height: 0;
}
.aw-bld-reticle[hidden] { display: none; }
html.aw-clean .aw-bld-reticle,
body.aw-clean .aw-bld-reticle,
body:has(.aw-ui.aw-clean) .aw-bld-reticle { display: none; }
.aw-bld-reticle-mark {
  position: absolute;
  left: -15px;
  top: -15px;
  width: 30px;
  height: 30px;
  box-sizing: border-box;
  border: 3px solid #6ee7a0;
  border-radius: 6px;
  box-shadow: 0 0 0 1px rgba(10, 15, 24, 0.8);
  display: grid;
  place-items: center;
  color: #ffffff;
  font: 700 20px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  text-shadow: 0 0 3px #000;
  transition: transform 140ms ease;
}
.aw-bld-reticle[data-state="blocked"] .aw-bld-reticle-mark {
  border-color: #f87171;
  border-style: dashed;
  border-radius: 999px;
}
.aw-bld-reticle[data-flash="placed"] .aw-bld-reticle-mark {
  transform: scale(1.45);
  border-color: #ffffff;
}
.aw-bld-reticle-label {
  position: absolute;
  left: 0;
  bottom: 26px;
  transform: translateX(-50%);
  padding: 4px 11px;
  border-radius: 999px;
  background: rgba(12, 18, 28, 0.88);
  border: 1px solid rgba(110, 231, 160, 0.5);
  color: #f0f6fc;
  font: 600 13px/1.3 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  white-space: nowrap;
  max-width: calc(100vw - 24px);
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-bld-reticle[data-state="blocked"] .aw-bld-reticle-label {
  border-color: rgba(248, 113, 113, 0.7);
  color: #fee2e2;
}
.aw-bld-reticle[data-flash="placed"] .aw-bld-reticle-label {
  background: #14532d;
  border-color: #bbf7d0;
  color: #ffffff;
}
@media (prefers-reduced-motion: reduce) {
  .aw-bld-reticle-mark { transition: none; }
  .aw-bld-reticle[data-flash="placed"] .aw-bld-reticle-mark { transform: none; }
}
@media (forced-colors: active) {
  .aw-bld-reticle-mark { border-color: CanvasText; color: CanvasText; forced-color-adjust: auto; }
  .aw-bld-reticle-label {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    forced-color-adjust: auto;
  }
}
`;

/** How long "Wall placed · Ctrl+Z to undo" stays by the reticle, ms. */
export const BUILD_PLACED_FLASH_MS = 2600;
/** How long a newly placed part keeps its confirmation pulse, ms (#4839). */
export const BUILD_PLACED_PULSE_MS = 550;
export const BUILD_RETICLE_CLASS = 'aw-bld-reticle';

const buildingV3StyleRefCount = new WeakMap<Document, number>();

export function acquireBuildingV3Styles(doc: Document | undefined): void {
  if (!doc) return;
  const prev = buildingV3StyleRefCount.get(doc) ?? 0;
  buildingV3StyleRefCount.set(doc, prev + 1);
  if (prev > 0) return;
  if (typeof doc.getElementById !== 'function' || typeof doc.createElement !== 'function') return;
  try {
    if (doc.getElementById(BUILDING_V3_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = BUILDING_V3_STYLE_ID;
    style.textContent = BUILDING_V3_CSS;
    const host = doc.head ?? doc.documentElement;
    host?.appendChild?.(style);
  } catch {
    // Isolate style injection errors on minimal document stubs.
  }
}

export function releaseBuildingV3Styles(doc: Document | undefined): void {
  if (!doc) return;
  const count = buildingV3StyleRefCount.get(doc) ?? 0;
  if (count <= 0) return;
  const next = count - 1;
  if (next > 0) {
    buildingV3StyleRefCount.set(doc, next);
    return;
  }
  buildingV3StyleRefCount.delete(doc);
  if (typeof doc.getElementById !== 'function') return;
  try {
    doc.getElementById(BUILDING_V3_STYLE_ID)?.remove?.();
  } catch {
    // Isolate teardown errors on minimal document stubs.
  }
}

export function createEmptyBuildingUiRefs(): BuildingBridgeUiRefs {
  return {
    hintEl: null,
    hintHowtoEl: null,
    hintBiomeEl: null,
    hintBadgeEl: null,
    hintCopyEl: null,
    hintPresetBtn: null,
    hintUndoBtn: null,
    reticleEl: null,
    reticleMarkEl: null,
    reticleLabelEl: null,
  };
}

export function removeBuildingHintStrip(
  ui: BuildingBridgeUiRefs,
  onPresetClick: () => void,
  onUndoClick: () => void,
): void {
  try {
    ui.hintPresetBtn?.removeEventListener?.('click', onPresetClick);
    ui.hintUndoBtn?.removeEventListener?.('click', onUndoClick);
    ui.hintEl?.remove?.();
  } catch {
    // Isolate DOM removal errors on stub documents.
  }
  ui.hintEl = null;
  ui.hintHowtoEl = null;
  ui.hintBiomeEl = null;
  ui.hintBadgeEl = null;
  ui.hintCopyEl = null;
  ui.hintPresetBtn = null;
  ui.hintUndoBtn = null;
}

export function syncBuildingHintStrip(
  state: BuildingBridgeState,
  ui: BuildingBridgeUiRefs,
  doc: Document | undefined,
  onPresetClick: () => void,
  onUndoClick: () => void,
): void {
  if (state.stopped || !doc || !state.currentSpec || !state.panelOpen) {
    if (ui.hintEl) ui.hintEl.hidden = true;
    return;
  }
  if (typeof doc.querySelector !== 'function' || typeof doc.createElement !== 'function') return;
  let panelEl: Element | null = null;
  try {
    panelEl = doc.querySelector('.aw-panel.aw-p-building');
  } catch {
    return;
  }
  if (!panelEl) return;

  if (!ui.hintEl || ui.hintEl.parentNode !== panelEl) {
    removeBuildingHintStrip(ui, onPresetClick, onUndoClick);
    try {
      const root = doc.createElement('div');
      root.className = 'aw-bld-v3-hint';
      root.setAttribute('data-building-v3-hint', 'true');

      const howto = doc.createElement('div');
      howto.className = 'aw-bld-v4-howto';
      howto.setAttribute('data-building-howto', 'true');
      howto.textContent = BUILDING_HOWTO_HINT;

      const head = doc.createElement('div');
      head.className = 'aw-bld-v3-head';
      const biome = doc.createElement('span');
      biome.className = 'aw-bld-v3-biome';
      const badge = doc.createElement('span');
      badge.className = 'aw-bld-v3-badge';
      head.appendChild(biome);
      head.appendChild(badge);

      const copy = doc.createElement('span');
      copy.className = 'aw-bld-v3-copy';

      const actions = doc.createElement('div');
      actions.className = 'aw-bld-v4-actions';
      const presetBtn = doc.createElement('button');
      presetBtn.type = 'button';
      presetBtn.className = 'aw-bld-v4-preset';
      presetBtn.setAttribute('data-building-preset-btn', 'true');
      presetBtn.addEventListener('click', onPresetClick);

      const undoBtn = doc.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'aw-bld-v4-undo';
      undoBtn.setAttribute('data-building-undo-btn', 'true');
      undoBtn.setAttribute('aria-label', 'Undo last placed building part');
      undoBtn.addEventListener('click', onUndoClick);

      actions.appendChild(presetBtn);
      actions.appendChild(undoBtn);

      root.appendChild(howto);
      root.appendChild(head);
      root.appendChild(copy);
      root.appendChild(actions);
      panelEl.appendChild(root);

      ui.hintEl = root;
      ui.hintHowtoEl = howto;
      ui.hintBiomeEl = biome;
      ui.hintBadgeEl = badge;
      ui.hintCopyEl = copy;
      ui.hintPresetBtn = presetBtn;
      ui.hintUndoBtn = undoBtn;
    } catch {
      return;
    }
  }

  if (
    !ui.hintEl ||
    !ui.hintHowtoEl ||
    !ui.hintBiomeEl ||
    !ui.hintBadgeEl ||
    !ui.hintCopyEl ||
    !ui.hintPresetBtn ||
    !ui.hintUndoBtn
  ) {
    return;
  }
  ui.hintEl.hidden = false;
  ui.hintEl.setAttribute('data-generator', state.lastBiomeHint.generator);
  ui.hintEl.setAttribute(
    'data-glass-blocked',
    state.lastStripInfo.onOptionBWindow ? 'true' : 'false',
  );
  ui.hintHowtoEl.textContent = BUILDING_HOWTO_HINT;
  ui.hintBiomeEl.textContent = `${state.lastBiomeHint.biomeName} · ${state.lastBiomeHint.paletteName}`;
  ui.hintBadgeEl.textContent = state.lastStripInfo.anchorLabel;
  ui.hintCopyEl.textContent = state.lastBiomeHint.materialHint;
  const presetActive = state.selectedPart === state.lastBiomeHint.recommendedPart;
  ui.hintPresetBtn.setAttribute('aria-pressed', presetActive ? 'true' : 'false');
  ui.hintPresetBtn.textContent = `Use ${formatPartShortName(state.lastBiomeHint.recommendedPart)}`;
  ui.hintUndoBtn.disabled = state.parts.length === 0;
  ui.hintUndoBtn.textContent = state.parts.length > 0 ? `Undo (${state.parts.length})` : 'Undo';
}

export function ensureBuildingReticle(ui: BuildingBridgeUiRefs, doc: Document | undefined): void {
  if (ui.reticleEl || !doc || typeof doc.createElement !== 'function' || !doc.body) return;
  const root = doc.createElement('div');
  root.className = BUILD_RETICLE_CLASS;
  root.hidden = true;
  const mark = doc.createElement('div');
  mark.className = 'aw-bld-reticle-mark';
  mark.setAttribute('aria-hidden', 'true');
  const label = doc.createElement('div');
  label.className = 'aw-bld-reticle-label';
  label.setAttribute('role', 'status');
  label.setAttribute('aria-live', 'polite');
  root.append(label, mark);
  doc.body.append(root);
  ui.reticleEl = root;
  ui.reticleMarkEl = mark;
  ui.reticleLabelEl = label;
}

export function syncBuildingReticle(
  state: BuildingBridgeState,
  ui: BuildingBridgeUiRefs,
  aimedIdx: number,
): void {
  if (!ui.reticleEl || !ui.reticleMarkEl || !ui.reticleLabelEl) return;
  const show = state.panelOpen && !state.stopped;
  if (ui.reticleEl.hidden !== !show) ui.reticleEl.hidden = !show;
  if (!show) return;
  const aimedKind = aimedIdx >= 0 ? state.parts[aimedIdx]?.kind : undefined;
  // Aiming at a placed part is not an error, even when the same part cannot go there again.
  const blocked = state.lastAim.state !== 'ok' && state.lastAim.state !== 'unknown' && !aimedKind;
  const reticleState = blocked && !state.flashText ? 'blocked' : 'ok';
  if (ui.reticleEl.dataset.state !== reticleState) ui.reticleEl.dataset.state = reticleState;
  const flash = state.flashText ? 'placed' : '';
  if ((ui.reticleEl.dataset.flash ?? '') !== flash) ui.reticleEl.dataset.flash = flash;
  // The mark's shape changes with the state as well as its colour: a square frame when the
  // part can go here, a dashed circle with a cross when it cannot.
  const glyph = state.flashText ? '✓' : blocked ? '×' : '';
  if (ui.reticleMarkEl.textContent !== glyph) ui.reticleMarkEl.textContent = glyph;
  const text =
    state.flashText ||
    (state.held
      ? buildMoveLabel(
          state.held.rec.kind,
          state.lastAim.state === 'ok' || state.lastAim.state === 'unknown',
        )
      : aimedKind
        ? buildAdjustLabel(aimedKind)
        : buildAimLabel(state.lastAim, state.selectedPart));
  if (ui.reticleLabelEl.textContent !== text) ui.reticleLabelEl.textContent = text;
}
