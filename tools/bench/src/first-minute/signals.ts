// Pure signal evaluators for the 5 first-minute arrival & playability measurements (#5981).
import type { RgbaImage } from '../../visual/png.ts';
import type { FirstMinuteSignalName, SignalMeasurement, ViewportSpec } from './types.ts';

export const OBSERVATION_WINDOW_MS = 60_000;
export const MIN_CANVAS_LUMA_RANGE = 0.04;
export const MIN_MOVEMENT_DELTA_M = 0.25;
export const MIN_LOOK_DELTA_RAD = 0.08;
export const MIN_LANDMARK_PROJECTED_PX = 12;
export const MIN_ROI_CONTRAST = 0.035;

export interface RgbFrameStats {
  readonly width: number;
  readonly height: number;
  readonly lumaRange: number;
  readonly stdDev: number;
  readonly meanLuma: number;
}

export interface NormalizedRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function finiteNonNeg(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/** Computes luminance spread and std-dev over an RGBA image (strided for large captures). */
export function computeRgbaStats(
  img: RgbaImage,
  rect: NormalizedRect = { x0: 0, y0: 0, x1: 1, y1: 1 },
): RgbFrameStats {
  const w = img.width;
  const h = img.height;
  if (w <= 0 || h <= 0 || img.data.length < w * h * 4) {
    return { width: 0, height: 0, lumaRange: 0, stdDev: 0, meanLuma: 0 };
  }
  const px0 = Math.max(0, Math.min(w - 1, Math.floor(clamp01(rect.x0) * w)));
  const py0 = Math.max(0, Math.min(h - 1, Math.floor(clamp01(rect.y0) * h)));
  const px1 = Math.max(px0 + 1, Math.min(w, Math.ceil(clamp01(rect.x1) * w)));
  const py1 = Math.max(py0 + 1, Math.min(h, Math.ceil(clamp01(rect.y1) * h)));
  const stepX = Math.max(1, Math.floor((px1 - px0) / 160));
  const stepY = Math.max(1, Math.floor((py1 - py0) / 90));

  let minL = 1;
  let maxL = 0;
  let sumL = 0;
  let sumL2 = 0;
  let n = 0;
  for (let y = py0; y < py1; y += stepY) {
    const rowOff = y * w * 4;
    for (let x = px0; x < px1; x += stepX) {
      const off = rowOff + x * 4;
      const r = (img.data[off] ?? 0) / 255;
      const g = (img.data[off + 1] ?? 0) / 255;
      const b = (img.data[off + 2] ?? 0) / 255;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
      sumL += l;
      sumL2 += l * l;
      n++;
    }
  }
  if (n === 0) {
    return { width: w, height: h, lumaRange: 0, stdDev: 0, meanLuma: 0 };
  }
  const meanLuma = sumL / n;
  const variance = Math.max(0, sumL2 / n - meanLuma * meanLuma);
  return {
    width: w,
    height: h,
    lumaRange: Math.max(0, maxL - minL),
    stdDev: Math.sqrt(variance),
    meanLuma,
  };
}

export interface FirstFrameInput {
  readonly firstFrameMs: number | null;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly adapterFailed: boolean;
  readonly frameStats: RgbFrameStats | null;
  readonly errors: readonly string[];
}

export function evaluateFirstFrame(input: FirstFrameInput): SignalMeasurement {
  const signal: FirstMinuteSignalName = 'firstFrame';
  if (input.adapterFailed) {
    return { signal, ok: false, latencyMs: null, failureReason: 'no-adapter' };
  }
  if (input.errors.length > 0 && input.firstFrameMs === null) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'page-error',
      detail: input.errors[0],
    };
  }
  const latencyMs = finiteNonNeg(input.firstFrameMs);
  if (latencyMs === null || input.canvasWidth <= 0 || input.canvasHeight <= 0) {
    return { signal, ok: false, latencyMs: null, failureReason: 'shell-timeout' };
  }
  if (
    !input.frameStats ||
    input.frameStats.lumaRange < MIN_CANVAS_LUMA_RANGE ||
    input.frameStats.stdDev < 0.008
  ) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'blank-canvas',
      roiContrast: input.frameStats?.lumaRange ?? 0,
    };
  }
  return {
    signal,
    ok: true,
    latencyMs,
    failureReason: null,
    roiContrast: Math.round(input.frameStats.lumaRange * 1000) / 1000,
  };
}

