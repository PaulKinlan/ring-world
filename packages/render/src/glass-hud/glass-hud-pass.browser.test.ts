import { emptyViewState, FRAME_UNIFORMS_BYTES } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
  tierForAdapter,
} from '../testing/software-adapter.ts';
import {
  GLASS_HUD_METAL3_BUDGET_MS,
  linearToSrgbChannel,
  relativeLuminance,
  srgbToLinearChannel,
  wcagContrastRatio,
} from './glass-hud.ts';
import { createGlassHudPass, type GlassHudPass } from './glass-hud-pass.ts';
import {
  buildWorkbenchHudPanels,
  paintGlassHudSampleCanvas,
  workbenchBackdropColor,
} from './workbench.ts';

const TEX_COPY_SRC = GPUTextureUsage.COPY_SRC;
const TEX_COPY_DST = GPUTextureUsage.COPY_DST;
const TEX_BINDING = GPUTextureUsage.TEXTURE_BINDING;
const TEX_RENDER = GPUTextureUsage.RENDER_ATTACHMENT;
const BUF_COPY_DST = GPUBufferUsage.COPY_DST;
const BUF_UNIFORM = GPUBufferUsage.UNIFORM;
const BUF_COPY_SRC = GPUBufferUsage.COPY_SRC;
const BUF_MAP_READ = GPUBufferUsage.MAP_READ;
const BUF_QUERY_RESOLVE = GPUBufferUsage.QUERY_RESOLVE;

function samplePixelRgba8(
  data: Uint8Array,
  bytesPerRow: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const off = y * bytesPerRow + x * 4;
  return [data[off] ?? 0, data[off + 1] ?? 0, data[off + 2] ?? 0, data[off + 3] ?? 0];
}

function srgbTupleToRelLum(rgb: readonly [number, number, number]): number {
  return relativeLuminance([
    srgbToLinearChannel(rgb[0] / 255),
    srgbToLinearChannel(rgb[1] / 255),
    srgbToLinearChannel(rgb[2] / 255),
  ]);
}

async function readbackRgba8(
  device: GPUDevice,
  tex: GPUTexture,
  width: number,
  height: number,
): Promise<{ readonly data: Uint8Array; readonly bytesPerRow: number }> {
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const buf = device.createBuffer({
    size: bytesPerRow * height,
    usage: 0x01 | BUF_COPY_DST, // MAP_READ | COPY_DST
  });
  try {
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow }, [width, height, 1]);
    device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const copy = new Uint8Array(buf.getMappedRange()).slice();
    buf.unmap();
    return { data: copy, bytesPerRow };
  } finally {
    buf.destroy();
  }
}

