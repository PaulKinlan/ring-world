// Deterministic offline synthetic control proof for First-Minute Benchmark (#5981).
import type { RgbaImage } from '../../visual/png.ts';
import {
  computeRgbaStats,
  evaluateFirstFrame,
  evaluateFirstInteraction,
  evaluatePlayableMovement,
  evaluateReachableDiscovery,
  evaluateVisibleLandmark,
  OBSERVATION_WINDOW_MS,
} from './signals.ts';
import type { FirstMinuteRunRecord } from './types.ts';

function makeSolidRgba(width: number, height: number, luma: number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  const v = Math.max(0, Math.min(255, Math.round(luma * 255)));
  for (let i = 0; i < data.length; i += 4) {
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function makeTexturedRgba(width: number, height: number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 4;
      const horizon = y > height * 0.48;
      const ridge = horizon ? 70 + ((x * 7 + y * 3) % 90) : 130 + ((x + y) % 60);
      data[off] = ridge;
      data[off + 1] = Math.min(255, ridge + 18);
      data[off + 2] = Math.min(255, ridge + (horizon ? 5 : 40));
      data[off + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Deterministic offline verification proving the two negative controls fail the intended signals. */
export function runSyntheticControlProof(revision = 'synthetic'): FirstMinuteRunRecord[] {
  const viewport = { width: 1440, height: 900, deviceScaleFactor: 2 };
  const textured = makeTexturedRgba(160, 90);
  const occludedWall = makeSolidRgba(160, 90, 0.25);

  const occludedRecord: FirstMinuteRunRecord = {
    sampleId: 'control-occluded-landmark',
    cohort: 'synthetic-control',
    address: '/r/amber-hollow?class=great&t=0.35&q=high&look=180,-35',
    seed: 'amber-hollow',
    resolvedGen: '1-dev',
    flags: ['first-light'],
    tier: 'high',
    viewport,
    inputMode: 'keyboard',
    device: 'desktop',
    revision,
    cacheState: 'cold',
    emulated: false,
    repeatIndex: 0,
    observationWindowMs: OBSERVATION_WINDOW_MS,
    adapter: 'synthetic-control',
    isSoftwareAdapter: false,
    controlKind: 'occluded-landmark',
    signals: {
      firstFrame: evaluateFirstFrame({
        firstFrameMs: 420,
        canvasWidth: 1440,
        canvasHeight: 900,
        adapterFailed: false,
        frameStats: computeRgbaStats(textured),
        errors: [],
      }),
      firstPlayableMovement: evaluatePlayableMovement({
        inputSentAtMs: 1_200,
        firstPoseChangeAtMs: 1_240,
        horizontalMovedM: 2.1,
        controlledLookDeltaRad: 0.22,
      }),
      visibleLandmark: evaluateVisibleLandmark({
        detectedAtMs: 900,
        targetYawRad: 0,
        targetPitchRad: 0.08,
        targetDistanceM: 85,
        targetSizeM: 18,
        cameraYawRad: 0,
        cameraPitchRad: 0.05,
        fovRad: 1.1,
        viewport,
        frameImage: occludedWall,
        occludedByTerrain: true,
      }),
      reachableDiscovery: evaluateReachableDiscovery({
        hasTarget: true,
        usedStartingCapabilitiesOnly: true,
        progressedM: 0,
        distanceRemainingM: 85,
        attemptSteps: 6,
        blockedReason: 'steep-slope-blocked',
        reachedAtMs: null,
      }),
      firstInteraction: evaluateFirstInteraction([{ kind: 'menu-open', atMs: 2_200 }]).measurement,
    },
    menuOpensIgnored: 1,
    screenshotPath: null,
    errors: [],
  };

  const noInputRecord: FirstMinuteRunRecord = {
    sampleId: 'control-no-effective-input',
    cohort: 'synthetic-control',
    address: '/',
    seed: null,
    resolvedGen: '1-dev',
    flags: ['first-light'],
    tier: 'high',
    viewport,
    inputMode: 'keyboard',
    device: 'desktop',
    revision,
    cacheState: 'cold',
    emulated: false,
    repeatIndex: 0,
    observationWindowMs: OBSERVATION_WINDOW_MS,
    adapter: 'synthetic-control',
    isSoftwareAdapter: false,
    controlKind: 'no-effective-input',
    signals: {
      firstFrame: evaluateFirstFrame({
        firstFrameMs: 390,
        canvasWidth: 1440,
        canvasHeight: 900,
        adapterFailed: false,
        frameStats: computeRgbaStats(textured),
        errors: [],
      }),
      firstPlayableMovement: evaluatePlayableMovement({
        inputSentAtMs: 1_200,
        firstPoseChangeAtMs: null,
        horizontalMovedM: 0,
        controlledLookDeltaRad: 0,
      }),
      visibleLandmark: evaluateVisibleLandmark({
        detectedAtMs: 850,
        targetYawRad: 0.02,
        targetPitchRad: 0.08,
        targetDistanceM: 90,
        targetSizeM: 22,
        cameraYawRad: 0,
        cameraPitchRad: 0.05,
        fovRad: 1.1,
        viewport,
        frameImage: textured,
      }),
      reachableDiscovery: evaluateReachableDiscovery({
        hasTarget: true,
        usedStartingCapabilitiesOnly: true,
        progressedM: 0,
        distanceRemainingM: 90,
        attemptSteps: 4,
        blockedReason: 'movement-stalled',
        reachedAtMs: null,
      }),
      firstInteraction: evaluateFirstInteraction([]).measurement,
    },
    menuOpensIgnored: 0,
    screenshotPath: null,
    errors: [],
  };

  return [occludedRecord, noInputRecord];
}