export interface PlayableMovementInput {
  readonly inputSentAtMs: number | null;
  /** Timestamp (ms since nav start) of first controlled pose/look delta strictly after `inputSentAtMs`. */
  readonly firstPoseChangeAtMs: number | null;
  readonly horizontalMovedM: number;
  readonly controlledLookDeltaRad: number;
  /** Automatic camera motion (e.g. arrival aim) must be stripped before calling. */
  readonly excludedAutoCameraDeltaRad?: number;
}

export function evaluatePlayableMovement(input: PlayableMovementInput): SignalMeasurement {
  const signal: FirstMinuteSignalName = 'firstPlayableMovement';
  const inputAtMs = finiteNonNeg(input.inputSentAtMs);
  if (inputAtMs === null) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'input-not-sent',
      inputAtMs: null,
      responseLatencyMs: null,
    };
  }
  const poseAtMs = finiteNonNeg(input.firstPoseChangeAtMs);
  const movedEnough =
    Number.isFinite(input.horizontalMovedM) && input.horizontalMovedM >= MIN_MOVEMENT_DELTA_M;
  const lookedEnough =
    Number.isFinite(input.controlledLookDeltaRad) &&
    input.controlledLookDeltaRad >= MIN_LOOK_DELTA_RAD;
  if (poseAtMs === null || poseAtMs < inputAtMs || (!movedEnough && !lookedEnough)) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'no-effective-input',
      inputAtMs,
      responseLatencyMs: null,
      detail: `moved=${input.horizontalMovedM.toFixed(2)}m look=${input.controlledLookDeltaRad.toFixed(3)}rad`,
    };
  }
  const responseLatencyMs = Math.max(0, poseAtMs - inputAtMs);
  return {
    signal,
    ok: true,
    latencyMs: poseAtMs,
    failureReason: null,
    inputAtMs,
    responseLatencyMs,
    detail: `moved=${input.horizontalMovedM.toFixed(2)}m look=${input.controlledLookDeltaRad.toFixed(3)}rad`,
  };
}

export interface LandmarkVisibilityInput {
  readonly detectedAtMs: number | null;
  readonly targetYawRad: number | null;
  readonly targetPitchRad: number | null;
  readonly targetDistanceM: number | null;
  readonly targetSizeM: number | null;
  readonly cameraYawRad: number;
  readonly cameraPitchRad: number;
  readonly fovRad: number;
  readonly viewport: ViewportSpec;
  readonly frameImage: RgbaImage | null;
  /** Optional explicit occlusion flag from depth/raycast or synthetic control. */
  readonly occludedByTerrain?: boolean;
}

function wrapAngleRad(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

export function evaluateVisibleLandmark(input: LandmarkVisibilityInput): SignalMeasurement {
  const signal: FirstMinuteSignalName = 'visibleLandmark';
  const detectedAtMs = finiteNonNeg(input.detectedAtMs);
  if (
    detectedAtMs === null ||
    input.targetYawRad === null ||
    input.targetPitchRad === null ||
    input.targetDistanceM === null ||
    input.targetSizeM === null ||
    !(input.targetDistanceM > 0)
  ) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'no-target-generated',
    };
  }

  const fovY = Number.isFinite(input.fovRad) && input.fovRad > 0.1 ? input.fovRad : 1.1;
  const aspect = Math.max(0.4, input.viewport.width / Math.max(1, input.viewport.height));
  const halfFovY = fovY * 0.5;
  const halfFovX = Math.atan(Math.tan(halfFovY) * aspect);

  const dYaw = wrapAngleRad(input.targetYawRad - input.cameraYawRad);
  const dPitch = input.targetPitchRad - input.cameraPitchRad;
  if (Math.abs(dYaw) > halfFovX || Math.abs(dPitch) > halfFovY) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'off-screen-target',
      projectedPx: 0,
    };
  }

  const pxPerRad = input.viewport.height / (2 * Math.tan(halfFovY));
  const angularRadius = Math.atan2(Math.max(1, input.targetSizeM) * 0.5, input.targetDistanceM);
  const projectedPx = Math.round(angularRadius * 2 * pxPerRad * 10) / 10;
  if (projectedPx < MIN_LANDMARK_PROJECTED_PX) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'target-too-small',
      projectedPx,
    };
  }

  if (!input.frameImage) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'capture-blank',
      projectedPx,
    };
  }

  // Project ROI center into normalized screenshot coordinates [0..1]^2.
  const nx = 0.5 + 0.5 * (Math.tan(dYaw) / Math.tan(halfFovX));
  const ny = 0.5 - 0.5 * (Math.tan(dPitch) / Math.tan(halfFovY));
  const halfBox = Math.max(0.06, Math.min(0.2, (projectedPx / input.viewport.height) * 0.75));
  const roiStats = computeRgbaStats(input.frameImage, {
    x0: nx - halfBox,
    y0: ny - halfBox,
    x1: nx + halfBox,
    y1: ny + halfBox,
  });

  if (input.occludedByTerrain || roiStats.lumaRange < MIN_ROI_CONTRAST || roiStats.stdDev < 0.008) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'occluded-landmark',
      projectedPx,
      roiContrast: Math.round(roiStats.lumaRange * 1000) / 1000,
    };
  }

  return {
    signal,
    ok: true,
    latencyMs: detectedAtMs,
    failureReason: null,
    projectedPx,
    roiContrast: Math.round(roiStats.lumaRange * 1000) / 1000,
  };
}

