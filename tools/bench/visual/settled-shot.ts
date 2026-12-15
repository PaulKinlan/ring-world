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
 * require two quiet intervals. Keep single-shot capture for scenes like `ref-into-the-ground`
 * whose low-res baseline reflects the fixed 1200 ms settle under ExposureStage (#6591).
 */
export async function captureSettledShot(
  sceneId: string,
  lowResOnHardware: boolean,
  screenshot: () => Promise<Uint8Array>,
  pause: (ms: number) => Promise<void> = delay,
): Promise<Uint8Array> {
  if (!lowResOnHardware || sceneId !== 'ref-high-day') return screenshot();

  let previous: RgbaImage | undefined;
  let quietStart: RgbaImage | undefined;
  const maxSamples = 10;
  let lastChange = '';
  const isQuiet = (current: RgbaImage, earlier: RgbaImage) => {
    // Catch both local changes and broad shifts below the per-channel threshold.
    const diff = compareRgba(current, earlier);
    lastChange = `${(100 * diff.diffRatio).toFixed(2)}% changed, mean Δ=${diff.meanAbsDiff.toFixed(2)}`;
    return diff.passed && diff.meanAbsDiff <= 2;
  };
  for (let sample = 0; sample < maxSamples; sample++) {
    await pause(300);
    const bytes = await screenshot();
    const current = decodePng(bytes);
    if (previous && isQuiet(current, previous)) {
      // Small steps can add up (#6441). Check the endpoints too, then slide
      // by one frame if only the most recent pair is quiet.
      if (quietStart && isQuiet(current, quietStart)) return bytes;
      quietStart = previous;
    } else {
      quietStart = undefined;
    }
    previous = current;
  }
  throw new Error(`${sceneId} did not settle after ${maxSamples} samples (${lastChange})`);
}
