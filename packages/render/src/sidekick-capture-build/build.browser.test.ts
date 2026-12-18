import { measureBudget } from '@arcward/perfkit';
import { expect, it } from 'vitest';
import { buildBuildingBatchFromItems } from '../building/batch.ts';
import { createBuildingPass, flag } from '../building/pass.ts';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { encodeRgbaToWebp } from '../sidekick-capture/index.ts';
import { createBuildCapture } from './index.ts';

it('renders the build off camera in both WebPs without moving the player', async (t) => {
  if (!navigator.gpu) return t.skip();
  const ring = debugRing();
  const view = new FakeView();
  view.set({ s: 200, h: 10, yaw: 0 }, true);
  const flags = new Set(['sidekick', 'sidekick-build', flag]);
  const pass = createBuildingPass();
  const renderer = new Renderer({
    size: { width: 640, height: 360 },
    flags,
    view,
    quality: 'high',
    passes: [{ id: 'building', module: { default: () => pass, flag } }],
  });
  const parts = [
    { kind: 'stone-wall', ts0: 0, s: 110, u: 0, h: 1, radius: 2, yawRad: 0 },
    { kind: 'roof-slate', ts0: 0, s: 110, u: 0, h: 3, radius: 2, yawRad: 0 },
  ] as const;
  try {
    renderer.setRing(ring);
    await renderer.start();
    await renderer.whenPassesSettled();
    pass.setBuildingBatch(buildBuildingBatchFromItems('debug-ring', [...parts]));
    renderer.frame();
    const player = { ...renderer.view };
    for (const quality of ['low', 'high'] as const) {
      const samples: number[] = [];
      // Time dispatch only: do not charge GPU queue or async codec waits to the worker.
      async function dispatch<T>(fn: () => Promise<T>, encode: boolean) {
        let pending!: Promise<T>;
        const budget = await measureBudget(
          () => {
            pending = fn();
          },
          { warmups: 0, rounds: 1 },
        );
        samples.push(budget.ms + (encode ? (samples.pop() ?? 0) : 0));
        return pending;
      }
      const capture = createBuildCapture({
        flags,
        quality,
        scene: () => ({
          buildEnabled: flags.has('sidekick-build'),
          solo: true,
          pathname: '/',
          aspect: 640 / 360,
          circumferenceM: ring.circumferenceM,
          view,
          input: null,
        }),
        renderer: {
          view: renderer.view,
          setSnapshots: renderer.setSnapshots.bind(renderer),
          captureOneShot(opts, guard) {
            return dispatch(() => renderer.captureOneShot(opts, guard), false);
          },
        },
        encodeWebp: (...args) => dispatch(() => encodeRgbaToWebp(...args), true),
      });
      const take = () => capture({ phase: 'checking', partsPlaced: 2 }, parts);
      await take(); // warm the capture targets and pipelines
      samples.length = 0;
      const pair = await take();
      expect(pass.stats.lastVisibleCount).toBe(2);
      expect(renderer.view).toEqual(player);
      renderer.frame();
      expect(renderer.view).toEqual(player);
      const pixels: Uint8ClampedArray[] = [];
      for (const { reply } of pair) {
        const bitmap = await createImageBitmap(new Blob([reply.webp], { type: 'image/webp' }));
        expect(bitmap.width).toBe(quality === 'low' ? 256 : 512);
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        if (!ctx) throw new Error('No decoder canvas');
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const { width, height } = ctx.canvas;
        const data = ctx.getImageData(0, 0, width, height).data;
        const center = ctx.getImageData(width / 4, height / 4, width / 2, height / 2).data;
        expect(center.some((v, i) => i % 4 !== 3 && Math.abs(v - (data[i % 4] ?? 0)) > 10)).toBe(
          true,
        );
        pixels.push(data);
      }
      expect(pixels[0]?.some((v, i) => v !== pixels[1]?.[i])).toBe(true);
      console.log(
        `[build capture ${quality}] synchronous draw + WebP dispatch ms ${samples.join(', ')}; elapsed ms ${pair.map((p) => p.metrics.totalMs).join(', ')}`,
      );
      // 4 ms synchronous render worker budget per capture; 10x on shared runners.
      expect(Math.max(...samples)).toBeLessThan(40);
    }
  } finally {
    renderer.destroy();
  }
});