export interface ReachableDiscoveryInput {
  readonly hasTarget: boolean;
  readonly usedStartingCapabilitiesOnly: boolean;
  readonly progressedM: number;
  readonly distanceRemainingM: number | null;
  readonly attemptSteps: number;
  readonly blockedReason?:
    | 'steep-slope-blocked'
    | 'water-or-chasm-blocked'
    | 'too-far-in-60s'
    | 'movement-stalled'
    | null;
  readonly reachedAtMs: number | null;
}

export function evaluateReachableDiscovery(input: ReachableDiscoveryInput): SignalMeasurement {
  const signal: FirstMinuteSignalName = 'reachableDiscovery';
  if (!input.hasTarget) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'no-target',
      attemptSteps: input.attemptSteps,
    };
  }
  if (!input.usedStartingCapabilitiesOnly) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: 'non-starting-capability-used',
      attemptSteps: input.attemptSteps,
    };
  }
  if (input.blockedReason) {
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: input.blockedReason,
      attemptSteps: input.attemptSteps,
      detail: `progressed=${input.progressedM.toFixed(1)}m rem=${input.distanceRemainingM ?? 'unknown'}m`,
    };
  }
  const reachedAtMs = finiteNonNeg(input.reachedAtMs);
  if (reachedAtMs === null) {
    const reason = input.progressedM < MIN_MOVEMENT_DELTA_M ? 'movement-stalled' : 'too-far-in-60s';
    return {
      signal,
      ok: false,
      latencyMs: null,
      failureReason: reason,
      attemptSteps: input.attemptSteps,
      detail: `progressed=${input.progressedM.toFixed(1)}m`,
    };
  }
  return {
    signal,
    ok: true,
    latencyMs: reachedAtMs,
    failureReason: null,
    attemptSteps: input.attemptSteps,
    detail: `progressed=${input.progressedM.toFixed(1)}m`,
  };
}

export type InteractionEventKind =
  | 'first-light-step'
  | 'first-light-complete'
  | 'lore-whisper'
  | 'lore-clue-recorded'
  | 'site-discovered'
  | 'echo-stone-read'
  | 'field-note'
  | 'menu-open';

export interface ObservedInteractionEvent {
  readonly kind: InteractionEventKind;
  readonly atMs: number;
  readonly label?: string;
}

export function isGameplayAcknowledgement(kind: InteractionEventKind): boolean {
  return kind !== 'menu-open';
}

export function evaluateFirstInteraction(events: readonly ObservedInteractionEvent[]): {
  readonly measurement: SignalMeasurement;
  readonly menuOpensIgnored: number;
} {
  const signal: FirstMinuteSignalName = 'firstInteraction';
  let menuOpensIgnored = 0;
  let earliestAck: ObservedInteractionEvent | null = null;
  for (const ev of events) {
    const t = finiteNonNeg(ev.atMs);
    if (t === null) continue;
    if (!isGameplayAcknowledgement(ev.kind)) {
      menuOpensIgnored++;
      continue;
    }
    if (!earliestAck || t < earliestAck.atMs) {
      earliestAck = { ...ev, atMs: t };
    }
  }
  if (!earliestAck) {
    return {
      measurement: {
        signal,
        ok: false,
        latencyMs: null,
        failureReason:
          menuOpensIgnored > 0 ? 'menu-only-no-gameplay-ack' : 'no-interaction-in-window',
      },
      menuOpensIgnored,
    };
  }
  return {
    measurement: {
      signal,
      ok: true,
      latencyMs: earliestAck.atMs,
      failureReason: null,
      detail: earliestAck.label ? `${earliestAck.kind}:${earliestAck.label}` : earliestAck.kind,
    },
    menuOpensIgnored,
  };
}
