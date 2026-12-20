import type { App, AppRingUpdate } from '../../app.ts';
import {
  SHARED_EDITS_DELTA_EVENT,
  SHARED_EDITS_STATUS_EVENT,
  type SharedEditDeltaEventDetail,
} from '../../shared-edits/types.ts';
import type { BuildingAudioBridge } from '../audio.ts';
import {
  BUILDING_ACTION_EVENT,
  BUILDING_HUD_EVENT,
  BUILDING_READY_EVENT,
  type BuildingActionDetail,
  isValidBuildingMaterial,
  normalizeBuildingYawDeg,
} from '../types.ts';
import type { BuildingAimRenderHelpers } from './aim-render.ts';
import {
  type BuildingBridgeState,
  type BuildingBridgeUiRefs,
  emitEvent,
  isValidBuildingPartKind,
  resolveBuildingPanelKeyAction,
  shouldCloseBuildingOnEscape,
  shouldIgnoreBuildingHotkey,
} from './helpers.ts';
import type { BuildingMutationActions } from './mutations.ts';
import { syncBuildingHintStrip } from './ui.ts';

interface BuildingListenersContext {
  readonly app: App;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly audioBridge: BuildingAudioBridge;
  readonly state: BuildingBridgeState;
  readonly ui: BuildingBridgeUiRefs;
  readonly aimRender: BuildingAimRenderHelpers;
  readonly actions: BuildingMutationActions;
  readonly onPresetClick: () => void;
  readonly onUndoClick: () => void;
}

