import { describe, expect, it, vi } from 'vitest';
import { encodePng } from './png.ts';
import { captureSettledShot } from './settled-shot.ts';

function frame(value: number): Uint8Array {
  return encodePng({
    width: 2,
    height: 1,
    data: Uint8Array.of(value, value, value, 255, 200, 200, 200, 255),
  });
}

const pause = async () => {};

describe('post-terrain cloud settle (#6373)', () => {
  it('resets the steady streak after late pass changes and returns the last real screenshot', async () => {
    const last = frame(95);
    const frames = [frame(25), frame(26), frame(93), frame(94), last];
    const shot = vi.fn(async () => frames.shift() ?? frame(0));
    expect(await captureSettledShot('ref-high-day', true, shot, pause)).toBe(last);
    expect(shot).toHaveBeenCalledTimes(5);
  });

  it('bounds sampling even if the image never settles', async () => {
    let n = 0;
    const shot = async () => frame(++n % 2 ? 25 : 100);
    await expect(captureSettledShot('ref-high-day', true, shot, pause)).rejects.toThrow(/settle/);
    expect(n).toBeLessThanOrEqual(10);
  });

  it('keeps other references and software adapters single-shot', async () => {
    const shot = vi.fn(async () => frame(25));
    await captureSettledShot('ref-first-light', true, shot, pause);
    await captureSettledShot('ref-high-day', false, shot, pause);
    expect(shot).toHaveBeenCalledTimes(2);
  });
});
