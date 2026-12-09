// Writes the PR screenshots (one shape, four conditions x three provinces, two cultures) into
// __screenshots__/. Off by default; run with:
//   VITE_MODEL_MATERIAL_SHOTS=1 pnpm vitest run --project chromium-isolated src/models/material/screenshots
import { expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { createGpu } from '../../device/device.ts';
import { createModelMaterialPreview } from './preview.ts';

const enabled = !!import.meta.env.VITE_MODEL_MATERIAL_SHOTS;

it.runIf(enabled)(
  'writes condition x province screenshots',
  async () => {
    const { device } = await createGpu();
    const p = await createModelMaterialPreview(device);
    const conds = ['pristine', 'weathered', 'failing', 'wrecked'] as const;
    const provs = ['banded-reach', 'redwold', 'blue-shelf'];
    for (const shape of ['tower', 'sphere'] as const) {
      for (const cultureSeed of [7, 31]) {
        const W = 300;
        const H = 340;
        const top = 28;
        const left = 110;
        const c = new OffscreenCanvas(left + W * 4, top + H * 3);
        const g = c.getContext('2d');
        expect(g).toBeTruthy();
        if (!g) return;
        g.fillStyle = '#111';
        g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = '#eee';
        g.font = '16px sans-serif';
        conds.forEach((k, i) => {
          g.fillText(k, left + i * W + 10, 20);
        });
        for (let r = 0; r < provs.length; r++) {
          g.fillText(provs[r] ?? '', 6, top + r * H + H / 2);
          for (let i = 0; i < conds.length; i++) {
            const px = await p.render(
              { cultureSeed, condition: conds[i] ?? 'pristine', province: provs[r] },
              { shape, width: W, height: H, tintSeed: 0.5 },
            );
            g.putImageData(
              new ImageData(new Uint8ClampedArray(px), W, H),
              left + i * W,
              top + r * H,
            );
          }
        }
        const buf = new Uint8Array(
          await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer(),
        );
        let s = '';
        for (let i = 0; i < buf.length; i++) s += String.fromCharCode(buf[i] ?? 0);
        await commands.writeFile(
          `./src/models/material/__screenshots__/${shape}-culture-${cultureSeed}.png`,
          btoa(s),
          {
            encoding: 'base64',
          },
        );
      }
    }
    p.destroy();
    device.destroy();
  },
  300_000,
);
