import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { compareRgba, decodePng, encodePng } from './png.ts';
import { captureSettledShot, resetVisualPage } from './settled-shot.ts';

function frame(value: number): Uint8Array {
  return encodePng({
    width: 2,
    height: 1,
    data: Uint8Array.of(value, value, value, 255, 200, 200, 200, 255),
  });
}

const pause = async () => {};

describe('post-terrain cloud settle (#6373)', () => {
  it.each([
    ['ref-under-the-plate', 2175, 1, 3],
    ['ref-high-day', 8750, 3, 7],
    // A quiet plateau can span the entire four-shot window (#6730).
    ['ref-high-day', 5541, 4, 6],
    ['ref-high-day', 7367, 6, 4],
    // The former earliest finish could still be a preliminary plateau (#6774).
    ['ref-high-day', 9045, 7, 4],
    ['ref-high-day', 9045, 9, 4],
  ] as const)(
    'waits past a late transition on %s (%i pixels)',
    async (id, pixels, early, stable) => {
      const data = new Uint8Array(320 * 180 * 4).fill(255);
      const png = () => encodePng({ width: 320, height: 180, data });
      const before = png();
      for (let i = 0; i < pixels; i++) data[i * 4] = 175;
      const after = png();
      let calls = 0;
      const shot = async () => (++calls <= early ? before : after);
      expect(await captureSettledShot(id, true, shot, pause)).toBe(after);
      expect(calls).toBe(early + stable);
    },
  );

  it('does not mistake slow exposure adaptation for a settled high day (#6842)', async () => {
    // Model the slow 3 s exposure time constant over the reported 8,809 pixels.
    // At 3 s the residual is 18 levels, but the last 900 ms change by only 7.
    let elapsedMs = 0;
    const image = (delta: number) => {
      const data = new Uint8Array(320 * 180 * 4).fill(255);
      data.fill(200 - delta, 0, 8809 * 4);
      for (let i = 3; i < 8809 * 4; i += 4) data[i] = 255;
      return { width: 320, height: 180, data };
    };
    const result = await captureSettledShot(
      'ref-high-day',
      true,
      async () => encodePng(image(Math.round(50 * Math.exp(-elapsedMs / 3000)))),
      async (ms) => {
        elapsedMs += ms;
      },
    );
    expect(compareRgba(decodePng(result), image(0)).diffRatio).toBe(0);
  });

  it('resets the steady streak after late pass changes and returns the last real screenshot', async () => {
    const last = frame(95);
    // A broad shift of 10/channel is below the per-pixel threshold of 16.
    const frames = [...[82, 82, 82, 82, 82, 83, 93, 94, 94].map(frame), last];
    const shot = vi.fn(async () => frames.shift() ?? frame(0));
    expect(await captureSettledShot('ref-high-day', true, shot, pause)).toBe(last);
    expect(shot).toHaveBeenCalledTimes(10);
  });

  it('also detects local changes with a small frame-wide mean', async () => {
    const local = (value: number) => {
      const data = new Uint8Array(40).fill(255);
      data[0] = value;
      return encodePng({ width: 10, height: 1, data });
    };
    const frames = [...Array<number>(7).fill(0), 30, 30, 30, 30].map(local);
    const shot = vi.fn(async () => frames.shift() ?? local(0));
    await captureSettledShot('ref-high-day', true, shot, pause);
    expect(shot).toHaveBeenCalledTimes(11);
  });

  it('rejects cumulative 5.36% drift across two individually quiet intervals (#6441)', async () => {
    // 3,088 of 57,600 pixels change by 12 per sample: below the 16-channel
    // cutoff each time, but 24 across a three-frame window.
    const sample = (value: number) => {
      const data = new Uint8Array(320 * 180 * 4).fill(255);
      for (let i = 0; i < 3088; i++) data[i * 4] = value;
      return encodePng({ width: 320, height: 180, data });
    };
    const last = sample(136);
    const frames = [...[...Array<number>(7).fill(100), 112, 124, 136, 136].map(sample), last];
    const shot = vi.fn(async () => frames.shift() ?? last);
    expect(await captureSettledShot('ref-high-day', true, shot, pause)).toBe(last);
    expect(shot).toHaveBeenCalledTimes(12);
  });

  it('fails rather than falling back to a quiet preliminary shot after late instability', async () => {
    let n = 0;
    const shot = async () => frame(++n <= 9 || n % 2 ? 25 : 100);
    await expect(captureSettledShot('ref-high-day', true, shot, pause)).rejects.toThrow(
      /did not settle after 13 samples/,
    );
    expect(n).toBe(13);
  });

  it('does not extend for a plateau that ended before the original acceptance window', async () => {
    let n = 0;
    const shot = async () => frame(++n <= 6 || n % 2 === 0 ? 25 : 100);
    await expect(captureSettledShot('ref-high-day', true, shot, pause)).rejects.toThrow(
      /did not settle after 10 samples/,
    );
    expect(n).toBe(10);
  });

  it('bounds sampling even if the image never settles', async () => {
    let n = 0;
    const shot = async () => frame(++n % 2 ? 25 : 100);
    await expect(captureSettledShot('ref-high-day', true, shot, pause)).rejects.toThrow(/settle/);
    expect(n).toBeLessThanOrEqual(10);
  });

  it('keeps other references including ref-into-the-ground and software adapters single-shot (#6591)', async () => {
    const shot = vi.fn(async () => frame(25));
    await captureSettledShot('ref-first-light', true, shot, pause);
    await captureSettledShot('ref-into-the-ground', true, shot, pause);
    await captureSettledShot('ref-high-day', false, shot, pause);
    await captureSettledShot('ref-under-the-plate', false, shot, pause);
    expect(shot).toHaveBeenCalledTimes(4);
  });

  it('resets pooled pages cleanly via about:blank and tolerates closed-page errors (#6591)', async () => {
    const okGoto = vi.fn(async () => null);
    await resetVisualPage({ goto: okGoto } as unknown as Page);
    expect(okGoto).toHaveBeenCalledWith('about:blank', {
      waitUntil: 'domcontentloaded',
      timeout: 10_000,
    });

    const failingGoto = vi.fn(async () => {
      throw new Error('Target closed');
    });
    await expect(
      resetVisualPage({ goto: failingGoto } as unknown as Page),
    ).resolves.toBeUndefined();
  });
});
