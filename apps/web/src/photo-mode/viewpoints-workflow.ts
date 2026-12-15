// Viewpoint save/compare/delete workflow wiring for Photo Mode "Then and Now" (#5984).
import { formatAddress } from '@arcward/address';
import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import type { CapturedFrame } from '../postcard/capture.ts';
import type { WorkerFrameCaptureHandle } from '../postcard/worker-capture.ts';
import { addressFromView } from '../world.ts';
import { createPhotoCompareUi, type PhotoCompareUiHandle } from './compare-ui.ts';
import { resolvePhotoModeSceneGuide } from './flavor.ts';
import type { PhotoModeGuide, PhotoModeState } from './state.ts';
import {
  type ComparisonSessionResult,
  computeScaledDimensions,
  defaultFrameDataUrlEncoder,
  type FrameDataUrlEncoder,
  type PriorCameraSnapshot,
  runThenAndNowComparison,
} from './then-and-now.ts';
import {
  canonicalViewpointRingKey,
  deleteViewpointRecord,
  estimateDataUrlBinaryBytes,
  loadViewpointsForRing,
  resolveSpecGeneratorId,
  type SavedViewpointPose,
  type SavedViewpointRecord,
  sanitizeViewpointText,
  saveViewpointRecord,
  type ViewpointSaveResult,
} from './viewpoints-store.ts';

interface ViewpointWorkflowDeps {
  readonly app: App;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly capture: WorkerFrameCaptureHandle | null;
  readonly storage: Storage | null;
  readonly encodeFrame?: FrameDataUrlEncoder;
  readonly loadImageFromDataUrl?: (dataUrl: string, doc?: Document) => Promise<CanvasImageSource>;
  readonly settleComparison?: () => Promise<void>;
  readonly now: () => number;
  readonly genVersion: string;
  readonly getSpec: () => RingSpec | undefined;
  readonly getState: () => PhotoModeState;
  readonly readPose: (spec: RingSpec) => {
    pos: SavedViewpointPose;
    look: readonly [number, number];
    timeS: number;
  };
  readonly onViewpointsChanged: (
    items: readonly SavedViewpointRecord[],
    statusMsg?: string,
  ) => void;
  readonly onStatus: (msg: string) => void;
}

interface ViewpointWorkflowHandle {
  getViewpoints(): readonly SavedViewpointRecord[];
  isComparing(): boolean;
  syncForRing(): void;
  saveViewpoint(label?: string): Promise<ViewpointSaveResult>;
  compareViewpoint(id: string): Promise<ComparisonSessionResult | null>;
  closeComparison(): void;
  deleteViewpoint(id: string): boolean;
  handleEscapeKey(): boolean;
  dispose(): void;
}

function defaultSettleWait(): Promise<void> {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  }
  return Promise.resolve();
}

function readCameraMode(app: App): 'walk' | 'fly' {
  try {
    return app.readCurrentView?.()?.mode === 'fly' ? 'fly' : 'walk';
  } catch {
    return 'walk';
  }
}

function readCameraFov(app: App): number {
  const raw = app?.fovDeg;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 80;
}

function safeObs(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors cleanly.
  }
}

