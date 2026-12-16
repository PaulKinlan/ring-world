import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import { compareRgba, decodePng, type RgbaImage } from './png.ts';

/** Generous frame readback timeout covering SwiftShader screenshot capture under concurrent CI (#594). */
export const VISUAL_SCREENSHOT_TIMEOUT_MS = 120_000;
export const VISUAL_SCREENSHOT_OPTIONS: { type: 'png'; timeout: number } = {
  type: 'png',
  timeout: VISUAL_SCREENSHOT_TIMEOUT_MS,
};

/** All settle samples share the original single screenshot budget. */
export function captureVisualPng(page: Page, sceneId: string, lowResOnHardware: boolean) {
  const deadline = performance.now() + VISUAL_SCREENSHOT_TIMEOUT_MS;
  return captureSettledShot(sceneId, lowResOnHardware, async () => {
    const timeout = Math.ceil(deadline - performance.now());
    if (timeout <= 0) throw new Error(`screenshot timed out for ${sceneId}`);
    return new Uint8Array(await page.screenshot({ ...VISUAL_SCREENSHOT_OPTIONS, timeout }));
  });
}

/** Flushes prior WebGPU workers and OffscreenCanvas state on reused pages between scenes (#6591). */
export async function resetVisualPage(page: Page): Promise<void> {
  await page
    .goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 10_000 })
    .catch(() => {});
}

/**
 * Shot readiness includes terrain uploads, not the cloud/shadow history built AFTER
 * those uploads. On a real GPU the low-res run can reach this point mid-transition
 * (#6373). Require two quiet cloud-history intervals (16 frames at 60 Hz) for
 * the plate, three longer intervals for high day where a transition
 * can outlast the old three-shot window (#6680). Keep single-shot capture for `ref-into-the-ground`
 * whose low-res baseline reflects the fixed 1200 ms settle under ExposureStage (#6591).
 */
export async function captureSettledShot(
  sceneId: string,
  lowResOnHardware: boolean,
  screenshot: () => Promise<Uint8Array>,
  pause: (ms: number) => Promise<void> = delay,
): Promise<Uint8Array> {
  if (!lowResOnHardware || (sceneId !== 'ref-high-day' && sceneId !== 'ref-under-the-plate')) {
    return screenshot();
  }

  const highDay = sceneId === 'ref-high-day';
  const requiredFrames = highDay ? 4 : 3;
  // High day can drift too slowly to trip the quiet checks over 900 ms (#6842).
  // Span one slow exposure time constant (post/exposure.ts: adaptDownTauS)
  // in every four-shot window, including any rebuilt after a late transition.
  const intervalMs = highDay ? 3000 / (requiredFrames - 1) : 300;
  const quietFrames: RgbaImage[] = [];
  const observationSamples = 10;
  const firstCandidate = observationSamples - requiredFrames + 1;
  let maxSamples = observationSamples;
  let lastChange = '';
  const isQuiet = (current: RgbaImage, earlier: RgbaImage) => {
    // Catch both local changes and broad shifts below the per-channel threshold.
    const diff = compareRgba(current, earlier);
    lastChange = `${(100 * diff.diffRatio).toFixed(2)}% changed, mean Δ=${diff.meanAbsDiff.toFixed(2)}`;
    return diff.passed && diff.meanAbsDiff <= 2;
  };
  for (let sample = 1; sample <= maxSamples; sample++) {
    await pause(intervalMs);
    const bytes = await screenshot();
    const current = decodePng(bytes);
    // Small steps can add up (#6441). Keep the longest consecutive suffix
    // in which every pair is quiet, not just neighbouring frames.
    const lastNoisy = quietFrames.findLastIndex((earlier) => !isQuiet(current, earlier));
    if (lastNoisy >= 0) quietFrames.splice(0, lastNoisy + 1);
    quietFrames.push(current);
    if (quietFrames.length === requiredFrames) {
      // A preliminary plateau can outlast seven samples (#6730, #6774).
      // Confirm high day through the full observation period. Only if we saw
      // a quiet window can a late transition get time to rebuild it; never
      // extend again or give a continuously noisy scene extra attempts.
      if (!highDay || sample >= observationSamples) return bytes;
      if (sample >= firstCandidate) maxSamples = observationSamples + requiredFrames - 1;
      quietFrames.shift();
    }
  }
  throw new Error(`${sceneId} did not settle after ${maxSamples} samples (${lastChange})`);
}
