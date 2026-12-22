import { expect, it } from 'vitest';
import { makePath } from './gpu.ts';

it('opens the tunnel in both depth prepasses and restores the rock after undo', async (ctx) => {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return ctx.skip();
  // Baseline feature set: no timestamp queries or exotic storage formats required.
  const device = await adapter.requestDevice();
  try {
    device.pushErrorScope('validation');
    for (const path of ['mesh', 'splat'] as const) {
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 90;
      const read = document.createElement('canvas').getContext('2d');
      if (!read) throw Error('Canvas readback unavailable');
      const renderer = makePath(device, canvas, path);
      const centre = [];
      for (const cut of [false, true, false]) {
        const submitted = renderer.draw({ cut, view: 'near', pan: 0, step: 1, mode: 1 });
        // Snapshot before yielding to presentation (canvas texture expiry).
        read.drawImage(canvas, 0, 0);
        centre.push(read.getImageData(80, 45, 1, 1).data[0] ?? 0);
        expect((await submitted).gpu).toEqual([]);
      }
      expect(centre[2]).toBe(centre[0]);
      expect(centre[1]).toBeLessThan(centre[0] ?? 0);
    }
    expect(await device.popErrorScope()).toBeNull();
  } finally {
    device.destroy();
  }
});
