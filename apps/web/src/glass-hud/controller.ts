// Main-thread HTML-in-Canvas Frosted-Glass HUD controller (`#5378`, Design 66).
// Reuses `@arcward/ui`'s Chrome HTML-in-Canvas probe, drives dirty-only `requestPaint` uploads,
// suppresses duplicate CSS backdrop paint ONLY while WebGPU glass compositing is active, and
// falls back seamlessly to plain accessible DOM on unsupported browsers, `.aw-clean`,
// `forced-colors: active`, or any runtime capture/upload error.
import type { RingKey, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import type { WorldScreenSupportInfo } from '@arcward/ui';
import { createGlassHud2dBitmapBridge, type GlassHud2dBitmapBridge } from './bitmap-bridge.ts';
import {
  createGlassHudPanelTracker,
  type GlassHudAccessibilityPrefs,
  type GlassHudPanelTracker,
  type PanelTrackerSnapshot,
  type TrackedHudPanel,
} from './panel-tracker.ts';
import type {
  GlassHudBridgeFeedback,
  GlassHudPassLike,
  GlassHudPortPayload,
} from './render-bridge.ts';
import {
  acquireGlassHudStyle,
  capturePanelToPort,
  createDomSuppressionSync,
  createIdleNoDocState,
  type DirectTextureEntry,
  destroyDirectTextures,
  type ExperimentalHudCanvas,
  observePanelContent,
  pushGlassHudDescriptors,
  resolveSurfaceSupport,
  uploadPanelDirectGpu,
} from './surface-host.ts';

export {
  GLASS_HUD_CSS,
  GLASS_HUD_HTML_ACTIVE_ATTR,
  GLASS_HUD_PANEL_COMPOSITED_ATTR,
  GLASS_HUD_STYLE_ATTR,
} from './surface-host.ts';

export const GLASS_HUD_DEFAULT_PAINT_INTERVAL_MS = 16;

const FALLBACK_SPEC: RingSpec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;

export type GlassHudControllerMode =
  | 'active'
  | 'dom-fallback'
  | 'clean-suppressed'
  | 'forced-colors-fallback'
  | 'disposed';

export type GlassHudFallbackReason =
  | 'none'
  | 'forced-unsupported'
  | 'no-canvas'
  | 'missing-requestPaint'
  | 'missing-drawable-subtree'
  | 'missing-texture-upload-api'
  | 'probe-threw'
  | 'forced-colors'
  | 'runtime-error';

export interface GlassHudControllerState {
  readonly mode: GlassHudControllerMode;
  readonly fallbackReason: GlassHudFallbackReason;
  readonly compositingActive: boolean;
  readonly support: WorldScreenSupportInfo;
  readonly trackedPanelCount: number;
  readonly uploadedPanelCount: number;
  readonly cleanView: boolean;
  readonly prefs: GlassHudAccessibilityPrefs;
  readonly paintRequests: number;
  readonly paintEvents: number;
  readonly uploadsCompleted: number;
}

export interface GlassHudControllerOptions {
  readonly doc?: Document;
  readonly root?: ParentNode | null;
  readonly canvas?: HTMLCanvasElement | null;
  readonly surfaceCanvas?: HTMLCanvasElement | null;
  readonly renderPort?: MessagePort | null;
  readonly directPass?: GlassHudPassLike | null;
  readonly directDevice?: GPUDevice | null;
  readonly spec?: RingSpec;
  readonly ringKey?: RingKey;
  readonly selector?: string;
  readonly maxPanels?: number;
  readonly minPaintIntervalMs?: number;
  readonly forcedUnsupported?: boolean;
  readonly prefersReducedMotion?: boolean;
  readonly prefersHighContrast?: boolean;
  readonly forcedColors?: boolean;
  readonly tracker?: GlassHudPanelTracker;
  readonly onModeChange?: (state: GlassHudControllerState) => void;
}

export interface GlassHudController {
  getState(): GlassHudControllerState;
  getSnapshot(): PanelTrackerSnapshot;
  tick(nowMs?: number): GlassHudControllerState;
  markPanelDirty(panelIdOrEl?: string | HTMLElement): void;
  notifyRuntimeFailure(reason?: string): void;
  setRingKey(rk: RingKey): void;
  dispose(): void;
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function mapProbeFallbackReason(support: WorldScreenSupportInfo): GlassHudFallbackReason {
  if (support.supported) return 'none';
  switch (support.reason) {
    case 'no-canvas':
    case 'missing-requestPaint':
    case 'missing-drawable-subtree':
    case 'missing-texture-upload-api':
    case 'probe-threw':
      return support.reason;
    default:
      return 'forced-unsupported';
  }
}

export function createGlassHudController(
  options: GlassHudControllerOptions = {},
): GlassHudController {
  const doc = options.doc ?? globalThis.document;
  const minPaintIntervalMs = Math.max(
    0,
    options.minPaintIntervalMs ?? GLASS_HUD_DEFAULT_PAINT_INTERVAL_MS,
  );
  let activeRingKey: RingKey = options.ringKey ?? ringKey(options.spec ?? FALLBACK_SPEC);

  if (!doc) {
    const { state: idleState, snapshot: idleSnapshot } = createIdleNoDocState();
    const noop = () => {};
    return {
      getState: () => idleState,
      getSnapshot: () => idleSnapshot,
      tick: () => idleState,
      markPanelDirty: noop,
      notifyRuntimeFailure: noop,
      setRingKey: (rk) => {
        activeRingKey = rk;
      },
      dispose: noop,
    };
  }

  const releaseStyle = acquireGlassHudStyle(doc);
  const tracker =
    options.tracker ??
    createGlassHudPanelTracker({
      doc,
      root: options.root,
      selector: options.selector,
      maxPanels: options.maxPanels,
      prefersReducedMotion: options.prefersReducedMotion,
      prefersHighContrast: options.prefersHighContrast,
      forcedColors: options.forcedColors,
    });

  const { surfaceCanvas, support, workerHost } = resolveSurfaceSupport({
    doc,
    canvas: options.canvas,
    surfaceCanvas: options.surfaceCanvas,
    renderPort: options.renderPort,
    forcedUnsupported: options.forcedUnsupported,
  });

  const expCanvas = surfaceCanvas as ExperimentalHudCanvas | null;
  const directTextures = new Map<string, DirectTextureEntry>();
  const uploadedIds = new Set<string>();
  const activeIdsScratch = new Set<string>();
  const dirtyPanelIds = new Set<string>();
  const panelSignatures = new Map<string, string>();
  const panelVersions = new Map<string, number>();
  const syncDomSuppression = createDomSuppressionSync(doc);

  let disposed = false;
  let runtimeFailed = false;
  let runtimeFailureReason: GlassHudFallbackReason = support.supported
    ? 'none'
    : mapProbeFallbackReason(support);
  let paintQueued = false;
  let deferredPaintTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPaintRequestMs = Number.NEGATIVE_INFINITY;
  let paintRequests = 0;
  let paintEvents = 0;
  let uploadsCompleted = 0;
  let lastDescsSentKey = '';
  let stateSynced = false;

  const clearDeferredPaintTimer = (): void => {
    if (deferredPaintTimer !== null) {
      clearTimeout(deferredPaintTimer);
      deferredPaintTimer = null;
    }
  };

  const pushPassDescriptors = (
    panels: readonly TrackedHudPanel[],
    prefs: GlassHudAccessibilityPrefs,
    active: boolean,
  ): void => {
    lastDescsSentKey = pushGlassHudDescriptors({
      panels,
      prefs,
      active,
      ringKey: activeRingKey,
      panelVersions,
      lastKey: lastDescsSentKey,
      renderPort: options.renderPort,
      directPass: options.directPass,
      directTextures,
    });
  };

  let lastState: GlassHudControllerState = {
    mode: 'dom-fallback',
    fallbackReason: runtimeFailureReason,
    compositingActive: false,
    support,
    trackedPanelCount: 0,
    uploadedPanelCount: 0,
    cleanView: false,
    prefs: { reducedMotion: false, highContrast: false, forcedColors: false },
    paintRequests: 0,
    paintEvents: 0,
    uploadsCompleted: 0,
  };

  const publishState = (snap: PanelTrackerSnapshot): GlassHudControllerState => {
    let mode: GlassHudControllerMode;
    let fallbackReason: GlassHudFallbackReason = 'none';
    if (disposed) {
      mode = 'disposed';
      fallbackReason = runtimeFailureReason;
    } else if (runtimeFailed || !support.supported) {
      mode = 'dom-fallback';
      fallbackReason = runtimeFailed ? 'runtime-error' : runtimeFailureReason;
    } else if (snap.prefs.forcedColors) {
      mode = 'forced-colors-fallback';
      fallbackReason = 'forced-colors';
    } else if (snap.cleanView) {
      mode = 'clean-suppressed';
    } else {
      mode = 'active';
    }

    const compositingActive = mode === 'active' && snap.panels.length > 0 && uploadedIds.size > 0;
    const prevMode = lastState.mode;
    const prevCompositing = lastState.compositingActive;
    lastState = {
      mode,
      fallbackReason,
      compositingActive,
      support,
      trackedPanelCount: snap.panels.length,
      uploadedPanelCount: compositingActive ? uploadedIds.size : 0,
      cleanView: snap.cleanView,
      prefs: snap.prefs,
      paintRequests,
      paintEvents,
      uploadsCompleted,
    };
    stateSynced = true;
    syncDomSuppression(compositingActive, snap.panels, uploadedIds);
    if (prevMode !== mode || prevCompositing !== compositingActive) {
      options.onModeChange?.(lastState);
    }
    return lastState;
  };

  const clearRenderOutputs = (): void => {
    if (options.renderPort) {
      try {
        options.renderPort.postMessage({ type: 'clear' } satisfies GlassHudPortPayload);
      } catch {
        // Ignore closed MessagePort errors.
      }
    }
    if (options.directPass) {
      options.directPass.setActive?.(false);
      options.directPass.setPanels([]);
    }
    destroyDirectTextures(directTextures);
  };

  let bitmapBridge: GlassHud2dBitmapBridge | null = null;

  const enterRuntimeFallback = (reason: string): void => {
    if (disposed || runtimeFailed) return;
    runtimeFailed = true;
    runtimeFailureReason = 'runtime-error';
    paintQueued = false;
    clearDeferredPaintTimer();
    bitmapBridge?.cancelPending();
    dirtyPanelIds.clear();
    uploadedIds.clear();
    lastDescsSentKey = '';
    obs.event('glass-hud.fallback', { reason });
    clearRenderOutputs();
    publishState(tracker.getSnapshot());
  };

  if (
    support.supported &&
    support.route === '2d-bitmap-bridge' &&
    expCanvas &&
    options.renderPort
  ) {
    bitmapBridge = createGlassHud2dBitmapBridge({
      doc,
      hostCanvas: expCanvas,
      renderPort: options.renderPort,
      onUploaded(panelId, version) {
        if (disposed || runtimeFailed) return;
        const snap = tracker.getSnapshot();
        if (snap.cleanView || snap.prefs.forcedColors) return;
        panelVersions.set(panelId, version);
        uploadedIds.add(panelId);
        uploadsCompleted++;
        lastDescsSentKey = '';
        pushPassDescriptors(snap.panels, snap.prefs, true);
        publishState(snap);
      },
      onError: enterRuntimeFallback,
    });
  }

  const requestPaintIfNeeded = (nowMs: number): void => {
    if (disposed || runtimeFailed || !support.supported) return;
    if (dirtyPanelIds.size === 0 || paintQueued) return;
    const snap = tracker.getSnapshot();
    if (snap.cleanView || snap.prefs.forcedColors || snap.panels.length === 0) return;

    const elapsed = nowMs - lastPaintRequestMs;
    if (elapsed < minPaintIntervalMs) {
      if (deferredPaintTimer === null) {
        const waitMs = Math.max(1, Math.ceil(minPaintIntervalMs - elapsed));
        deferredPaintTimer = setTimeout(() => {
          deferredPaintTimer = null;
          if (!disposed) requestPaintIfNeeded(defaultNowMs());
        }, waitMs);
      }
      return;
    }

    if (typeof expCanvas?.requestPaint !== 'function') {
      enterRuntimeFallback('missing-requestPaint');
      return;
    }
    try {
      bitmapBridge?.syncMirrors(snap.panels, dirtyPanelIds);
      paintQueued = true;
      lastPaintRequestMs = nowMs;
      paintRequests++;
      expCanvas.requestPaint();
    } catch {
      enterRuntimeFallback('requestPaint-threw');
    }
  };

  const captureDirtyPanels = (): void => {
    if (disposed || runtimeFailed || !support.supported) return;
    const snap = tracker.sync(false);
    if (snap.cleanView || snap.prefs.forcedColors || snap.panels.length === 0) {
      dirtyPanelIds.clear();
      return;
    }

    if (options.renderPort && bitmapBridge) {
      bitmapBridge.enqueuePanels({
        panels: snap.panels,
        dirtyIds: dirtyPanelIds,
        uploadedIds,
        ringKey: activeRingKey,
        nextVersionFor: (id) => (panelVersions.get(id) ?? 0) + 1,
      });
      return;
    }

    let anyCaptured = false;
    for (let i = 0; i < snap.panels.length; i++) {
      const p = snap.panels[i];
      if (!p || (!dirtyPanelIds.has(p.id) && uploadedIds.has(p.id))) continue;

      const nextVersion = (panelVersions.get(p.id) ?? 0) + 1;
      let error: string | null = null;
      if (options.renderPort) {
        error = capturePanelToPort(
          expCanvas,
          options.renderPort,
          support,
          activeRingKey,
          p,
          nextVersion,
        );
      } else if (options.directPass && options.directDevice) {
        error = uploadPanelDirectGpu(options.directDevice, directTextures, p, nextVersion);
      } else {
        continue;
      }

      if (error !== null) {
        enterRuntimeFallback(error);
        return;
      }
      panelVersions.set(p.id, nextVersion);
      uploadedIds.add(p.id);
      dirtyPanelIds.delete(p.id);
      uploadsCompleted++;
      anyCaptured = true;
    }

    if (anyCaptured) {
      lastDescsSentKey = '';
      pushPassDescriptors(snap.panels, snap.prefs, true);
    }
  };

  const onCanvasPaint = (): void => {
    paintQueued = false;
    if (disposed || runtimeFailed) return;
    paintEvents++;
    captureDirtyPanels();
    publishState(tracker.getSnapshot());
  };

  const onPortMessage = (ev: MessageEvent<GlassHudBridgeFeedback>): void => {
    if (disposed || !ev?.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'uploadFailed') {
      enterRuntimeFallback(`worker-${ev.data.reason}`);
    }
  };

  if (support.supported && expCanvas && typeof expCanvas.addEventListener === 'function') {
    expCanvas.addEventListener('paint', onCanvasPaint);
  }
  if (options.renderPort && typeof options.renderPort.addEventListener === 'function') {
    options.renderPort.addEventListener('message', onPortMessage as EventListener);
    options.renderPort.start?.();
  }

  let contentMutationObs = observePanelContent(
    doc,
    options.root,
    () => tracker.getSnapshot().panels,
    (panelId) => {
      if (!disposed && !runtimeFailed) dirtyPanelIds.add(panelId);
    },
  );

  const tick = (nowMs = defaultNowMs()): GlassHudControllerState => {
    if (disposed) return lastState;
    const snap = tracker.sync(false);

    if (!snap.changed && stateSynced) {
      if (
        dirtyPanelIds.size > 0 &&
        !runtimeFailed &&
        support.supported &&
        !snap.cleanView &&
        !snap.prefs.forcedColors
      ) {
        requestPaintIfNeeded(nowMs);
        if (lastState.paintRequests !== paintRequests || runtimeFailed) {
          return publishState(snap);
        }
      }
      return lastState;
    }

    if (runtimeFailed || !support.supported) {
      return publishState(snap);
    }

    if (snap.cleanView || snap.prefs.forcedColors) {
      bitmapBridge?.cancelPending();
      dirtyPanelIds.clear();
      uploadedIds.clear();
      panelSignatures.clear();
      destroyDirectTextures(directTextures);
      pushPassDescriptors([], snap.prefs, false);
      return publishState(snap);
    }

    activeIdsScratch.clear();
    for (let i = 0; i < snap.panels.length; i++) {
      const p = snap.panels[i];
      if (!p) continue;
      activeIdsScratch.add(p.id);
      const sig = `${p.rectPx.x},${p.rectPx.y},${p.rectPx.width},${p.rectPx.height},${p.cornerRadiusPx},${p.opacity.toFixed(2)},${p.visorCurvature}`;
      if (panelSignatures.get(p.id) !== sig) {
        panelSignatures.set(p.id, sig);
        dirtyPanelIds.add(p.id);
      }
    }
    for (const id of panelSignatures.keys()) {
      if (!activeIdsScratch.has(id)) {
        panelSignatures.delete(id);
        uploadedIds.delete(id);
        dirtyPanelIds.delete(id);
        const directEntry = directTextures.get(id);
        if (directEntry) {
          try {
            directEntry.texture.destroy();
          } catch {
            // Ignore destroyed texture.
          }
          directTextures.delete(id);
        }
      }
    }

    pushPassDescriptors(snap.panels, snap.prefs, true);
    requestPaintIfNeeded(nowMs);
    return publishState(snap);
  };

  tick(defaultNowMs());

  const markAllPanelsDirty = (panels: readonly TrackedHudPanel[]): void => {
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      if (p) dirtyPanelIds.add(p.id);
    }
  };

  return {
    getState: () => lastState,
    getSnapshot: () => tracker.getSnapshot(),
    tick,
    markPanelDirty(panelIdOrEl) {
      if (disposed || runtimeFailed) return;
      const snap = tracker.getSnapshot();
      if (typeof panelIdOrEl === 'string') {
        dirtyPanelIds.add(panelIdOrEl);
      } else if (panelIdOrEl) {
        for (let i = 0; i < snap.panels.length; i++) {
          const p = snap.panels[i];
          if (p && p.element === panelIdOrEl) dirtyPanelIds.add(p.id);
        }
      } else {
        markAllPanelsDirty(snap.panels);
      }
      requestPaintIfNeeded(defaultNowMs());
      publishState(snap);
    },
    notifyRuntimeFailure(reason = 'external-failure') {
      enterRuntimeFallback(reason);
    },
    setRingKey(rk) {
      if (rk === activeRingKey) return;
      activeRingKey = rk;
      bitmapBridge?.cancelPending();
      uploadedIds.clear();
      stateSynced = false;
      markAllPanelsDirty(tracker.getSnapshot().panels);
      lastDescsSentKey = '';
      if (!disposed) tick(defaultNowMs());
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearDeferredPaintTimer();
      paintQueued = false;
      bitmapBridge?.dispose();
      bitmapBridge = null;
      contentMutationObs?.disconnect();
      contentMutationObs = null;
      if (expCanvas && typeof expCanvas.removeEventListener === 'function') {
        expCanvas.removeEventListener('paint', onCanvasPaint);
      }
      if (options.renderPort && typeof options.renderPort.removeEventListener === 'function') {
        options.renderPort.removeEventListener('message', onPortMessage as EventListener);
      }
      clearRenderOutputs();
      uploadedIds.clear();
      dirtyPanelIds.clear();
      panelSignatures.clear();
      panelVersions.clear();
      syncDomSuppression(false, [], uploadedIds);
      tracker.dispose();
      workerHost?.dispose();
      releaseStyle();
      publishState(tracker.getSnapshot());
    },
  };
}
