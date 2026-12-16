import { obs } from '@arcward/obs';
import type { App } from '../../app.ts';
import {
  applyPhotoStudioContextUpdate,
  PHOTO_STUDIO_CONTEXT_EVENTS,
  parsePhotoStudioContextEvent,
} from '../context-stamps.ts';
import { shouldIgnorePhotoStudioHotkey } from '../model.ts';
import type { PhotoStudioActions } from './actions.ts';
import {
  isPhotoStudioCleanViewActive,
  type PhotoStudioBootState,
  safeCall,
  shouldHandlePhotoStudioEscape,
} from './types.ts';

interface PhotoStudioEventsContext {
  readonly app: App;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly sharedWorld: boolean;
  readonly getNowMs: () => number;
  readonly state: PhotoStudioBootState;
  readonly actions: PhotoStudioActions;
}

export function attachPhotoStudioListeners(ectx: PhotoStudioEventsContext): () => void {
  const { app, doc, win, sharedWorld, getNowMs, state, actions } = ectx;

  const focusTriggerOutsideCleanView = (): void => {
    if (isPhotoStudioCleanViewActive(doc)) return;
    safeCall(() => state.dom?.trigger.focus?.());
  };

  const onContextSignal = (ev: Event): void => {
    if (state.stopped || !ev) return;
    if (state.seenContextEvents.has(ev)) return;
    state.seenContextEvents.add(ev);
    const now = getNowMs();
    const detail = (ev as CustomEvent<unknown>).detail;
    const parsed = parsePhotoStudioContextEvent(ev.type, detail, now);
    if (!parsed) return;
    state.contextTags = applyPhotoStudioContextUpdate(state.contextTags, parsed, now);
    if (state.dom) {
      actions.syncContextBarDom();
      const liveStamp = actions.getPostcardStamp();
      state.dom.stampPreviewEl.textContent = `${liveStamp.captionLine} · Hdg ${liveStamp.bearingLabel}`;
    }
  };
  for (const eventName of PHOTO_STUDIO_CONTEXT_EVENTS) {
    doc?.addEventListener?.(eventName, onContextSignal as EventListener);
    win?.addEventListener?.(eventName, onContextSignal as EventListener);
  }

  const offRingChange =
    typeof app?.onRingChange === 'function'
      ? app.onRingChange(() => {
          if (state.stopped) return;
          state.contextTags = [];
          actions.syncDom();
        })
      : undefined;

  const onResize = (): void => {
    if (!state.stopped) actions.syncStageLayout();
  };
  win?.addEventListener('resize', onResize);

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (state.stopped || !doc) return;
    if (state.studioState.open && shouldHandlePhotoStudioEscape(ev, doc)) {
      ev.preventDefault();
      actions.setOpen(false);
      focusTriggerOutsideCleanView();
      return;
    }
    if (shouldIgnorePhotoStudioHotkey(ev, doc)) return;
    ev.preventDefault();
    actions.setOpen(!state.studioState.open);
  };
  // Register in capture phase so Escape closes Photo Studio before capture.ts consumes it,
  // while respecting open modals (native & ARIA), IME, editable targets, modifiers, and Clean View.
  win?.addEventListener('keydown', onKeyDown as EventListener, true);

  safeCall(() => obs.event('photo-studio.attach', { sharedWorld }));
  actions.syncDom();

  return (): void => {
    if (state.stopped) return;
    state.stopped = true;
    state.contextTags = [];
    state.studioState = { ...state.studioState, open: false, guide: 'off', aspect: 'full' };
    if (state.copyResetTimer !== null) {
      const pendingTimer = state.copyResetTimer;
      state.copyResetTimer = null;
      safeCall(() => clearTimeout(pendingTimer));
    }
    for (const eventName of PHOTO_STUDIO_CONTEXT_EVENTS) {
      safeCall(() => doc?.removeEventListener?.(eventName, onContextSignal as EventListener));
      safeCall(() => win?.removeEventListener?.(eventName, onContextSignal as EventListener));
    }
    safeCall(offRingChange);
    safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));
    safeCall(() => win?.removeEventListener('resize', onResize));
    safeCall(() => state.clipCaptureHandle?.dispose());
    state.clipCaptureHandle = null;
    safeCall(() => state.workerCapture?.dispose());
    safeCall(() => state.dom?.remove());
    state.dom = null;
    actions.emitState();
  };
}
