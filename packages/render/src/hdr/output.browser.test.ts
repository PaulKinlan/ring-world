// render-hdr-output (#4892), on a real (or software) WebGPU device: the encoding shader
// matches its CPU reference, the standard path clips at white, and the canvas can be
// switched between ranges ten times without a device error.
import { describe, expect, it } from 'vitest';
import { CanvasOutput } from '../frame/output.ts';
import { canPresent } from '../frame/testing.ts';
import { encodeCanvas, encodeExtended } from './encode.ts';
import { HdrTestPattern, PATTERN_WEDGE_STEPS, testPatternLinear } from './test-pattern.ts';

const W = 140;
const H = 20;

function halfToFloat(h: number): number {
  const s = (h & 0x8000) !== 0 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f !== 0 ? Number.NaN : s * Number.POSITIVE_INFINITY;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

async function device(): Promise<GPUDevice> {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('no adapter');
  return adapter.requestDevice();
}

async function render(
  dev: GPUDevice,
  format: 'rgba16float' | 'rgba8unorm',
  range: 'standard' | 'extended',
): Promise<(x: number, y: number) => [number, number, number]> {
  const texture = dev.createTexture({
    size: { width: W, height: H },
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const pattern = new HdrTestPattern(dev);
  const enc = dev.createCommandEncoder();
  pattern.draw(enc, texture.createView(), format, range);
  const bpp = format === 'rgba16float' ? 8 : 4;
  const bytesPerRow = Math.ceil((W * bpp) / 256) * 256;
  const buffer = dev.createBuffer({
    size: bytesPerRow * H,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  enc.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, { width: W, height: H });
  dev.queue.submit([enc.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const data = buffer.getMappedRange().slice(0);
  buffer.unmap();
  buffer.destroy();
  texture.destroy();
  if (format === 'rgba16float') {
    const px = new Uint16Array(data);
    return (x, y) => {
      const o = (y * bytesPerRow) / 2 + x * 4;
      return [halfToFloat(px[o] ?? 0), halfToFloat(px[o + 1] ?? 0), halfToFloat(px[o + 2] ?? 0)];
    };
  }
  const px = new Uint8Array(data);
  return (x, y) => {
    const o = y * bytesPerRow + x * 4;
    return [px[o] ?? 0, px[o + 1] ?? 0, px[o + 2] ?? 0];
  };
}

describe('extended canvas encoding on the GPU', () => {
  it('matches the CPU reference across the ramp, the patches and the wedge', async () => {
    const dev = await device();
    try {
      dev.pushErrorScope('validation');
      const at = await render(dev, 'rgba16float', 'extended');
      expect(await dev.popErrorScope()).toBeNull();
      let checked = 0;
      for (const y of [2, 7, 10, 16]) {
        for (let x = 0; x < W; x++) {
          const u = (x + 0.5) / W;
          const v = (y + 0.5) / H;
          // Skip pixels that straddle a patch or wedge edge.
          const cell = v < 0.3 ? 0.5 : v < 0.6 ? (u * 6) % 1 : (u * 7) % 1;
          if (cell < 0.12 || cell > 0.88) continue;
          const want = encodeCanvas(testPatternLinear(u, v));
          const got = at(x, y);
          for (let c = 0; c < 3; c++) {
            expect(got[c], `x=${x} y=${y} c=${c}`).toBeCloseTo(want[c] as number, 2);
          }
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(300);
      // The top of the wedge really is above 1 in the texture: 4 times white encodes to 1.82.
      const top = at(Math.floor(W * (6.5 / 7)), 16)[0];
      expect(top).toBeCloseTo(encodeExtended(4), 2);
      expect(top).toBeGreaterThan(1.8);
    } finally {
      dev.destroy();
    }
  });

  it('clips at white on a standard target: every wedge step is the same white', async () => {
    const dev = await device();
    try {
      const at = await render(dev, 'rgba8unorm', 'standard');
      PATTERN_WEDGE_STEPS.forEach((_, i) => {
        expect(at(Math.floor(W * ((i + 0.5) / 7)), 16)).toEqual([255, 255, 255]);
      });
      // Mid grey on the ramp: 0.5 linear is 188 in sRGB.
      const x = Math.floor(W * 0.125);
      const u = (x + 0.5) / W;
      expect(at(x, 2)[0]).toBeCloseTo(Math.round(encodeExtended(u * 4) * 255), -0.5);
    } finally {
      dev.destroy();
    }
  });
});

describe('live switch between standard and extended', () => {
  it('toggles ten times with no device error and builds one pipeline per range', async () => {
    if (!(await canPresent())) {
      console.log('[hdr] canvas present is not available here: live switch test skipped');
      return;
    }
    const dev = await device();
    const errors: string[] = [];
    let lost = false;
    dev.addEventListener('uncapturederror', (e) => {
      errors.push((e as GPUUncapturedErrorEvent).error.message);
    });
    void dev.lost.then((info) => {
      if (info.reason !== 'destroyed') lost = true;
    });
    try {
      const canvas = new OffscreenCanvas(64, 32);
      const out = new CanvasOutput(
        canvas,
        dev,
        navigator.gpu.getPreferredCanvasFormat(),
        false,
        'standard',
      );
      const pattern = new HdrTestPattern(dev);
      const standardFormat = out.format;
      const seen = new Set<string>();
      for (let i = 0; i < 10; i++) {
        const want = i % 2 === 0 ? 'extended' : 'standard';
        out.setOutputRange(want);
        // Either the browser kept extended or it fell back; the format always agrees.
        expect(out.format).toBe(out.effectiveRange === 'extended' ? 'rgba16float' : standardFormat);
        if (want === 'standard') expect(out.effectiveRange).toBe('standard');
        const texture = out.current();
        expect(texture.format).toBe(out.format);
        const enc = dev.createCommandEncoder();
        pattern.draw(enc, texture.createView(), out.format, out.effectiveRange);
        dev.queue.submit([enc.finish()]);
        await dev.queue.onSubmittedWorkDone();
        seen.add(out.effectiveRange);
      }
      console.log(`[hdr] live switch: ranges seen ${[...seen].join(', ')}`);
      expect(errors).toEqual([]);
      expect(lost).toBe(false);
      // Only the final pipeline is rebuilt, and only once per range.
      expect(pattern.pipelineCount).toBe(seen.size);
      out.destroy();
    } finally {
      dev.destroy();
    }
  });
});