/** Registers DOM, keyboard, shared-edits, and ring-change listeners and returns an idempotent teardown callback. */
export function attachBuildingListeners(ctx: BuildingListenersContext): () => void {
  const { app, doc, win, audioBridge, state, ui, aimRender, actions, onPresetClick, onUndoClick } =
    ctx;

  const onReady = (): void => {
    if (state.stopped || !doc) return;
    emitEvent(doc, BUILDING_HUD_EVENT, state.lastHud ?? aimRender.buildHudDetail());
    syncBuildingHintStrip(state, ui, doc, onPresetClick, onUndoClick);
  };

  const onAction = (ev: Event): void => {
    if (state.stopped) return;
    const detail = (ev as CustomEvent<BuildingActionDetail>).detail;
    if (
      !detail ||
      typeof detail !== 'object' ||
      Array.isArray(detail) ||
      !Object.hasOwn(detail, 'action')
    ) {
      return;
    }
    if (detail.action === 'select-part' || detail.action === 'place-part') {
      if (
        !Object.hasOwn(detail, 'partKind') ||
        !isValidBuildingPartKind(detail.partKind) ||
        !state.choices.includes(detail.partKind)
      )
        return;
      if (Object.hasOwn(detail, 'mat')) {
        if (state.choices.length <= 5 || !isValidBuildingMaterial(detail.partKind, detail.mat))
          return;
        state.selectedMat = detail.mat;
      }
    }
    if (detail.action === 'select-part') {
      state.selectedPart = detail.partKind;
      state.statusMessage = '';
      aimRender.recomputeAndPublish(false);
      if (state.panelOpen) aimRender.refreshAim();
    } else if (detail.action === 'place-part') {
      audioBridge.unlock();
      state.selectedPart = detail.partKind;
      state.yawDeg = normalizeBuildingYawDeg(
        Object.hasOwn(detail, 'yawDeg') ? detail.yawDeg : state.yawDeg,
      );
      if (Object.hasOwn(detail, 'snapEnabled') && typeof detail.snapEnabled === 'boolean') {
        state.snapEnabled = detail.snapEnabled;
      }
      actions.placeAtAim();
    } else if (detail.action === 'rotate-step') {
      if (
        !Object.hasOwn(detail, 'deltaDeg') ||
        typeof detail.deltaDeg !== 'number' ||
        !Number.isFinite(detail.deltaDeg)
      ) {
        return;
      }
      state.yawDeg = normalizeBuildingYawDeg(state.yawDeg + detail.deltaDeg);
      aimRender.recomputeAndPublish(false);
      if (state.panelOpen) aimRender.refreshAim();
    } else if (detail.action === 'toggle-snap') {
      if (!Object.hasOwn(detail, 'snapEnabled') || typeof detail.snapEnabled !== 'boolean') return;
      state.snapEnabled = detail.snapEnabled;
      aimRender.recomputeAndPublish(false);
      if (state.panelOpen) aimRender.refreshAim();
    } else if (detail.action === 'remove-nearest') {
      audioBridge.unlock();
      let view:
        | ReturnType<NonNullable<typeof app.readCurrentView>>
        | ReturnType<NonNullable<typeof app.readLiveView>>
        | null
        | undefined;
      try {
        view = app.readCurrentView?.() ?? app.readLiveView?.();
      } catch {
        view = null;
      }
      // Remove takes the part aimed at (#4833); with none, the nearest as before.
      if (!actions.removeAimed() && view) actions.removeNearest(view.pos);
    }
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (state.stopped || !doc) return;
    if (state.panelOpen && shouldCloseBuildingOnEscape(ev, doc)) {
      ev.preventDefault();
      ev.stopPropagation?.();
      // Esc with a part in hand puts it back; Esc again closes Build.
      if (!actions.cancelMove()) actions.setPanelOpen(false);
      return;
    }
    if (!shouldIgnoreBuildingHotkey(ev, doc)) {
      ev.preventDefault();
      actions.setPanelOpen(!state.panelOpen);
      return;
    }
    if (!state.panelOpen) return;
    const keyAction = resolveBuildingPanelKeyAction(ev, doc);
    if (!keyAction) return;
    // E and Delete only act on a part being aimed at; otherwise the key stays the game's.
    if ((keyAction === 'pick-up' || keyAction === 'remove') && aimRender.freshAimedIndex() < 0) {
      return;
    }
    ev.preventDefault();
    ev.stopPropagation?.();
    if (keyAction === 'pick-up') {
      audioBridge.unlock();
      actions.pickUpAimed();
    } else if (keyAction === 'remove') {
      audioBridge.unlock();
      actions.removeAimed();
    } else if (keyAction === 'rotate' && actions.rotateAimed()) {
      // Turned the placed part in place.
    } else if (keyAction === 'place') {
      audioBridge.unlock();
      actions.placeAtAim();
    } else if (keyAction === 'rotate') {
      state.yawDeg = normalizeBuildingYawDeg(state.yawDeg + 90);
      state.statusMessage = `Rotated ${state.yawDeg}°`;
      aimRender.refreshAim();
      aimRender.recomputeAndPublish(false);
    } else if (keyAction === 'prev-part') {
      actions.cyclePart(-1);
    } else if (keyAction === 'next-part') {
      actions.cyclePart(1);
    } else if (keyAction === 'undo') {
      audioBridge.unlock();
      actions.undoLastPart();
    }
  };

  const onSharedDelta = (ev: Event): void => {
    if (state.stopped || !state.sharedSync) return;
    state.sharedSync.handleDeltaEvent(ev);
    const detail = (ev as CustomEvent<SharedEditDeltaEventDetail>).detail;
    // These can change attribution without changing geometry (including host teardown).
    actions.refreshOwnership(
      detail?.reason === 'filter' ||
        detail?.reason === 'reset' ||
        (detail?.reason === 'confirmed' && detail.op?.kind === 'build'),
    );
  };

  const onSharedStatus = (): void => {
    actions.refreshOwnership(false);
  };

  doc?.addEventListener(BUILDING_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(BUILDING_ACTION_EVENT, onAction as EventListener);
  doc?.addEventListener(SHARED_EDITS_DELTA_EVENT, onSharedDelta as EventListener);
  doc?.addEventListener(SHARED_EDITS_STATUS_EVENT, onSharedStatus);
  win?.addEventListener('keydown', onKeyDown as EventListener, true);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (state.stopped || !next) return;
    actions.cancelMove();
    actions.loadForRing(next.spec);
  });

  return () => {
    offRing?.();
    doc?.removeEventListener(BUILDING_READY_EVENT, onReady as EventListener);
    doc?.removeEventListener(BUILDING_ACTION_EVENT, onAction as EventListener);
    doc?.removeEventListener(SHARED_EDITS_DELTA_EVENT, onSharedDelta as EventListener);
    doc?.removeEventListener(SHARED_EDITS_STATUS_EVENT, onSharedStatus);
    win?.removeEventListener('keydown', onKeyDown as EventListener, true);
  };
}
