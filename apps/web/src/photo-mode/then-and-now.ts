// Pure camera alignment, portrait/landscape crop projection, frame snapshot encoding,
// and non-destructive camera restore/recapture orchestration for Then & Now (#5984).
import type { CapturedFrame, FrameCaptureRequestOptions } from '../postcard/capture.ts';
import type { WorkerFrameCaptureHandle } from '../postcard/worker-capture.ts';
import {
  checkViewpointCompatibility,
  type SavedViewpointPose,
  type SavedViewpointRecord,
  wrapViewpointDeltaS,
} from './viewpoints-store.ts';

function clampAppFovDeg(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 80;
  return Math.min(110, Math.max(50, raw));
}

export const MAX_VIEWPOINT_SNAPSHOT_EDGE_PX = 960;
export const MAX_ALIGNMENT_POS_DRIFT_M = 0.75;
export const MAX_ALIGNMENT_LOOK_DRIFT_DEG = 1.0;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface CropRectPx {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

export interface AlignmentCropPlan {
  readonly savedCrop: CropRectPx;
  readonly currentCrop: CropRectPx;
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly sharedAspect: number;
  readonly sharedTanHalfX: number;
  readonly sharedTanHalfY: number;
}

export interface PoseAlignmentDrift {
  readonly deltaSM: number;
  readonly deltaUM: number;
  readonly deltaHM: number;
  readonly posDriftM: number;
  readonly yawDriftDeg: number;
  readonly pitchDriftDeg: number;
  readonly lookDriftDeg: number;
  readonly projectedPxDrift: number;
  readonly inaccessible: boolean;
}

export interface PriorCameraSnapshot {
  readonly pos: SavedViewpointPose;
  readonly look: readonly [number, number];
  readonly mode: 'walk' | 'fly';
  readonly fovDeg: number;
}

export type FrameDataUrlEncoder = (
  source: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  outW: number,
  outH: number,
  doc: Document | undefined,
) => string;

export interface ComparisonSessionResult {
  readonly status: 'compared' | 'fallback';
  readonly reason?:
    | 'missing-image'
    | 'different-ring'
    | 'incompatible-generator'
    | 'inaccessible'
    | 'capture-unavailable'
    | 'capture-failed';
  readonly message: string;
  readonly saved: SavedViewpointRecord;
  readonly beforeUrl: string;
  readonly afterUrl?: string;
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly drift?: PoseAlignmentDrift;
  readonly captureLatencyMs?: number;
  readonly cropPlan?: AlignmentCropPlan;
  readonly restoreCamera?: () => void;
}

function normalizeAngleRad(a: number): number {
  let wrapped = (a + Math.PI) % (2 * Math.PI);
  if (wrapped < 0) wrapped += 2 * Math.PI;
  return wrapped - Math.PI;
}

/** Measures Euclidean position displacement, angular deviation, and pixel drift at `fovDeg`. */
export function computePoseAlignmentDrift(
  savedPos: SavedViewpointPose,
  savedLook: readonly [number, number],
  actualPos: SavedViewpointPose,
  actualLook: readonly [number, number],
  circumferenceM: number,
  fovDeg = 80,
  viewportHeightPx = 720,
): PoseAlignmentDrift {
  const deltaSM = wrapViewpointDeltaS(savedPos, actualPos, circumferenceM);
  const deltaUM = actualPos.u - savedPos.u;
  const deltaHM = actualPos.h - savedPos.h;
  const posDriftM = Math.hypot(deltaSM, deltaUM, deltaHM);
  const yawDiffRad = Math.abs(normalizeAngleRad(actualLook[0] - savedLook[0]));
  const pitchDiffRad = Math.abs(actualLook[1] - savedLook[1]);
  const yawDriftDeg = yawDiffRad * RAD_TO_DEG;
  const pitchDriftDeg = pitchDiffRad * RAD_TO_DEG;
  const lookDriftDeg = Math.hypot(yawDriftDeg, pitchDriftDeg);
  const safeFov = Math.max(30, Math.min(110, Number.isFinite(fovDeg) ? fovDeg : 80));
  const radPerPx = (safeFov * DEG_TO_RAD) / Math.max(1, viewportHeightPx);
  const projectedPxDrift = Math.hypot(yawDiffRad, pitchDiffRad) / Math.max(1e-6, radPerPx);
  const inaccessible =
    !Number.isFinite(posDriftM) ||
    !Number.isFinite(lookDriftDeg) ||
    posDriftM > MAX_ALIGNMENT_POS_DRIFT_M ||
    lookDriftDeg > MAX_ALIGNMENT_LOOK_DRIFT_DEG;
  return {
    deltaSM,
    deltaUM,
    deltaHM,
    posDriftM,
    yawDriftDeg,
    pitchDriftDeg,
    lookDriftDeg,
    projectedPxDrift,
    inaccessible,
  };
}

/**
 * Computes a temporary vertical FOV (`[50, 110]` deg) so a narrower current viewport covers at
 * least as much horizontal angle as the saved frame without zooming past the saved frustum.
 */
export function computeCaptureFovForAspectMatch(
  savedFovDeg: number,
  savedAspect: number,
  currentAspect: number,
): number {
  const safeSavedFov = clampAppFovDeg(savedFovDeg);
  if (
    !Number.isFinite(savedAspect) ||
    !(savedAspect > 0) ||
    !Number.isFinite(currentAspect) ||
    !(currentAspect > 0) ||
    currentAspect >= savedAspect
  ) {
    return safeSavedFov;
  }
  const desiredTanHalfY = Math.tan(safeSavedFov * 0.5 * DEG_TO_RAD) * (savedAspect / currentAspect);
  const desiredDeg = 2 * Math.atan(desiredTanHalfY) * RAD_TO_DEG;
  return clampAppFovDeg(desiredDeg);
}

/**
 * Computes exact sub-pixel crop rectangles on BOTH saved and current frames using Arcward's
 * rectilinear vertical-FOV projection (`tanHalfY = tan(fov/2)`, `tanHalfX = tanHalfY * aspect`).
 * Guarantees identical angular frustum across landscape <-> portrait changes (`0` zoom error).
 */
export function computeAspectAlignmentCrops(
  savedWidth: number,
  savedHeight: number,
  savedFovDeg: number,
  currentWidth: number,
  currentHeight: number,
  currentFovDeg: number,
): AlignmentCropPlan {
  const wA = Math.max(1, Math.round(savedWidth));
  const hA = Math.max(1, Math.round(savedHeight));
  const wB = Math.max(1, Math.round(currentWidth));
  const hB = Math.max(1, Math.round(currentHeight));
  const aspectA = wA / hA;
  const aspectB = wB / hB;

  const tanYA = Math.tan(clampAppFovDeg(savedFovDeg) * 0.5 * DEG_TO_RAD);
  const tanXA = tanYA * aspectA;
  const tanYB = Math.tan(clampAppFovDeg(currentFovDeg) * 0.5 * DEG_TO_RAD);
  const tanXB = tanYB * aspectB;

  const sharedTanHalfX = Math.min(tanXA, tanXB);
  const sharedTanHalfY = Math.min(tanYA, tanYB);

  const fracXA = Math.min(1, sharedTanHalfX / Math.max(1e-6, tanXA));
  const fracYA = Math.min(1, sharedTanHalfY / Math.max(1e-6, tanYA));
  const fracXB = Math.min(1, sharedTanHalfX / Math.max(1e-6, tanXB));
  const fracYB = Math.min(1, sharedTanHalfY / Math.max(1e-6, tanYB));

  const swA = Math.max(1, wA * fracXA);
  const shA = Math.max(1, hA * fracYA);
  const sxA = (wA - swA) * 0.5;
  const syA = (hA - shA) * 0.5;

  const swB = Math.max(1, wB * fracXB);
  const shB = Math.max(1, hB * fracYB);
  const sxB = (wB - swB) * 0.5;
  const syB = (hB - shB) * 0.5;

  const sharedAspect = sharedTanHalfX / Math.max(1e-6, sharedTanHalfY);
  const stageWidth = Math.max(
    1,
    Math.round(Math.min(MAX_VIEWPOINT_SNAPSHOT_EDGE_PX, Math.max(swA, swB))),
  );
  const stageHeight = Math.max(1, Math.round(stageWidth / Math.max(1e-3, sharedAspect)));

  return {
    savedCrop: { sx: sxA, sy: syA, sw: swA, sh: shA },
    currentCrop: { sx: sxB, sy: syB, sw: swB, sh: shB },
    stageWidth,
    stageHeight,
    sharedAspect,
    sharedTanHalfX,
    sharedTanHalfY,
  };
}

/**
 * Projects a relative 3D landmark direction `(yawOffsetRad, pitchOffsetRad)` into normalized `[0, 1]`
 * crop-aligned coordinates for alignment drift tests across portrait/landscape viewports.
 */
export function projectAlignedLandmarkUv(
  yawOffsetRad: number,
  pitchOffsetRad: number,
  frameWidth: number,
  frameHeight: number,
  fovDeg: number,
  crop: CropRectPx,
): { readonly u: number; readonly v: number } {
  const tanY = Math.tan(clampAppFovDeg(fovDeg) * 0.5 * DEG_TO_RAD);
  const tanX = tanY * (frameWidth / Math.max(1, frameHeight));
  const rawU = 0.5 + 0.5 * (Math.tan(yawOffsetRad) / Math.max(1e-6, tanX));
  const rawV = 0.5 - 0.5 * (Math.tan(pitchOffsetRad) / Math.max(1e-6, tanY));
  const pxX = rawU * frameWidth;
  const pxY = rawV * frameHeight;
  return {
    u: (pxX - crop.sx) / Math.max(1e-6, crop.sw),
    v: (pxY - crop.sy) / Math.max(1e-6, crop.sh),
  };
}

export function computeScaledDimensions(
  width: number,
  height: number,
  maxEdgePx = MAX_VIEWPOINT_SNAPSHOT_EDGE_PX,
): { readonly width: number; readonly height: number } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const maxEdge = Math.max(safeW, safeH);
  if (maxEdge <= maxEdgePx) return { width: safeW, height: safeH };
  const scale = maxEdgePx / maxEdge;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

/**
 * Encodes a captured `CanvasImageSource` crop into a compact WebP/PNG data URL and releases the
 * temporary canvas backing store immediately.
 */
export const defaultFrameDataUrlEncoder: FrameDataUrlEncoder = (
  source,
  sx,
  sy,
  sw,
  sh,
  outW,
  outH,
  doc,
) => {
  const createEl =
    doc && typeof doc.createElement === 'function'
      ? (tag: string) => doc.createElement(tag)
      : typeof document !== 'undefined' && typeof document.createElement === 'function'
        ? (tag: string) => document.createElement(tag)
        : null;
  if (!createEl) {
    throw new Error('2D canvas unavailable for snapshot encoding');
  }
  const canvas = createEl('canvas') as HTMLCanvasElement;
  canvas.width = Math.max(1, Math.round(outW));
  canvas.height = Math.max(1, Math.round(outH));
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable for snapshot encoding');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    if (typeof canvas.toDataURL === 'function') {
      const webp = canvas.toDataURL('image/webp', 0.9);
      if (webp.startsWith('data:image/webp')) return webp;
      return canvas.toDataURL('image/png');
    }
    throw new Error('Canvas toDataURL unavailable for snapshot encoding');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
};

