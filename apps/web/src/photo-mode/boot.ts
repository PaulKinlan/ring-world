// Runtime controller for `?flags=photo-mode` (Cinematic Photo & Ring-Day Timelapse Mode).
import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { type composePostcardBlob, formatPostcardClock } from '../postcard/compose.ts';
import {
  createWorkerFrameCapture,
  type WorkerFrameCaptureHandle,
} from '../postcard/worker-capture.ts';
import { tAt, timeForT } from '../world.ts';
import { resolvePhotoModeSceneGuide } from './flavor.ts';
import {
  exportPhotoPostcard,
  PHOTO_BEFORE_COMPOSE_EVENT,
  PHOTO_SAVED_EVENT,
  type PhotoBeforeComposeDetail,
  type PhotoPostcardDecorator,
  type PhotoSavedDetail,
} from './postcard.ts';
import {
  clampTimelapseSpeed,
  createInitialPhotoModeState,
  type PhotoModeGuide,
  type PhotoModeState,
  shouldIgnorePhotoModeEscape,
  shouldIgnorePhotoModeHotkey,
  wrapDayFraction,
} from './state.ts';
import type { ComparisonSessionResult, FrameDataUrlEncoder } from './then-and-now.ts';
import { createPhotoModeUi, type PhotoModeUi } from './ui.ts';
import type { SavedViewpointRecord, ViewpointSaveResult } from './viewpoints-store.ts';
import { createViewpointWorkflow } from './viewpoints-workflow.ts';

export const PHOTO_MODE_EVENT = 'arcward:photo-mode';
export {
  PHOTO_BEFORE_COMPOSE_EVENT,
  PHOTO_SAVED_EVENT,
  type PhotoBeforeComposeDetail,
  type PhotoPostcardDecorator,
  type PhotoSavedDetail,
};

export interface PhotoModeController {
  readonly state: PhotoModeState;
  readonly viewpoints?: readonly SavedViewpointRecord[];
  readonly comparing?: boolean;
  setActive(active: boolean): void;
  toggle(): boolean;
  setDayFraction(t: number): void;
  setSpeed(speed: number): void;
  setGuide(guide: PhotoModeGuide): void;
  setHideHud(hideHud: boolean): void;
  applyBestLight(): void;
  exportPostcard(): Promise<boolean>;
  saveViewpoint?(label?: string): Promise<ViewpointSaveResult>;
  compareViewpoint?(id: string): Promise<ComparisonSessionResult | null>;
  closeComparison?(): void;
  deleteViewpoint?(id: string): boolean;
  stop(): void;
}

export interface AttachPhotoModeOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly copyText?: (text: string) => Promise<void>;
  readonly mountUi?: boolean;
  readonly capture?: WorkerFrameCaptureHandle;
  readonly composePostcard?: typeof composePostcardBlob;
  readonly storage?: Storage | null;
  readonly encodeFrame?: FrameDataUrlEncoder;
  readonly loadImageFromDataUrl?: (dataUrl: string, doc?: Document) => Promise<CanvasImageSource>;
  readonly settleComparison?: () => Promise<void>;
  readonly now?: () => number;
  readonly genVersion?: string;
}

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from photo mode state & cleanup.
  }
}

function readViewPose(
  app: App,
  spec: RingSpec,
): {
  pos: { ts0: number; s: number; u: number; h: number };
  look: readonly [number, number];
  timeS: number;
} {
  try {
    const view = app.readCurrentView?.();
    if (view?.pos) {
      return {
        pos: view.pos,
        look: view.look ?? [0, 0],
        timeS: Number.isFinite(view.timeS) ? view.timeS : 0,
      };
    }
    const live = app.readLiveView?.();
    if (live?.pos) {
      return {
        pos: live.pos,
        look: live.look ?? [0, 0],
        timeS: timeForT(spec, live.pos, app.address?.t ?? 0.38, app.flags),
      };
    }
  } catch {
    // Fall back to canonical initial pose if view helpers fail during teardown.
  }
  const pos = { ts0: 0, s: 0, u: 0, h: 2 };
  return { pos, look: [0, 0], timeS: timeForT(spec, pos, app.address?.t ?? 0.38, app.flags) };
}