export function createViewpointWorkflow(deps: ViewpointWorkflowDeps): ViewpointWorkflowHandle {
  let compareUi: PhotoCompareUiHandle | null = null;
  let seq = 0;
  let busy = false;
  let disposed = false;

  const activeRingKey = (): string => {
    const spec = deps.getSpec();
    return canonicalViewpointRingKey(spec, deps.app?.address?.ring);
  };

  let cached = loadViewpointsForRing(deps.storage, activeRingKey()).viewpoints;

  const refreshFromDisk = (statusMsg?: string): void => {
    cached = loadViewpointsForRing(deps.storage, activeRingKey()).viewpoints;
    deps.onViewpointsChanged(cached, statusMsg);
  };

  const applyCameraState = (target: {
    pos: SavedViewpointPose;
    look: readonly [number, number];
    mode: 'walk' | 'fly';
    fovDeg: number;
  }): void => {
    try {
      deps.app?.setFov?.(target.fovDeg);
    } catch {
      // Ignore FOV restore errors on stubs.
    }
    try {
      deps.app?.sim?.send?.({ v: PROTOCOL_VERSION, type: 'setMode', mode: target.mode });
      deps.app?.sim?.send?.({
        v: PROTOCOL_VERSION,
        type: 'teleport',
        pos: { ...target.pos },
        look: [target.look[0], target.look[1]],
      });
    } catch {
      // Isolate channel errors during teardown.
    }
  };

  const deleteViewpoint = (id: string): boolean => {
    if (disposed) return false;
    const res = deleteViewpointRecord(deps.storage, activeRingKey(), id);
    if (!res.deleted) return false;
    cached = res.remaining;
    deps.onViewpointsChanged(cached, 'Deleted saved viewpoint.');
    safeObs('photo-mode.delete_viewpoint', { remaining: cached.length });
    return true;
  };

  const ensureCompareUi = (): PhotoCompareUiHandle | null => {
    if (compareUi) return compareUi;
    if (!deps.doc || typeof deps.doc.createElement !== 'function') return null;
    compareUi = createPhotoCompareUi(deps.doc, {
      onDelete: (id) => {
        deleteViewpoint(id);
      },
      onClose: () => {
        if (!disposed) deps.onStatus('Returned from Then & Now comparison.');
      },
    });
    return compareUi;
  };

  const saveViewpoint = async (label?: string): Promise<ViewpointSaveResult> => {
    if (disposed || busy) {
      return {
        ok: false,
        reason: 'unavailable',
        message: 'Viewpoint capture is currently busy.',
        storedBytes: 0,
        count: cached.length,
      };
    }
    const spec = deps.getSpec();
    if (!spec || !deps.capture) {
      const msg = 'Capture unavailable without an active WebGPU renderer.';
      deps.onStatus(msg);
      return {
        ok: false,
        reason: 'unavailable',
        message: msg,
        storedBytes: 0,
        count: cached.length,
      };
    }
    busy = true;
    const startedMs = deps.now();
    let frame: CapturedFrame | null = null;
    try {
      const pose = deps.readPose(spec);
      const mode = readCameraMode(deps.app);
      const fovDeg = readCameraFov(deps.app);
      const state = deps.getState();
      frame = await deps.capture.provider({ scale: 1 });
      if (disposed) {
        return {
          ok: false,
          reason: 'unavailable',
          message: 'Photo mode stopped.',
          storedBytes: 0,
          count: cached.length,
        };
      }
      const scaled = computeScaledDimensions(frame.width, frame.height);
      const encode = deps.encodeFrame ?? defaultFrameDataUrlEncoder;
      const imageDataUrl = encode(
        frame.source,
        0,
        0,
        frame.width,
        frame.height,
        scaled.width,
        scaled.height,
        deps.doc,
      );
      const nowMs = deps.now();
      seq += 1;
      const guideInfo = resolvePhotoModeSceneGuide(spec, pose.pos);
      const cleanLabel =
        sanitizeViewpointText(label) || guideInfo.label || spec.name || 'Saved Viewpoint';
      let shareUrl = '/';
      try {
        shareUrl = formatAddress(
          addressFromView(
            spec,
            deps.app.address,
            {
              pos: pose.pos,
              look: [pose.look[0], pose.look[1]],
              timeS: pose.timeS,
            },
            deps.app.flags,
          ),
        );
      } catch {
        shareUrl = '/';
      }
      const ringKey = canonicalViewpointRingKey(spec, deps.app?.address?.ring);
      const record: SavedViewpointRecord = {
        v: 1,
        id: `vp-${Math.trunc(nowMs).toString(36)}-${seq.toString(36)}`,
        label: cleanLabel,
        ringKey,
        ringName: spec.name || deps.app?.address?.ring || 'Arcward Ring',
        generator: resolveSpecGeneratorId(spec),
        genVersion: deps.genVersion,
        pos: { ...pose.pos },
        look: [pose.look[0], pose.look[1]],
        mode,
        fovDeg,
        aspect: frame.width / Math.max(1, frame.height),
        width: scaled.width,
        height: scaled.height,
        captureTimeS: pose.timeS,
        dayFraction: state.dayFraction,
        capturedAtMs: nowMs,
        guide: state.guide as PhotoModeGuide,
        shareUrl,
        imageDataUrl,
        imageBytes: estimateDataUrlBinaryBytes(imageDataUrl),
      };
      const saveRes = saveViewpointRecord(deps.storage, ringKey, record);
      const latencyMs = Math.max(0, deps.now() - startedMs);
      if (saveRes.ok) {
        refreshFromDisk(saveRes.message);
      } else {
        deps.onStatus(saveRes.message);
      }
      safeObs('photo-mode.save_viewpoint', {
        ok: saveRes.ok,
        bytes: record.imageBytes,
        storedBytes: saveRes.storedBytes,
        latencyMs,
      });
      return saveRes;
    } catch (err) {
      const msg =
        err instanceof Error ? `Save viewpoint failed: ${err.message}` : 'Save viewpoint failed.';
      deps.onStatus(msg);
      return {
        ok: false,
        reason: 'unavailable',
        message: msg,
        storedBytes: 0,
        count: cached.length,
      };
    } finally {
      try {
        frame?.release();
      } catch {
        // Ignore release errors.
      }
      busy = false;
    }
  };

  const compareViewpoint = async (id: string): Promise<ComparisonSessionResult | null> => {
    if (disposed || busy) return null;
    const saved = cached.find((vp) => vp.id === id);
    if (!saved) {
      deps.onStatus('Saved viewpoint not found.');
      return null;
    }
    const spec = deps.getSpec();
    busy = true;
    try {
      const priorPose = spec
        ? deps.readPose(spec)
        : { pos: { ts0: 0, s: 0, u: 0, h: 2 }, look: [0, 0] as const, timeS: 0 };
      const priorCamera: PriorCameraSnapshot = {
        pos: { ...priorPose.pos },
        look: [priorPose.look[0], priorPose.look[1]],
        mode: readCameraMode(deps.app),
        fovDeg: readCameraFov(deps.app),
      };
      const winAspect =
        deps.win?.innerWidth && deps.win?.innerHeight
          ? deps.win.innerWidth / Math.max(1, deps.win.innerHeight)
          : undefined;
      const result = await runThenAndNowComparison({
        saved,
        currentSpec: spec,
        currentGenVersion: deps.genVersion,
        priorCamera,
        currentViewportAspect: winAspect,
        readSettledPose: () => {
          const cur = spec ? deps.readPose(spec) : priorPose;
          return { pos: cur.pos, look: cur.look };
        },
        applyRestore: applyCameraState,
        waitForSettle: deps.settleComparison ?? defaultSettleWait,
        capture: deps.capture,
        doc: deps.doc,
        encodeFrame: deps.encodeFrame,
        loadImageFromDataUrl: deps.loadImageFromDataUrl,
        now: deps.now,
      });
      if (disposed) {
        result.restoreCamera?.();
        return null;
      }
      ensureCompareUi()?.show(result);
      deps.onStatus(result.message);
      safeObs('photo-mode.compare_viewpoint', {
        status: result.status,
        reason: result.reason ?? 'ok',
        driftM: result.drift?.posDriftM ?? 0,
        latencyMs: result.captureLatencyMs ?? 0,
      });
      return result;
    } finally {
      busy = false;
    }
  };

  return {
    getViewpoints: () => cached,
    isComparing: () => Boolean(compareUi?.open),
    syncForRing: () => refreshFromDisk(),
    saveViewpoint,
    compareViewpoint,
    closeComparison: () => {
      compareUi?.close();
    },
    deleteViewpoint,
    handleEscapeKey: () => {
      if (!compareUi?.open) return false;
      compareUi.close();
      return true;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      compareUi?.dispose();
      compareUi = null;
    },
  };
}
