// render-hdr-output (#4892): the renderer switches its canvas between ranges at a frame
// boundary, only when a post pass can write the extended encoding, and captures stay
// standard. Uses a stand-in post pass that draws the HDR test pattern.
import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { canPresent } from '../frame/testing.ts';
import { HdrTestPattern } from './test-pattern.ts';

const formatsSeen: string[] = [];

function patternPostPass(): PassEntry {
  let pattern: HdrTestPattern | null = null;
  const pass: RenderPass = {
    name: 'test-hdr-post',
    order: PASS_ORDER.post,
    async init(device) {
      pattern = new HdrTestPattern(device);
    },
    setRing() {},
    encode(ctx) {
      const c = ctx as HifiFrameContext;
      if (!pattern || !c.outputView || !c.outputFormat) return;
      formatsSeen.push(c.outputFormat);
      pattern.draw(
        ctx.encoder,
        c.outputView,
        c.outputFormat,
        c.outputFormat === 'rgba16float' ? 'extended' : 'standard',
      );
    },
    destroy() {},
  };
  return { id: 'test-hdr-post', module: { default: () => pass } };
}

// A counted frame timestamp: raw `performance.now` is banned in tests (#1039, #5084).
let settleFrame = 0;

async function settle(r: Renderer, frames = 3): Promise<void> {
  for (let i = 0; i < frames; i++) {
    settleFrame += 1;
    r.frame(settleFrame * (1000 / 60));
    await r.device?.queue.onSubmittedWorkDone();
  }
}

describe('Renderer output range (42-hdr-sky)', () => {
  const renderers: Renderer[] = [];
  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
    formatsSeen.length = 0;
  });

  it('switches a canvas ten times with no GPU error, and captures stay standard', async () => {
    if (!(await canPresent())) {
      console.log('[hdr] canvas present is not available here: renderer switch test skipped');
      return;
    }
    const canvas = new OffscreenCanvas(96, 54);
    const r = new Renderer({
      canvas,
      passes: [patternPostPass()],
      flags: new Set(),
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(debugRing());
    r.resize(96, 54, 1);
    await r.start();
    const device = r.device as GPUDevice;
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => {
      errors.push((e as GPUUncapturedErrorEvent).error.message);
    });
    await settle(r);
    expect(r.outputRange).toBe('standard');
    const standardFormat = r.format;
    expect(standardFormat).not.toBe('rgba16float');

    const ranges = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const want = i % 2 === 0 ? 'extended' : 'standard';
      r.setOutputRange(want);
      // Nothing changes until the next frame starts.
      expect(r.requestedOutputRange).toBe(want);
      await settle(r, 2);
      if (want === 'standard') expect(r.outputRange).toBe('standard');
      expect(r.format).toBe(r.outputRange === 'extended' ? 'rgba16float' : standardFormat);
      // The post pass was handed the format the canvas really has.
      expect(formatsSeen.at(-1)).toBe(r.format);
      ranges.add(r.outputRange);
    }
    console.log(`[hdr] renderer switch: ranges seen ${[...ranges].join(', ')}`);

    // A capture taken while the canvas is extended is still the standard 8-bit picture.
    r.setOutputRange('extended');
    await settle(r, 2);
    formatsSeen.length = 0;
    const shot = await r.captureOneShot({ scale: 1 });
    expect(shot.rgba.byteLength).toBe(96 * 54 * 4);
    expect(formatsSeen).toEqual([standardFormat]);
    // Bottom band of the pattern is the wedge: clipped to plain white in a standard capture.
    const px = (Math.floor(54 * 0.8) * 96 + 48) * 4;
    expect([shot.rgba[px], shot.rgba[px + 1], shot.rgba[px + 2]]).toEqual([255, 255, 255]);
    // And the canvas carries on in the range it had.
    await settle(r, 2);
    expect(r.format).toBe(r.outputRange === 'extended' ? 'rgba16float' : standardFormat);
    expect(errors).toEqual([]);
  });

  it('stays standard when there is no post pass to write the extended encoding', async () => {
    if (!(await canPresent())) return;
    const canvas = new OffscreenCanvas(64, 36);
    const r = new Renderer({
      canvas,
      passes: [],
      flags: new Set(),
      quality: 'high',
      outputRange: 'extended',
    });
    renderers.push(r);
    r.setRing(debugRing());
    r.resize(64, 36, 1);
    await r.start();
    await settle(r);
    expect(r.requestedOutputRange).toBe('extended');
    expect(r.outputRange).toBe('standard');
    expect(r.format).not.toBe('rgba16float');
  });

  it('a texture output is always standard, whatever is asked', async () => {
    const r = new Renderer({
      size: { width: 64, height: 36 },
      passes: [patternPostPass()],
      flags: new Set(),
      quality: 'high',
      outputRange: 'extended',
    });
    renderers.push(r);
    r.setRing(debugRing());
    await r.start();
    await settle(r);
    expect(r.outputRange).toBe('standard');
    expect(r.format).toBe('rgba8unorm');
    expect(formatsSeen.every((f) => f === 'rgba8unorm')).toBe(true);
  });
});