describe('GlassHudPass (WebGPU browser, Design 66, #5378)', () => {
  const cleanup: (() => void)[] = [];
  afterEach(() => {
    while (cleanup.length > 0) cleanup.pop()?.();
  });

  it('short-circuits with 0 draws when empty and enforces >= 4.5:1 WCAG contrast over blinding snow, day, and night backdrops', async () => {
    const gpu = await createGpu();
    cleanup.push(() => gpu.device.destroy());
    const { device } = gpu;
    device.pushErrorScope('validation');

    const W = 512;
    const H = 256;
    const ring = debugRing();

    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: BUF_UNIFORM | BUF_COPY_DST,
    });
    cleanup.push(() => frameUniforms.destroy());

    const writer = new FrameUniformWriter();
    const view = emptyViewState();
    view.timeS = 600;
    const uniformData = writer.write({
      view,
      ring,
      toCamera: new Float64Array([0, 0, 10]),
      width: W,
      height: H,
      frameIndex: 0,
      exposure: 1,
    });
    device.queue.writeBuffer(
      frameUniforms,
      0,
      uniformData.buffer,
      uniformData.byteOffset,
      FRAME_UNIFORMS_BYTES,
    );

    const hdrTex = device.createTexture({
      size: [W, H, 1],
      format: 'rgba16float',
      usage: TEX_RENDER | TEX_BINDING,
    });
    const outTex = device.createTexture({
      size: [W, H, 1],
      format: 'rgba8unorm',
      usage: TEX_RENDER | TEX_COPY_SRC,
    });
    cleanup.push(() => {
      hdrTex.destroy();
      outTex.destroy();
    });
    const hdrView = hdrTex.createView();
    const outView = outTex.createView();

    // Paint an HTML-like panel texture onto a 2D canvas with crisp white bar & transparent glass window.
    const canvas2d = document.createElement('canvas');
    canvas2d.width = 240;
    canvas2d.height = 96;
    const ctx2d = canvas2d.getContext('2d');
    expect(ctx2d).not.toBeNull();
    if (!ctx2d) return;
    paintGlassHudSampleCanvas(ctx2d, 'RING ALT', '128.4 km');
    // Solid white bar test target at y=60..72 inside the panel to measure exact text-to-glass contrast.
    ctx2d.fillStyle = '#f1f5f9';
    ctx2d.fillRect(24, 62, 192, 10);

    const panelTex = device.createTexture({
      size: [240, 96, 1],
      format: 'rgba8unorm',
      usage: TEX_BINDING | TEX_COPY_DST | TEX_RENDER,
    });
    cleanup.push(() => panelTex.destroy());
    device.queue.copyExternalImageToTexture({ source: canvas2d }, { texture: panelTex }, [240, 96]);

    const pass: GlassHudPass = createGlassHudPass();
    cleanup.push(() => pass.destroy());
    await pass.init(device, ring);

    const clearToBackdrop = (
      enc: GPUCommandEncoder,
      rgb: readonly [number, number, number],
    ): void => {
      const p0 = enc.beginRenderPass({
        colorAttachments: [
          {
            view: hdrView,
            loadOp: 'clear',
            clearValue: { r: rgb[0], g: rgb[1], b: rgb[2], a: 1 },
            storeOp: 'store',
          },
        ],
      });
      p0.end();
      const srgbBg = rgb.map((c) => {
        const aces = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
        return linearToSrgbChannel(Math.min(1, Math.max(0, aces)));
      });
      const p1 = enc.beginRenderPass({
        colorAttachments: [
          {
            view: outView,
            loadOp: 'clear',
            clearValue: { r: srgbBg[0] ?? 0, g: srgbBg[1] ?? 0, b: srgbBg[2] ?? 0, a: 1 },
            storeOp: 'store',
          },
        ],
      });
      p1.end();
    };

    // 1. 0-draw idle short-circuit leaves canvas exterior & interior completely untouched.
    {
      pass.setPanels([]);
      const enc = device.createCommandEncoder();
      clearToBackdrop(enc, workbenchBackdropColor('snow'));
      const drew = pass.encodeInto({
        encoder: enc,
        frameUniforms,
        outputView: outView,
        outputTexture: outTex,
        outputFormat: 'rgba8unorm',
        width: W,
        height: H,
        backdropView: hdrView,
        backdropTexture: hdrTex,
        isHdrBackdrop: true,
      });
      device.queue.submit([enc.finish()]);
      expect(drew).toBe(false);
      expect(pass.stats.drawCalls).toBe(0);
      expect(pass.stats.skipReason).toBe('empty');
    }

    // 2. Across snow, day, and night backdrops: exterior stays bright/untouched, interior frosted glass
    // adapts scrim alpha, and white HUD glyphs over interior glass preserve WCAG >= 4.5:1 contrast.
    pass.setPanels([
      {
        id: 'telemetry',
        rectPx: { x: 40, y: 40, width: 240, height: 96 },
        texture: panelTex,
        cornerRadiusPx: 14,
        premultipliedAlpha: true,
        srgbEncoded: true,
      },
    ]);

    for (const mode of ['snow', 'day', 'night'] as const) {
      const enc = device.createCommandEncoder();
      clearToBackdrop(enc, workbenchBackdropColor(mode));
      const drew = pass.encodeInto({
        encoder: enc,
        frameUniforms,
        outputView: outView,
        outputTexture: outTex,
        outputFormat: 'rgba8unorm',
        width: W,
        height: H,
        backdropView: hdrView,
        backdropTexture: hdrTex,
        isHdrBackdrop: true,
      });
      device.queue.submit([enc.finish()]);
      expect(drew).toBe(true);
      expect(pass.stats.drawCalls).toBe(1);

      const rb = await readbackRgba8(device, outTex, W, H);
      // Exterior pixel far outside panel (x=420, y=200)
      const ext = samplePixelRgba8(rb.data, rb.bytesPerRow, 420, 200);
      // Clear glass interior pixel inside panel (x=250, y=60 -> no text/bar drawn there)
      const glass = samplePixelRgba8(rb.data, rb.bytesPerRow, 250, 60);
      // Crisp light HUD bar pixel inside panel (panel origin 40,40 + bar at 24..216, 62..72 -> x=150, y=106)
      const fg = samplePixelRgba8(rb.data, rb.bytesPerRow, 150, 106);

      if (mode === 'snow') {
        expect(ext[0]).toBeGreaterThan(230);
        // Adaptive dark scrim knocks snow glare down dramatically behind HUD text.
        expect(glass[0]).toBeLessThan(120);
      } else if (mode === 'night') {
        expect(ext[0]).toBeLessThan(25);
      }

      const bgLum = srgbTupleToRelLum([glass[0], glass[1], glass[2]]);
      const fgLum = srgbTupleToRelLum([fg[0], fg[1], fg[2]]);
      const ratio = wcagContrastRatio(fgLum, bgLum);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }

    const err = await device.popErrorScope();
    expect(err).toBeNull();
  });

  it('meets <= 0.15 ms Apple Metal 3 GPU timestamp budget for 4 active frosted-glass HUD panels', async () => {
    const gpu = await createGpu();
    cleanup.push(() => gpu.device.destroy());
    const { device, adapter } = gpu;
    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const tier = tierForAdapter(adapter, {
      hardware: {
        laptop: { width: 1920, height: 1080, frames: 28 },
      },
      software: { width: 640, height: 360, frames: 4 },
    });

    device.pushErrorScope('validation');
    const W = tier.width;
    const H = tier.height;
    const ring = debugRing();

    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: BUF_UNIFORM | BUF_COPY_DST,
    });
    const writer = new FrameUniformWriter();
    const view = emptyViewState();
    view.timeS = 600;
    const uniformData = writer.write({
      view,
      ring,
      toCamera: new Float64Array([0, 0, 10]),
      width: W,
      height: H,
      frameIndex: 0,
      exposure: 1,
    });
    device.queue.writeBuffer(
      frameUniforms,
      0,
      uniformData.buffer,
      uniformData.byteOffset,
      FRAME_UNIFORMS_BYTES,
    );

    const hdrTex = device.createTexture({
      size: [W, H, 1],
      format: 'rgba16float',
      usage: TEX_RENDER | TEX_BINDING,
    });
    const outTex = device.createTexture({
      size: [W, H, 1],
      format: 'bgra8unorm',
      usage: TEX_RENDER | TEX_COPY_SRC,
    });
    const hdrView = hdrTex.createView();
    const outView = outTex.createView();

    const panelTextures: GPUTexture[] = [];
    for (let i = 0; i < 4; i++) {
      const c = document.createElement('canvas');
      c.width = 320;
      c.height = 96;
      const g2 = c.getContext('2d');
      if (g2) paintGlassHudSampleCanvas(g2, `PANEL ${i + 1}`, 'OPTICAL HUD');
      const t = device.createTexture({
        size: [320, 96, 1],
        format: 'rgba8unorm',
        usage: TEX_BINDING | TEX_COPY_DST | TEX_RENDER,
      });
      device.queue.copyExternalImageToTexture({ source: c }, { texture: t }, [320, 96]);
      panelTextures.push(t);
    }

    const pass = createGlassHudPass();
    await pass.init(device, ring);
    pass.setPanels(buildWorkbenchHudPanels(panelTextures, W, H, 0.08));

    const canTs = gpu.timestamps && device.features.has('timestamp-query');
    const querySet = canTs ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
    const resolveBuf = canTs
      ? device.createBuffer({ size: 16, usage: BUF_QUERY_RESOLVE | BUF_COPY_SRC })
      : null;
    const readBuf = canTs
      ? device.createBuffer({ size: 16, usage: BUF_MAP_READ | BUF_COPY_DST })
      : null;

    cleanup.push(() => {
      pass.destroy();
      for (const t of panelTextures) t.destroy();
      hdrTex.destroy();
      outTex.destroy();
      frameUniforms.destroy();
      querySet?.destroy();
      resolveBuf?.destroy();
      readBuf?.destroy();
    });

    // Pre-clear HDR & output once, then time warm passes.
    {
      const initEnc = device.createCommandEncoder();
      initEnc
        .beginRenderPass({
          colorAttachments: [
            {
              view: hdrView,
              loadOp: 'clear',
              clearValue: { r: 0.9, g: 1.0, b: 1.1, a: 1 },
              storeOp: 'store',
            },
          ],
        })
        .end();
      initEnc
        .beginRenderPass({
          colorAttachments: [
            {
              view: outView,
              loadOp: 'clear',
              clearValue: { r: 0.45, g: 0.55, b: 0.7, a: 1 },
              storeOp: 'store',
            },
          ],
        })
        .end();
      device.queue.submit([initEnc.finish()]);
    }

    const samplesMs: number[] = [];
    const warmup = isSoftware ? 1 : 6;
    for (let f = 0; f < tier.frames; f++) {
      const enc = device.createCommandEncoder();
      let injected = false;
      const timedEnc = new Proxy(enc, {
        get(target, prop) {
          if (prop === 'beginRenderPass') {
            return (desc: GPURenderPassDescriptor) => {
              if (querySet && !injected) {
                injected = true;
                return target.beginRenderPass({
                  ...desc,
                  timestampWrites: {
                    querySet,
                    beginningOfPassWriteIndex: 0,
                    endOfPassWriteIndex: 1,
                  },
                });
              }
              return target.beginRenderPass(desc);
            };
          }
          const v: unknown = Reflect.get(target, prop, target);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });

      const ok = pass.encodeInto({
        encoder: timedEnc,
        frameUniforms,
        outputView: outView,
        outputTexture: outTex,
        outputFormat: 'bgra8unorm',
        width: W,
        height: H,
        backdropView: hdrView,
        backdropTexture: hdrTex,
        isHdrBackdrop: true,
        phaseRad: f * 0.1,
      });
      expect(ok).toBe(true);
      expect(pass.stats.drawCalls).toBe(4);

      if (querySet && resolveBuf && readBuf && injected && f >= warmup) {
        enc.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
        enc.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
        device.queue.submit([enc.finish()]);
        await readBuf.mapAsync(GPUMapMode.READ);
        const ts = new BigUint64Array(readBuf.getMappedRange());
        const dtNs =
          ts[1] !== undefined && ts[0] !== undefined && ts[1] >= ts[0] ? ts[1] - ts[0] : 0n;
        readBuf.unmap();
        samplesMs.push(Number(dtNs) / 1e6);
      } else {
        device.queue.submit([enc.finish()]);
      }
    }

    await device.queue.onSubmittedWorkDone();

    if (samplesMs.length > 0) {
      samplesMs.sort((a, b) => a - b);
      const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
      const p95 =
        samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
      console.log(
        `[glass-hud] ${W}x${H} (panels=4, sw=${isSoftware}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (budget=${GLASS_HUD_METAL3_BUDGET_MS} ms, n=${samplesMs.length})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.glass-hud',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: GLASS_HUD_METAL3_BUDGET_MS,
        software: isSoftware,
        sampleCount: samplesMs.length,
      });
    }

    const err = await device.popErrorScope();
    expect(err?.message ?? null).toBeNull();
  });
});
