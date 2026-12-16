// Dialog, capture-phase keyboard, habitat select, and perf HUD sync bindings (`#6955`).
import { PERF_PROFILER_FLAG } from '../../perf-profiler/model.ts';
import { PERF_HUD_CHANGE_EVENT, type PerfHudChangeDetail } from '../../perf-profiler/toggle.ts';
import { resolveEffectiveOptionEnabled } from '../preferences.ts';
import {
  HABITAT_SELECT_EVENT,
  isOptionsCleanViewActive,
  safeCall,
  shouldHandleOptionsDrawerEscape,
  shouldToggleOptionsDrawerKey,
} from './helpers.ts';
import type { HabitatPresetId, HabitatSelectDetail, OptionsRuntimeState } from './types.ts';

interface BindEventsParams {
  readonly doc: Document;
  readonly win: Window | undefined;
  readonly dialog: HTMLDialogElement;
  readonly state: OptionsRuntimeState;
  readonly urlRequested: ReadonlySet<string>;
  readonly activeFlagsSet: ReadonlySet<string>;
  readonly removers: Array<() => void>;
  readonly onSetOpen: (open: boolean) => void;
  readonly onSelectHabitat: (presetId: HabitatPresetId) => Promise<boolean>;
  readonly onToggleOption: (flagName: string, explicit?: boolean) => boolean;
  readonly syncUi: () => void;
}

/**
 * Attaches modal dialog, keyboard hotkey/Escape, habitat event, and perf-HUD listeners,
 * pushing matching removers onto `removers`.
 */
export function bindOptionsDrawerEvents(params: BindEventsParams): void {
  const {
    doc,
    win,
    dialog,
    state,
    urlRequested,
    activeFlagsSet,
    removers,
    onSetOpen,
    onSelectHabitat,
    onToggleOption,
    syncUi,
  } = params;

  const onCancel = (ev: Event) => {
    ev.preventDefault();
    if (state.searchQuery.length > 0) {
      state.searchQuery = '';
      if (state.refs.searchInputEl) state.refs.searchInputEl.value = '';
      syncUi();
      safeCall(() => state.refs.searchInputEl?.focus?.());
      return;
    }
    onSetOpen(false);
  };

  const onDialogClose = () => {
    if (state.stopped || !state.open) return;
    state.open = false;
    if (!isOptionsCleanViewActive(doc)) {
      safeCall(() => state.refs.triggerBtn?.focus?.());
    }
    syncUi();
  };

  const onDialogClick = (ev: MouseEvent) => {
    if (ev.target !== dialog || typeof dialog.getBoundingClientRect !== 'function') return;
    const rect = dialog.getBoundingClientRect();
    const clickedOutside =
      ev.clientX < rect.left ||
      ev.clientX > rect.right ||
      ev.clientY < rect.top ||
      ev.clientY > rect.bottom;
    if (clickedOutside) onSetOpen(false);
  };

  dialog.addEventListener('cancel', onCancel);
  dialog.addEventListener('close', onDialogClose);
  dialog.addEventListener('click', onDialogClick as EventListener);
  removers.push(() => dialog.removeEventListener('cancel', onCancel));
  removers.push(() => dialog.removeEventListener('close', onDialogClose));
  removers.push(() => dialog.removeEventListener('click', onDialogClick as EventListener));
  doc.body.appendChild(dialog);
  removers.push(() => dialog.remove?.());

  const onKeyDown = (ev: KeyboardEvent) => {
    if (state.stopped) return;
    if (state.open && shouldHandleOptionsDrawerEscape(ev, doc, dialog)) {
      if (state.searchQuery.length > 0) {
        ev.preventDefault();
        ev.stopPropagation?.();
        state.searchQuery = '';
        if (state.refs.searchInputEl) state.refs.searchInputEl.value = '';
        syncUi();
        safeCall(() => state.refs.searchInputEl?.focus?.());
        return;
      }
      ev.preventDefault();
      onSetOpen(false);
      return;
    }
    if (shouldToggleOptionsDrawerKey(ev, doc, dialog)) {
      ev.preventDefault();
      onSetOpen(!state.open);
    }
  };
  win?.addEventListener('keydown', onKeyDown as EventListener, true);
  removers.push(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));

  const onHabitatSelect = (ev: Event) => {
    if (state.stopped) return;
    const custom = ev as CustomEvent<HabitatSelectDetail>;
    const presetId = custom?.detail?.presetId;
    if (presetId !== 'open' && presetId !== 'closed-habitat' && presetId !== 'banded-habitat') {
      return;
    }
    ev.preventDefault?.();
    void onSelectHabitat(presetId);
  };
  doc.addEventListener(HABITAT_SELECT_EVENT, onHabitatSelect as EventListener);
  removers.push(() =>
    doc.removeEventListener(HABITAT_SELECT_EVENT, onHabitatSelect as EventListener),
  );

  // FPS counter hidden from another control (Options chip, Alt+Shift+O): clear the Drawer's saved
  // override too so it does not re-enable on next boot (#4741).
  const onPerfHudChange = (ev: Event) => {
    if (state.stopped) return;
    const detail = (ev as CustomEvent<Partial<PerfHudChangeDetail> | null>)?.detail;
    if (detail?.active !== false || detail.source === 'flag') return;
    if (
      resolveEffectiveOptionEnabled(
        PERF_PROFILER_FLAG,
        state.prefs,
        urlRequested,
        activeFlagsSet,
      ) ||
      state.prefs.flagOverrides[PERF_PROFILER_FLAG] === true
    ) {
      onToggleOption(PERF_PROFILER_FLAG, false);
    }
  };
  doc.addEventListener(PERF_HUD_CHANGE_EVENT, onPerfHudChange);
  removers.push(() => doc.removeEventListener(PERF_HUD_CHANGE_EVENT, onPerfHudChange));
}
