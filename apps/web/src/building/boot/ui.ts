import { buildAdjustLabel, buildAimLabel, buildMoveLabel } from '../aim.ts';
import {
  BUILDING_HOWTO_HINT,
  type BuildingBridgeState,
  type BuildingBridgeUiRefs,
  formatPartShortName,
} from './helpers.ts';
import { BUILD_RETICLE_CLASS } from './styles.ts';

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
