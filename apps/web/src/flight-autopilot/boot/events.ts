import type { App, AppRingUpdate } from '../../app.ts';
import { isEditableKeyTarget } from '../../keyboard-guards.ts';
import {
  FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT,
  isAutopilotManualOverrideKey,
  isPointerDragOverThreshold,
  sanitizeCraftEnvelopeSnapshot,
  shouldToggleFlightAutopilotKey,
} from '../model.ts';
import type { FlightAutopilotActions } from './actions.ts';
import {
  type AttachFlightAutopilotOptions,
  type FlightAutopilotDomRefs,
  type FlightAutopilotState,
  hasOtherOpenDialog,
  isFlightAutopilotCleanViewActive,
  isTargetInsideElement,
  NO_ACTIVE_DOC,
} from './types.ts';

export interface FlightAutopilotListenersContext {
  readonly app: App;
  readonly opts: AttachFlightAutopilotOptions;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly state: FlightAutopilotState;
  readonly dom: FlightAutopilotDomRefs;
  readonly actions: FlightAutopilotActions;
}

/** Binds dialog, keyboard, pointer/touch yield, craft envelope, and ring-change listeners. */
export function attachFlightAutopilotListeners(ctx: FlightAutopilotListenersContext): () => void {
  const { app, opts, doc, win, state, dom, actions } = ctx;
  const { session } = state;

  let pointerDown = false;
  let pointerStartX = 0;
  let pointerStartY = 0;
  let touchActive = false;
  let touchStartX = 0;
  let touchStartY = 0;
  const seenEnvelopeEvents = new WeakSet<Event>();

  const onDialogClick = (e: MouseEvent): void => {
    if (e.target !== dom.dialogEl || !dom.dialogEl) return;
    if (
      typeof dom.dialogEl.getBoundingClientRect === 'function' &&
      typeof e.clientX === 'number' &&
      typeof e.clientY === 'number' &&
      (e.clientX !== 0 || e.clientY !== 0)
    ) {
      const rect = dom.dialogEl.getBoundingClientRect();
      if (
        rect.width > 0 &&
        rect.height > 0 &&
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom
      ) {
        return;
      }
    }
    actions.setOpen(false);
  };

  const onDialogCancel = (e: Event): void => {
    e.preventDefault();
    actions.setOpen(false);
  };

  const onDialogClose = (): void => {
    if (state.stopped || !state.open) return;
    state.open = false;
    dom.pillBtn?.setAttribute('aria-expanded', 'false');
    if (!isFlightAutopilotCleanViewActive(doc)) dom.pillBtn?.focus?.();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (state.stopped) return;
    if (e.key === 'Escape' || e.code === 'Escape') {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (isEditableKeyTarget(e, NO_ACTIVE_DOC)) return;
      if (doc?.activeElement && isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC)) return;
      if (isFlightAutopilotCleanViewActive(doc) || hasOtherOpenDialog(doc, dom.dialogEl)) return;
      if (state.open) {
        e.preventDefault();
        e.stopPropagation();
        actions.setOpen(false);
        return;
      }
      if (session.preset !== 'off') {
        e.preventDefault();
        e.stopPropagation();
        actions.disengage('escape');
        return;
      }
      return;
    }

    if (isEditableKeyTarget(e, NO_ACTIVE_DOC)) return;
    if (doc?.activeElement && isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC)) return;
    if (shouldToggleFlightAutopilotKey(e)) {
      if (isFlightAutopilotCleanViewActive(doc)) return;
      if (!state.open && hasOtherOpenDialog(doc, dom.dialogEl)) return;
      e.preventDefault();
      e.stopPropagation();
      actions.setOpen(!state.open);
      return;
    }

    if (session.preset !== 'off' && isAutopilotManualOverrideKey(e)) {
      actions.disengage('manual-key');
    }
  };

  const onTouchStart = (e: TouchEvent): void => {
    if (state.stopped || session.preset === 'off') return;
    if (
      isTargetInsideElement(e.target, dom.hostEl) ||
      isTargetInsideElement(e.target, dom.dialogEl)
    ) {
      return;
    }
    const t = e.touches?.[0];
    if (!t) return;
    touchActive = true;
    touchStartX = t.clientX;
    touchStartY = t.clientY;
  };

  const onTouchMove = (e: TouchEvent): void => {
    if (state.stopped || !touchActive || session.preset === 'off') return;
    const t = e.touches?.[0];
    if (!t) return;
    if (isPointerDragOverThreshold(t.clientX - touchStartX, t.clientY - touchStartY)) {
      touchActive = false;
      actions.disengage('pointer-drag');
    }
  };

  const clearTouchDrag = (): void => {
    touchActive = false;
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (state.stopped || session.preset === 'off') return;
    if (
      isTargetInsideElement(e.target, dom.hostEl) ||
      isTargetInsideElement(e.target, dom.dialogEl)
    ) {
      return;
    }
    pointerDown = true;
    pointerStartX = e.clientX;
    pointerStartY = e.clientY;
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (state.stopped || !pointerDown || session.preset === 'off') return;
    if (isPointerDragOverThreshold(e.clientX - pointerStartX, e.clientY - pointerStartY)) {
      pointerDown = false;
      actions.disengage('pointer-drag');
    }
  };

  const clearPointerDrag = (): void => {
    pointerDown = false;
  };

  const onCraftEnvelopeEvent = (ev: Event): void => {
    if (state.stopped || seenEnvelopeEvents.has(ev)) return;
    seenEnvelopeEvents.add(ev);
    const detail = (ev as CustomEvent<unknown>).detail;
    const snap = sanitizeCraftEnvelopeSnapshot(detail);
    if (!snap) return;
    session.craftEnvelope = snap;
    actions.syncUi();
  };

  const onOpenAutopilot = (ev: Event): void => {
    if (state.stopped) return;
    ev.preventDefault?.();
    const detail = (ev as CustomEvent<{ mode?: unknown } | undefined>).detail;
    const mode = detail && typeof detail === 'object' ? detail.mode : undefined;
    if (mode === 'cruise') {
      actions.setPreset('scenic');
    } else if (mode === 'tour') {
      actions.startScenicCircuit();
    } else if (mode === 'terrain-follow') {
      actions.setContourFollow(true);
      actions.setPreset('low-skim');
    } else if (mode === 'orbital-climb') {
      actions.startOrbitalClimb();
    } else {
      actions.setOpen(!state.open);
    }
  };

  dom.dialogEl?.addEventListener('click', onDialogClick);
  dom.dialogEl?.addEventListener('cancel', onDialogCancel);
  dom.dialogEl?.addEventListener('close', onDialogClose);

  doc?.addEventListener?.('arcward:open-flight-autopilot', onOpenAutopilot);
  win?.addEventListener?.('keydown', onKeyDown, true);
  win?.addEventListener?.('pointerdown', onPointerDown, true);
  win?.addEventListener?.('pointermove', onPointerMove, true);
  win?.addEventListener?.('pointerup', clearPointerDrag, true);
  win?.addEventListener?.('pointercancel', clearPointerDrag, true);
  win?.addEventListener?.('touchstart', onTouchStart, { capture: true, passive: true });
  win?.addEventListener?.('touchmove', onTouchMove, { capture: true, passive: true });
  win?.addEventListener?.('touchend', clearTouchDrag, { capture: true, passive: true });
  win?.addEventListener?.('touchcancel', clearTouchDrag, { capture: true, passive: true });
  doc?.addEventListener?.(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent, {
    passive: true,
  });
  win?.addEventListener?.(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent, {
    passive: true,
  });

  const unsubRing = app.onRingChange?.((update: AppRingUpdate) => {
    if (state.stopped) return;
    state.activeSpec = update.spec;
    session.craftEnvelope = null;
    if (!opts.sampleHeightM) {
      state.cachedSampler = null;
      state.cachedSamplerKey = '';
      state.samplerLoadingKey = '';
    }
    if (session.preset !== 'off') {
      actions.disengage('ring-change');
    } else {
      actions.syncUi();
    }
  });

  return () => {
    clearPointerDrag();
    clearTouchDrag();
    win?.removeEventListener?.('keydown', onKeyDown, true);
    win?.removeEventListener?.('pointerdown', onPointerDown, true);
    win?.removeEventListener?.('pointermove', onPointerMove, true);
    win?.removeEventListener?.('pointerup', clearPointerDrag, true);
    win?.removeEventListener?.('pointercancel', clearPointerDrag, true);
    win?.removeEventListener?.('touchstart', onTouchStart, true);
    win?.removeEventListener?.('touchmove', onTouchMove, true);
    win?.removeEventListener?.('touchend', clearTouchDrag, true);
    win?.removeEventListener?.('touchcancel', clearTouchDrag, true);
    doc?.removeEventListener?.('arcward:open-flight-autopilot', onOpenAutopilot);
    doc?.removeEventListener?.(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent);
    win?.removeEventListener?.(FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent);
    unsubRing?.();
    if (dom.dialogEl) {
      dom.dialogEl.removeEventListener('click', onDialogClick);
      dom.dialogEl.removeEventListener('cancel', onDialogCancel);
      dom.dialogEl.removeEventListener('close', onDialogClose);
    }
  };
}
