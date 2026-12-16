// Synchronizes DOM tabs, packs, quick controls, sliders, banner, and option rows (`#6955`).
import { formatShortcut } from '@arcward/ui';
import { describeOptionControlState, getOptionVisualGuidance } from '../living-ring-guidance.ts';
import { appendOptionGuidanceMarkup } from '../living-ring-guide-dom.ts';
import {
  countOptionsByCategory,
  countRingTravelPackEnabled,
  DEFAULT_CAMERA_FOV_DEG,
  filterOptionCatalog,
  isFieldPackFullyEnabled,
  isRingTravelPackEnabled,
  type OptionToggleDefinition,
  RING_TRAVEL_PACK_FLAGS,
  resolveEffectiveOptionEnabled,
} from '../preferences.ts';
import type { OptionsRuntimeState } from './types.ts';

interface SyncUiParams {
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly state: OptionsRuntimeState;
  readonly urlRequested: ReadonlySet<string>;
  readonly activeFlagsSet: ReadonlySet<string>;
  readonly pendingReloadFlags: ReadonlySet<string>;
  readonly lowStart: boolean;
  readonly onToggleOption: (flag: string) => void;
  readonly onResetOptionToAuto: (flag: string) => void;
}

/** Updates all DOM badges, sliders, visibility flags, banners, and option rows from `state`. */
export function syncOptionsDrawerUi(params: SyncUiParams): void {
  const {
    doc,
    win,
    state,
    urlRequested,
    activeFlagsSet,
    pendingReloadFlags,
    lowStart,
    onToggleOption,
    onResetOptionToAuto,
  } = params;
  if (state.stopped) return;

  const { refs, prefs, a11yPrefs, activeCategory, searchQuery } = state;
  const categoryCounts = countOptionsByCategory(searchQuery);
  for (const [cat, btn] of refs.tabButtons) {
    btn.setAttribute('aria-selected', cat === activeCategory ? 'true' : 'false');
    const badge = refs.tabBadgeEls.get(cat);
    if (badge) badge.textContent = String(categoryCounts[cat] ?? 0);
  }
  if (refs.fieldPackBtnRef) {
    const packOn = isFieldPackFullyEnabled(prefs, urlRequested, activeFlagsSet);
    refs.fieldPackBtnRef.setAttribute('aria-pressed', packOn ? 'true' : 'false');
  }
  if (refs.ringTravelPackBtnRef) {
    const travelOn = isRingTravelPackEnabled(prefs, urlRequested, activeFlagsSet);
    const travelActive = countRingTravelPackEnabled(prefs, urlRequested, activeFlagsSet);
    refs.ringTravelPackBtnRef.setAttribute('aria-pressed', travelOn ? 'true' : 'false');
    refs.ringTravelPackBtnRef.setAttribute(
      'aria-label',
      `Ring Travel Pack (All ${RING_TRAVEL_PACK_FLAGS.length}): ${travelActive} of ${RING_TRAVEL_PACK_FLAGS.length} enabled`,
    );
    if (refs.ringTravelPackBadgeEl) {
      refs.ringTravelPackBadgeEl.textContent = `${travelActive}/${RING_TRAVEL_PACK_FLAGS.length}`;
    }
  }
  for (const [id, btn] of refs.habitatButtons) {
    btn.setAttribute('aria-pressed', id === state.currentHabitat ? 'true' : 'false');
  }
  if (refs.muteBtnRef) {
    refs.muteBtnRef.setAttribute('aria-pressed', prefs.audioMuted ? 'true' : 'false');
    refs.muteBtnRef.textContent = prefs.audioMuted ? 'Muted (Unmute)' : 'Sound: On (Mute)';
  }
  if (refs.uiScaleSliderEl && refs.uiScaleValueEl) {
    const pct = Math.round(a11yPrefs.uiScale * 100);
    refs.uiScaleSliderEl.value = String(pct);
    refs.uiScaleValueEl.textContent = `${pct}%`;
  }
  if (refs.fovSliderEl && refs.fovValueEl) {
    refs.fovSliderEl.value = String(prefs.fovDeg);
    refs.fovValueEl.textContent = `${prefs.fovDeg}°`;
  }
  if (refs.fovResetBtnEl) {
    refs.fovResetBtnEl.disabled = prefs.fovDeg === DEFAULT_CAMERA_FOV_DEG;
  }
  if (refs.captionScaleSliderEl && refs.captionScaleValueEl) {
    const pct = Math.round(a11yPrefs.captionScale * 100);
    refs.captionScaleSliderEl.value = String(pct);
    refs.captionScaleValueEl.textContent = `${pct}%`;
  }
  if (refs.ambienceSliderEl && refs.ambienceValueEl) {
    const pct = Math.round(a11yPrefs.ambienceGain * 100);
    refs.ambienceSliderEl.value = String(pct);
    refs.ambienceValueEl.textContent = `${pct}%`;
  }
  if (refs.effectsSliderEl && refs.effectsValueEl) {
    const pct = Math.round(a11yPrefs.effectsGain * 100);
    refs.effectsSliderEl.value = String(pct);
    refs.effectsValueEl.textContent = `${pct}%`;
  }
  if (refs.uiVolSliderEl && refs.uiVolValueEl) {
    const pct = Math.round(a11yPrefs.uiGain * 100);
    refs.uiVolSliderEl.value = String(pct);
    refs.uiVolValueEl.textContent = `${pct}%`;
  }
  const a11yMap: Record<string, boolean> = {
    monoAudio: a11yPrefs.monoAudio,
    highContrast: a11yPrefs.highContrast,
    reducedMotion: a11yPrefs.reducedMotion,
    softenFlashes: a11yPrefs.softenFlashes,
    holdToToggleInput: Boolean(a11yPrefs.holdToToggleInput),
  };
  for (const [key, btn] of refs.a11yToggleButtons) {
    btn.setAttribute('aria-pressed', a11yMap[key] ? 'true' : 'false');
  }
  const isSearching = searchQuery.trim().length > 0;
  if (refs.quickWorldBoxEl) {
    refs.quickWorldBoxEl.hidden =
      isSearching || (activeCategory !== 'all' && activeCategory !== 'world-visuals');
  }
  if (refs.quickAudioBoxEl) {
    refs.quickAudioBoxEl.hidden =
      isSearching || (activeCategory !== 'all' && activeCategory !== 'audio-captions');
  }
  if (refs.quickComfortBoxEl) {
    refs.quickComfortBoxEl.hidden =
      isSearching || (activeCategory !== 'all' && activeCategory !== 'hud-comfort');
  }
  if (refs.reloadBannerEl && refs.reloadLabelEl && refs.reloadBtnEl) {
    refs.reloadBannerEl.hidden = pendingReloadFlags.size === 0;
    refs.reloadLabelEl.textContent = `${pendingReloadFlags.size} visual/world option${pendingReloadFlags.size === 1 ? '' : 's'} queued for next reload.`;
    refs.reloadBtnEl.textContent = `Apply & Reload (${pendingReloadFlags.size})`;
  }
  if (refs.statusEl) refs.statusEl.textContent = state.statusText;
  if (refs.triggerBtn) refs.triggerBtn.setAttribute('aria-expanded', state.open ? 'true' : 'false');

  if (refs.listEl && doc) {
    const items: OptionToggleDefinition[] = filterOptionCatalog(searchQuery, activeCategory);
    const nodes: HTMLLIElement[] = [];
    if (items.length === 0) {
      const empty = doc.createElement('li');
      empty.className = 'aw-opt-empty';
      empty.setAttribute('role', 'status');
      const trimmed = searchQuery.trim();
      empty.textContent = trimmed
        ? `No options match "${trimmed}". Press Escape to clear filter.`
        : 'No options in this category.';
      nodes.push(empty);
    }
    for (const item of items) {
      const isOn = resolveEffectiveOptionEnabled(item.flag, prefs, urlRequested, activeFlagsSet, {
        lowStart,
        pendingReloadFlags,
      });
      const controlState = describeOptionControlState(
        item.flag,
        prefs,
        urlRequested,
        activeFlagsSet,
        { lowStart, pendingReloadFlags, catalogEntry: item, effectiveEnabled: isOn },
      );
      const guidance = getOptionVisualGuidance(item.flag);
      const li = doc.createElement('li');
      li.className = 'aw-opt-item';
      li.dataset.optionFlag = item.flag;

      const copy = doc.createElement('div');
      copy.className = 'aw-opt-item-copy';
      const nameEl = doc.createElement('span');
      nameEl.className = 'aw-opt-item-name';
      nameEl.textContent = item.shortcut
        ? `${item.label} (${formatShortcut(item.shortcut, { nav: win?.navigator })})`
        : item.label;
      const descEl = doc.createElement('span');
      descEl.className = 'aw-opt-item-desc';
      descEl.textContent = item.description;
      copy.appendChild(nameEl);
      copy.appendChild(descEl);
      const describedBy = appendOptionGuidanceMarkup(doc, copy, item.flag, controlState, guidance);

      const actions = doc.createElement('div');
      actions.className = 'aw-opt-item-actions';

      const toggleBtn = doc.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'aw-opt-btn';
      toggleBtn.dataset.optionToggle = item.flag;
      toggleBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
      toggleBtn.setAttribute('aria-label', `${item.label}: ${isOn ? 'On' : 'Off'}`);
      if (describedBy) toggleBtn.setAttribute('aria-describedby', describedBy);
      toggleBtn.textContent = isOn ? 'On' : 'Off';
      toggleBtn.addEventListener('click', () => {
        onToggleOption(item.flag);
      });
      actions.appendChild(toggleBtn);

      if (controlState.canResetToAuto) {
        const autoBtn = doc.createElement('button');
        autoBtn.type = 'button';
        autoBtn.className = 'aw-opt-btn';
        autoBtn.dataset.optionAuto = item.flag;
        autoBtn.setAttribute('aria-label', `Return ${item.label} to automatic selection`);
        autoBtn.textContent = 'Use Auto';
        autoBtn.addEventListener('click', () => {
          onResetOptionToAuto(item.flag);
        });
        actions.appendChild(autoBtn);
      }

      li.appendChild(copy);
      li.appendChild(actions);
      nodes.push(li);
    }
    refs.listEl.replaceChildren(...nodes);
  }
}