export interface RecaptureControllerDeps {
  readonly saved: SavedViewpointRecord;
  readonly currentSpec: Parameters<typeof checkViewpointCompatibility>[1];
  readonly currentGenVersion: string;
  readonly priorCamera: PriorCameraSnapshot;
  readonly currentViewportAspect?: number;
  readonly readSettledPose: () => { pos: SavedViewpointPose; look: readonly [number, number] };
  readonly applyRestore: (pose: {
    pos: SavedViewpointPose;
    look: readonly [number, number];
    mode: 'walk' | 'fly';
    fovDeg: number;
  }) => void;
  readonly waitForSettle?: () => Promise<void>;
  readonly capture: WorkerFrameCaptureHandle | null;
  readonly captureRequest?: FrameCaptureRequestOptions;
  readonly doc?: Document;
  readonly encodeFrame?: FrameDataUrlEncoder;
  readonly loadImageFromDataUrl?: (dataUrl: string, doc?: Document) => Promise<CanvasImageSource>;
  readonly now?: () => number;
}

function defaultLoadImage(dataUrl: string, doc?: Document): Promise<CanvasImageSource> {
  return new Promise((resolve, reject) => {
    const ImgCtor = typeof Image === 'function' ? Image : null;
    if (ImgCtor) {
      const img = new ImgCtor();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode saved viewpoint image'));
      img.src = dataUrl;
      return;
    }
    if (doc && typeof doc.createElement === 'function') {
      const img = doc.createElement('img') as HTMLImageElement;
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode saved viewpoint image'));
      img.src = dataUrl;
      return;
    }
    reject(new Error('Image decoder unavailable'));
  });
}

