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
 * (#6373). Space samples by roughly one cloud history (16 frames at 60 Hz) and
 * require two quiet intervals for the plate, three for high day where a transition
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

  const requiredFrames = sceneId === 'ref-high-day' ? 4 : 3;
  const quietFrames: RgbaImage[] = [];
  const maxSamples = 10;
  // High day can hold a quiet preliminary image for a whole window (#6730).
  // Observe through the last sample that can start a fresh four-shot window
  // within the existing budget. A late change still needs three quiet intervals.
  const earliestFinish =
    sceneId === 'ref-high-day' ? maxSamples - requiredFrames + 1 : requiredFrames;
  let lastChange = '';
  const isQuiet = (current: RgbaImage, earlier: RgbaImage) => {
    // Catch both local changes and broad shifts below the per-channel threshold.
    const diff = compareRgba(current, earlier);
    lastChange = `${(100 * diff.diffRatio).toFixed(2)}% changed, mean Δ=${diff.meanAbsDiff.toFixed(2)}`;
    return diff.passed && diff.meanAbsDiff <= 2;
  };
  for (let sample = 1; sample <= maxSamples; sample++) {
    await pause(300);
    const bytes = await screenshot();
    const current = decodePng(bytes);
    // Small steps can add up (#6441). Keep the longest consecutive suffix
    // in which every pair is quiet, not just neighbouring frames.
    const lastNoisy = quietFrames.findLastIndex((earlier) => !isQuiet(current, earlier));
    if (lastNoisy >= 0) quietFrames.splice(0, lastNoisy + 1);
    quietFrames.push(current);
    if (quietFrames.length === requiredFrames) {
      if (sample >= earliestFinish) return bytes;
      quietFrames.shift();
    }
  }
  throw new Error(`${sceneId} did not settle after ${maxSamples} samples (${lastChange})`);
}