/** Attaches Photo Mode hotkey, solar scrubber, timelapse controls, and postcard exporter cleanly to `app`. */
export function attachPhotoMode(app: App, opts: AttachPhotoModeOptions = {}): PhotoModeController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const mountUi = safeOpts.mountUi ?? true;

  let currentSpec = app?.spec;
  const initialPose = currentSpec ? readViewPose(app, currentSpec) : null;
  const initialT =
    currentSpec && initialPose
      ? wrapDayFraction(tAt(currentSpec, initialPose.pos, initialPose.timeS, app?.flags))
      : wrapDayFraction(app?.address?.t ?? 0.38);
  const initialGuide = resolvePhotoModeSceneGuide(currentSpec, initialPose?.pos);

  let state: PhotoModeState = {
    ...createInitialPhotoModeState(initialT),
    sceneLabel: initialGuide.label,
    sceneTip: initialGuide.tip,
    recommendedT: initialGuide.recommendedT,
    recommendedGuide: initialGuide.recommendedGuide,
  };
  let stopped = false;
  let addedCleanClass = false;
  const addedUiCleanEls = new Set<Element>();
  let timeScaleChanged = false;
  let exporting = false;

  const ownsCapture = !safeOpts.capture;
  const capture: WorkerFrameCaptureHandle | null =
    safeOpts.capture ??
    (app?.render && typeof app.render.on === 'function' && typeof app.render.send === 'function'
      ? createWorkerFrameCapture(app.render)
      : null);

  const collectUiRoots = (): Element[] => {
    if (!doc) return [];
    try {
      if (typeof doc.querySelectorAll === 'function') {
        return Array.from(doc.querySelectorAll('.aw-ui'));
      }
      if (typeof doc.querySelector === 'function') {
        const single = doc.querySelector('.aw-ui');
        return single ? [single] : [];
      }
    } catch {
      // Ignore selector errors in constrained test documents.
    }
    return [];
  };

  const restoreCleanHudClass = (): void => {
    const rootEl = doc?.documentElement;
    if (addedCleanClass && rootEl?.classList) {
      rootEl.classList.remove('aw-clean');
      addedCleanClass = false;
    }
    for (const uiEl of addedUiCleanEls) {
      uiEl.classList?.remove('aw-clean');
    }
    addedUiCleanEls.clear();
  };

  const syncCleanHudClass = (): void => {
    const shouldHide = state.active && state.hideHud;
    if (shouldHide) {
      const rootEl = doc?.documentElement;
      if (rootEl?.classList && !rootEl.classList.contains('aw-clean')) {
        rootEl.classList.add('aw-clean');
        addedCleanClass = true;
      }
      for (const uiEl of collectUiRoots()) {
        if (uiEl.classList && !uiEl.classList.contains('aw-clean')) {
          uiEl.classList.add('aw-clean');
          addedUiCleanEls.add(uiEl);
        }
      }
    } else {
      restoreCleanHudClass();
    }
  };

  const emitStateEvent = (): void => {
    if (!doc || typeof doc.dispatchEvent !== 'function') return;
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(PHOTO_MODE_EVENT, { detail: state }));
      } else {
        doc.dispatchEvent({ type: PHOTO_MODE_EVENT, detail: state } as unknown as Event);
      }
    } catch {
      // Isolate DOM listener throws.
    }
  };

  let ui: PhotoModeUi | null = null;
  const updateState = (patch: Partial<PhotoModeState>): void => {
    if (stopped) return;
    state = { ...state, ...patch };
    syncCleanHudClass();
    ui?.sync(state);
    emitStateEvent();
  };

  const sendTimeScale = (x: number): void => {
    if (!app?.sim || typeof app.sim.send !== 'function') return;
    try {
      app.sim.send({ v: PROTOCOL_VERSION, type: 'setTimeScale', x });
      timeScaleChanged = x !== 1;
    } catch {
      // Isolate channel errors if sim is already stopped.
    }
  };

  const applyDayFraction = (t: number): void => {
    if (stopped) return;
    const wrapped = wrapDayFraction(t);
    updateState({ dayFraction: wrapped });
    if (!currentSpec || !app?.sim || typeof app.sim.send !== 'function') return;
    const v = readViewPose(app, currentSpec);
    const timeS = timeForT(currentSpec, v.pos, wrapped, app?.flags);
    if (!Number.isFinite(timeS)) return;
    try {
      app.sim.send({ v: PROTOCOL_VERSION, type: 'setTime', timeS });
    } catch {
      // Isolate channel errors if sim is stopped.
    }
  };

  const applySpeed = (speed: number): void => {
    if (stopped) return;
    const clamped = clampTimelapseSpeed(speed);
    updateState({ timeSpeed: clamped });
    sendTimeScale(clamped);
    safeObsEvent('photo-mode.timelapse', { speed: clamped });
  };

  const scenePatchFor = (
    spec: RingSpec | undefined,
    pos?: { ts0: number; s: number } | null,
  ): Pick<PhotoModeState, 'sceneLabel' | 'sceneTip' | 'recommendedT' | 'recommendedGuide'> => {
    const g = resolvePhotoModeSceneGuide(spec, pos);
    return {
      sceneLabel: g.label,
      sceneTip: g.tip,
      recommendedT: g.recommendedT,
      recommendedGuide: g.recommendedGuide,
    };
  };

  const applyBestLight = (): void => {
    if (stopped) return;
    const pose = currentSpec ? readViewPose(app, currentSpec) : null;
    const g = resolvePhotoModeSceneGuide(currentSpec, pose?.pos);
    updateState({
      guide: g.recommendedGuide,
      sceneLabel: g.label,
      sceneTip: g.tip,
      recommendedT: g.recommendedT,
      recommendedGuide: g.recommendedGuide,
    });
    applyDayFraction(g.recommendedT);
    const clock = formatPostcardClock(g.recommendedT) || '00:00';
    ui?.setStatus(`Framed ${g.label} best light (${clock}).`);
  };

  const setActive = (nextActive: boolean): void => {
    if (stopped) return;
    const next = Boolean(nextActive);
    if (state.active === next) return;
    if (next && currentSpec) {
      const v = readViewPose(app, currentSpec);
      const tNow = wrapDayFraction(tAt(currentSpec, v.pos, v.timeS, app?.flags));
      updateState({ active: true, dayFraction: tNow, ...scenePatchFor(currentSpec, v.pos) });
    } else {
      updateState({ active: next });
    }
    if (!next && timeScaleChanged) {
      sendTimeScale(1);
      updateState({ timeSpeed: 1 });
    }
    safeObsEvent('photo-mode.toggle', { active: next });
  };

  const exportPostcardNow = async (): Promise<boolean> => {
    if (stopped || exporting) return false;
    if (!currentSpec || !capture) {
      ui?.setStatus('Capture unavailable without an active WebGPU renderer.');
      return false;
    }
    exporting = true;
    try {
      const v = readViewPose(app, currentSpec);
      const beforeDetail: PhotoBeforeComposeDetail = {
        spec: currentSpec,
        pos: v.pos,
        look: v.look,
        timeS: v.timeS,
        dayFraction: state.dayFraction,
        decorators: [],
      };
      if (doc && typeof doc.dispatchEvent === 'function') {
        let cancelled = false;
        try {
          if (typeof CustomEvent === 'function') {
            const ev = new CustomEvent(PHOTO_BEFORE_COMPOSE_EVENT, {
              cancelable: true,
              detail: beforeDetail,
            });
            doc.dispatchEvent(ev);
            cancelled = ev.defaultPrevented;
          } else {
            let prevented = false;
            const ev = {
              type: PHOTO_BEFORE_COMPOSE_EVENT,
              cancelable: true,
              detail: beforeDetail,
              get defaultPrevented() {
                return prevented;
              },
              preventDefault() {
                prevented = true;
              },
            };
            doc.dispatchEvent(ev as unknown as Event);
            cancelled = prevented;
          }
        } catch {
          // Isolate DOM listener throws so postcard export still proceeds.
        }
        if (cancelled) {
          if (!stopped) ui?.setStatus('Postcard export cancelled.');
          return false;
        }
      }

      ui?.setStatus('Capturing Ring-Address postcard…');
      const res = await exportPhotoPostcard({
        capture,
        doc,
        copyText:
          safeOpts.copyText ??
          (typeof navigator !== 'undefined' && navigator.clipboard?.writeText
            ? (text) => navigator.clipboard.writeText(text)
            : undefined),
        decorators: beforeDetail.decorators,
        filename: beforeDetail.filename,
        compose: safeOpts.composePostcard,
        meta: {
          spec: currentSpec,
          baseAddress: app.address,
          flags: app?.flags,
          pos: v.pos,
          look: v.look,
          timeS: v.timeS,
          dayFractionOverride: state.dayFraction,
          origin: typeof win?.location?.origin === 'string' ? win.location.origin : '',
        },
      });
      if (!stopped) {
        ui?.setStatus(
          res.copiedUrl ? `Saved ${res.filename} and copied share link.` : `Saved ${res.filename}.`,
        );
        safeObsEvent('photo-mode.export', { bytes: res.bytes, copiedUrl: res.copiedUrl });
        if (doc && typeof doc.dispatchEvent === 'function') {
          const savedDetail: PhotoSavedDetail = {
            filename: res.filename,
            spec: currentSpec,
            pos: v.pos,
            look: v.look,
            timeS: v.timeS,
            dayFraction: state.dayFraction,
            caption: res.caption,
            bytes: res.bytes,
            copiedUrl: res.copiedUrl,
          };
          try {
            if (typeof CustomEvent === 'function') {
              doc.dispatchEvent(new CustomEvent(PHOTO_SAVED_EVENT, { detail: savedDetail }));
            } else {
              doc.dispatchEvent({
                type: PHOTO_SAVED_EVENT,
                detail: savedDetail,
              } as unknown as Event);
            }
          } catch {
            // Isolate DOM listener throws after saving.
          }
        }
      }
      return true;
    } catch (err) {
      if (!stopped) {
        ui?.setStatus(err instanceof Error ? `Export failed: ${err.message}` : 'Export failed.');
      }
      return false;
    } finally {
      exporting = false;
    }
  };

  const storage: Storage | null =
    safeOpts.storage !== undefined
      ? safeOpts.storage
      : (() => {
          try {
            if (win && 'localStorage' in win) {
              return (win as { localStorage?: Storage }).localStorage ?? null;
            }
            return typeof window !== 'undefined' && typeof localStorage !== 'undefined'
              ? localStorage
              : null;
          } catch {
            return null;
          }
        })();
  const workflow = createViewpointWorkflow({
    app,
    doc,
    win,
    capture,
    storage,
    encodeFrame: safeOpts.encodeFrame,
    loadImageFromDataUrl: safeOpts.loadImageFromDataUrl,
    settleComparison: safeOpts.settleComparison,
    now: safeOpts.now ?? (() => Date.now()),
    genVersion: safeOpts.genVersion ?? app?.address?.gen ?? '1-dev',
    getSpec: () => currentSpec,
    getState: () => state,
    readPose: (spec) => readViewPose(app, spec),
    onViewpointsChanged: (items, msg) => {
      ui?.syncViewpoints?.(items);
      if (msg) ui?.setStatus(msg);
    },
    onStatus: (msg) => ui?.setStatus(msg),
  });

  if (mountUi && doc && typeof doc.createElement === 'function') {
    ui = createPhotoModeUi(doc, {
      onSetDayFraction: applyDayFraction,
      onSetSpeed: applySpeed,
      onSetGuide: (guide) => updateState({ guide }),
      onSetHideHud: (hideHud) => updateState({ hideHud }),
      onApplyBestLight: applyBestLight,
      onSaveViewpoint: () => void workflow.saveViewpoint(),
      onCompareViewpoint: (id) => void workflow.compareViewpoint(id),
      onDeleteViewpoint: (id) => workflow.deleteViewpoint(id),
      onExport: () => void exportPostcardNow(),
      onClose: () => setActive(false),
    });
    ui.sync(state);
    ui.syncViewpoints?.(workflow.getViewpoints());
  }

  const onKeyDown = (ev: Event): void => {
    if (stopped || !doc) return;
    const ke = ev as KeyboardEvent;
    if (ke.code === 'Escape' && workflow.handleEscapeKey()) {
      ke.preventDefault?.();
      return;
    }
    if (!shouldIgnorePhotoModeHotkey(ke, doc, state.active)) {
      ke.preventDefault?.();
      setActive(!state.active);
      return;
    }
    if (state.active && !shouldIgnorePhotoModeEscape(ke, doc)) {
      ke.preventDefault?.();
      setActive(false);
    }
  };
  // Register in capture phase so Escape closes Photo Mode before boot-time `capture.ts` calls preventDefault().
  win?.addEventListener?.('keydown', onKeyDown, true);

  let offView: (() => void) | undefined;
  try {
    offView = app?.sim?.on?.('view', (m) => {
      if (stopped || !m || typeof m !== 'object' || !currentSpec || !Number.isFinite(m.timeS)) {
        return;
      }
      const nextT = wrapDayFraction(tAt(currentSpec, m.pos, m.timeS, app?.flags));
      const scene = scenePatchFor(currentSpec, m.pos);
      const sceneChanged =
        scene.sceneLabel !== state.sceneLabel || scene.sceneTip !== state.sceneTip;
      if (Math.abs(nextT - state.dayFraction) >= 0.0005 || sceneChanged) {
        updateState({ dayFraction: nextT, ...scene });
      }
    });
  } catch {
    offView = undefined;
  }

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.((next) => {
      if (stopped || !next || !next.spec) return;
      currentSpec = next.spec;
      workflow.syncForRing();
      const tNow = wrapDayFraction(tAt(next.spec, next.spawn, next.timeS, app?.flags));
      updateState({ dayFraction: tNow, ...scenePatchFor(next.spec, next.spawn) });
    });
  } catch {
    offRing = undefined;
  }

  return {
    get state() {
      return state;
    },
    get viewpoints() {
      return workflow.getViewpoints();
    },
    get comparing() {
      return workflow.isComparing();
    },
    setActive,
    toggle() {
      setActive(!state.active);
      return state.active;
    },
    setDayFraction: applyDayFraction,
    setSpeed: applySpeed,
    setGuide(guide: PhotoModeGuide) {
      updateState({ guide });
    },
    setHideHud(hideHud: boolean) {
      updateState({ hideHud });
    },
    applyBestLight,
    exportPostcard: exportPostcardNow,
    saveViewpoint: (label?: string) => workflow.saveViewpoint(label),
    compareViewpoint: (id: string) => workflow.compareViewpoint(id),
    closeComparison: () => workflow.closeComparison(),
    deleteViewpoint: (id: string) => workflow.deleteViewpoint(id),
    stop() {
      if (stopped) return;
      stopped = true;
      if (timeScaleChanged) {
        sendTimeScale(1);
        timeScaleChanged = false;
      }
      restoreCleanHudClass();
      workflow.dispose();
      try {
        win?.removeEventListener?.('keydown', onKeyDown, true);
      } catch {
        // Ignore teardown listener removal errors.
      }
      try {
        offView?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        offRing?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        if (ownsCapture) capture?.dispose();
      } catch {
        // Ignore capture disposal errors.
      }
      ui?.dispose();
      ui = null;
    },
  };
}