/**
 * Restores camera pose + FOV at current ring time (never rewinding the save or overwriting the
 * original saved image), checks accessibility/drift, captures one aspect-matched current view,
 * and returns a comparison pair plus an Exit camera-restoration handle.
 */
export async function runThenAndNowComparison(
  deps: RecaptureControllerDeps,
): Promise<ComparisonSessionResult> {
  const compat = checkViewpointCompatibility(deps.saved, deps.currentSpec, deps.currentGenVersion);
  if (!compat.compatible) {
    return {
      status: 'fallback',
      reason: compat.reason,
      message: compat.message ?? 'Comparison is unavailable for this viewpoint.',
      saved: deps.saved,
      beforeUrl: deps.saved.imageDataUrl,
      stageWidth: deps.saved.width,
      stageHeight: deps.saved.height,
    };
  }
  if (!deps.capture) {
    return {
      status: 'fallback',
      reason: 'capture-unavailable',
      message: 'Live frame capture is unavailable here; showing saved viewpoint image only.',
      saved: deps.saved,
      beforeUrl: deps.saved.imageDataUrl,
      stageWidth: deps.saved.width,
      stageHeight: deps.saved.height,
    };
  }

  const restorePrior = (): void => {
    deps.applyRestore(deps.priorCamera);
  };
  const targetFovDeg = computeCaptureFovForAspectMatch(
    deps.saved.fovDeg,
    deps.saved.aspect,
    deps.currentViewportAspect ?? deps.saved.aspect,
  );
  const nowFn = deps.now ?? (() => Date.now());
  const encodeFrame = deps.encodeFrame ?? defaultFrameDataUrlEncoder;
  const startMs = nowFn();

  deps.applyRestore({
    pos: deps.saved.pos,
    look: deps.saved.look,
    mode: deps.saved.mode,
    fovDeg: targetFovDeg,
  });

  if (deps.waitForSettle) {
    await deps.waitForSettle();
  }

  const settled = deps.readSettledPose();
  const circ = deps.currentSpec?.circumferenceM ?? 1;
  const drift = computePoseAlignmentDrift(
    deps.saved.pos,
    deps.saved.look,
    settled.pos,
    settled.look,
    circ,
    targetFovDeg,
    deps.saved.height,
  );

  if (drift.inaccessible) {
    restorePrior();
    return {
      status: 'fallback',
      reason: 'inaccessible',
      message: `Viewpoint shifted ${drift.posDriftM.toFixed(2)} m / ${drift.lookDriftDeg.toFixed(1)}° (terrain or obstacles changed); showing your original saved photograph without moving into terrain.`,
      saved: deps.saved,
      beforeUrl: deps.saved.imageDataUrl,
      stageWidth: deps.saved.width,
      stageHeight: deps.saved.height,
      drift,
    };
  }

  let frame: CapturedFrame | null = null;
  try {
    frame = await deps.capture.provider(deps.captureRequest ?? { scale: 1 });
    const plan = computeAspectAlignmentCrops(
      deps.saved.width,
      deps.saved.height,
      deps.saved.fovDeg,
      frame.width,
      frame.height,
      targetFovDeg,
    );
    const outDims = computeScaledDimensions(plan.stageWidth, plan.stageHeight);
    const afterUrl = encodeFrame(
      frame.source,
      plan.currentCrop.sx,
      plan.currentCrop.sy,
      plan.currentCrop.sw,
      plan.currentCrop.sh,
      outDims.width,
      outDims.height,
      deps.doc,
    );

    let beforeUrl = deps.saved.imageDataUrl;
    const needsSavedCrop =
      Math.abs(plan.savedCrop.sx) > 0.5 ||
      Math.abs(plan.savedCrop.sy) > 0.5 ||
      Math.abs(plan.savedCrop.sw - deps.saved.width) > 0.5 ||
      Math.abs(plan.savedCrop.sh - deps.saved.height) > 0.5;
    if (needsSavedCrop) {
      try {
        const loadImg = deps.loadImageFromDataUrl ?? defaultLoadImage;
        const savedImg = await loadImg(deps.saved.imageDataUrl, deps.doc);
        beforeUrl = encodeFrame(
          savedImg,
          plan.savedCrop.sx,
          plan.savedCrop.sy,
          plan.savedCrop.sw,
          plan.savedCrop.sh,
          outDims.width,
          outDims.height,
          deps.doc,
        );
      } catch {
        // Keep original data URL cleanly if decoding cropped "Then" fallback fails.
        beforeUrl = deps.saved.imageDataUrl;
      }
    }

    const captureLatencyMs = Math.max(0, nowFn() - startMs);
    return {
      status: 'compared',
      message: `Aligned "${deps.saved.label}" (${drift.posDriftM.toFixed(2)} m drift, ${captureLatencyMs} ms capture).`,
      saved: deps.saved,
      beforeUrl,
      afterUrl,
      stageWidth: outDims.width,
      stageHeight: outDims.height,
      drift,
      captureLatencyMs,
      cropPlan: plan,
      restoreCamera: restorePrior,
    };
  } catch {
    restorePrior();
    return {
      status: 'fallback',
      reason: 'capture-failed',
      message: 'Could not recapture current view; showing your original saved photograph safely.',
      saved: deps.saved,
      beforeUrl: deps.saved.imageDataUrl,
      stageWidth: deps.saved.width,
      stageHeight: deps.saved.height,
      drift,
    };
  } finally {
    try {
      frame?.release();
    } catch {
      // Ignore frame release errors.
    }
  }
}
