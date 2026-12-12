// Chromium test for the season preview on real passes (#4949): the two tests the task names,
// at the pixel level. Sky, terrain, atmosphere, pollen motes and rain or snow are drawn.
import { afterEach, describe, expect, it } from 'vitest';
import { canPresent, captureFrame } from '../frame/testing.ts';
import { mountSeasonPreviewWorkbench, type SeasonPreviewWorkbenchHandle } from './workbench.ts';

function differingPixels(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++;
  }
  return n;
}

describe('season preview on the real passes', () => {
  let handle: SeasonPreviewWorkbenchHandle | null = null;
  afterEach(() => {
    handle?.destroy();
    handle = null;
  });

  it('show(today, today, 0) is the normal frame; another day differs; leaving restores it', async () => {
    if (!(await canPresent())) return;
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    document.body.append(canvas);
    const today = 45; // a keyframe day at 24 keyframes (every 15 days)
    handle = await mountSeasonPreviewWorkbench({ canvas, today, autoPlay: false });
    expect(handle.fatal).toBe('');
    const h = handle;

    // Time stands still (dt 0), so the only thing that can change the picture is the preview.
    h.stepFrames(4, 1 / 60);
    await h.waitForPendingPipelines();
    h.stepFrames(1, 0);
    const normal = await captureFrame(h.renderer);

    h.setDay(today);
    h.stepFrames(2, 0);
    expect(h.preview.active).toBe(true);
    const sameDay = await captureFrame(h.renderer);
    expect(differingPixels(normal.rgba, sameDay.rgba)).toBe(0);

    h.setDay(300); // deep winter: snow instead of spring rain
    h.stepFrames(2, 0);
    const winter = await captureFrame(h.renderer);
    expect(differingPixels(normal.rgba, winter.rgba)).toBeGreaterThan(50);

    h.leave();
    await h.waitForPendingPipelines();
    h.stepFrames(1, 0);
    expect(h.preview.active).toBe(false);
    const after = await captureFrame(h.renderer);
    expect(differingPixels(normal.rgba, after.rgba)).toBe(0);
    canvas.remove();
  });
});
