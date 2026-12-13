// Real WebGPU Chromium browser test for per-plan sidekick capture (#4871).
// Verifies pre-draw exclusion of other players' builds, markings, cairns, and avatars on real
// GPU output, RIFF/WEBP encoding & pixel decode, restoration of normal frames, tier-stepped
// 256/384/512 px sizing, and real per-tier latency & byte measurements.
import { PROTOCOL_VERSION, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import {
  createSidekickCaptureHandler,
  isValidWebpBytes,
  SIDEKICK_HIDDEN_CATEGORIES,
  type SidekickAuthoredCategory,
  type SidekickVisibilityGuard,
} from './index.ts';

interface AuthoredQuadState {
  hideOthers: boolean;
}

const RECT_WGSL = /* wgsl */ `
struct RectUniform {
  bounds: vec4f, // xMin, yMin, xMax, yMax in NDC [-1, 1]
  color: vec4f,
};
@group(0) @binding(0) var<uniform> u: RectUniform;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4f {
  let x = select(u.bounds.x, u.bounds.z, (vid == 1u) || (vid == 2u) || (vid == 5u));
  let y = select(u.bounds.y, u.bounds.w, (vid == 2u) || (vid == 4u) || (vid == 5u));
  return vec4f(x, y, 0.5, 1.0);
}

@fragment
fn fs() -> @location(0) vec4f {
  return u.color;
}
`;

/**
 * Draws a distinct colored quad in the left half (own authored) or right half (other player)
 * for one of the four authored categories (`builds`, `markings`, `cairns`, `avatars`).
 */
function authoredCategoryPass(
  category: SidekickAuthoredCategory,
  rowIndex: number,
  state: AuthoredQuadState,
): PassEntry {
  let pipeline: GPURenderPipeline | null = null;
  let ownBuf: GPUBuffer | null = null;
  let otherBuf: GPUBuffer | null = null;
  let ownBg: GPUBindGroup | null = null;
  let otherBg: GPUBindGroup | null = null;

  // Vertical band for this category row in NDC [-1, 1].
  const y0 = 1 - (rowIndex + 1) * 0.5;
  const y1 = 1 - rowIndex * 0.5;

  const pass: RenderPass = {
    name: `test-authored-${category}`,
    order: 200 + rowIndex,
    async init(device) {
      const mod = device.createShaderModule({ code: RECT_WGSL });
      const createdPipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list' },
      });
      pipeline = createdPipeline;
      const layout = createdPipeline.getBindGroupLayout(0);
      const makeBox = (
        bounds: [number, number, number, number],
        color: [number, number, number, number],
      ) => {
        const data = new Float32Array([...bounds, ...color]);
        const buf = device.createBuffer({
          size: data.byteLength,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(buf, 0, data);
        const bg = device.createBindGroup({
          layout,
          entries: [{ binding: 0, resource: { buffer: buf } }],
        });
        return { buf, bg };
      };
      // Left half: own content (bright green); Right half: other player's content (bright red).
      const own = makeBox([-0.9, y0 + 0.05, -0.1, y1 - 0.05], [0.05, 0.9, 0.1, 1]);
      const other = makeBox([0.1, y0 + 0.05, 0.9, y1 - 0.05], [0.95, 0.05, 0.05, 1]);
      ownBuf = own.buf;
      ownBg = own.bg;
      otherBuf = other.buf;
      otherBg = other.bg;
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline || !ownBg || !otherBg) return;
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
      });
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, ownBg);
      rp.draw(6);
      if (!state.hideOthers) {
        rp.setBindGroup(0, otherBg);
        rp.draw(6);
      }
      rp.end();
    },
    destroy() {
      ownBuf?.destroy();
      otherBuf?.destroy();
      pipeline = null;
      ownBg = null;
      otherBg = null;
    },
  };

  return { id: `test-authored-${category}`, module: { default: () => pass } };
}

function darkBackdropPass(): PassEntry {
  const pass: RenderPass = {
    name: 'test-dark-backdrop',
    order: 100,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r: 0.02, g: 0.02, b: 0.08, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      rp.end();
    },
    destroy() {},
  };
  return { id: 'test-dark-backdrop', module: { default: () => pass } };
}

async function decodeWebpPixels(webp: ArrayBuffer): Promise<{
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}> {
  const blob = new Blob([webp], { type: 'image/webp' });
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('missing 2D context');
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: bitmap.width, height: bitmap.height, data: img.data };
  } finally {
    bitmap.close();
  }
}

function samplePixel(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  normX: number,
  normY: number,
): [number, number, number] {
  const x = Math.min(width - 1, Math.max(0, Math.floor(normX * width)));
  const y = Math.min(height - 1, Math.max(0, Math.floor(normY * height)));
  const off = (y * width + x) * 4;
  return [data[off] ?? 0, data[off + 1] ?? 0, data[off + 2] ?? 0];
}

describe('sidekick-capture real WebGPU pre-draw hiding & tier WebP (#4871)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('hides all four other-player authored categories before draw, preserves own content, and restores normal frames', async () => {
    const state: AuthoredQuadState = { hideOthers: false };
    const passes: PassEntry[] = [
      darkBackdropPass(),
      ...SIDEKICK_HIDDEN_CATEGORIES.map((cat, idx) => authoredCategoryPass(cat, idx, state)),
    ];
    const r = new Renderer({
      size: { width: 640, height: 360 },
      passes,
      flags: new Set(['sidekick']),
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(debugRing());
    await r.start();

    const guard: SidekickVisibilityGuard = {
      coveredCategories: SIDEKICK_HIDDEN_CATEGORIES,
      hideOthers() {
        const prev = state.hideOthers;
        state.hideOthers = true;
        return () => {
          state.hideOthers = prev;
        };
      },
    };
    const handler = createSidekickCaptureHandler({
      flags: new Set(['sidekick']),
      quality: 'high',
      preset: 'high',
      captureOneShot: (opts) => r.captureOneShot(opts),
      visibilityGuard: guard,
    });

    // 1. Unfiltered capture (`hideAuthoredBy: 'none'`) shows BOTH own (left, green) and others (right, red) in all 4 rows.
    const unfiltered = await handler.handle({
      v: PROTOCOL_VERSION,
      type: 'captureForSidekick',
      id: 1,
      maxDim: 512,
      hideAuthoredBy: 'none',
    });
    expect(isValidWebpBytes(unfiltered.reply.webp)).toBe(true);
    const unDecoded = await decodeWebpPixels(unfiltered.reply.webp);
    expect(unDecoded.width).toBe(512);
    expect(unDecoded.height).toBe(288);
    for (let row = 0; row < 4; row += 1) {
      const ny = (row + 0.5) / 4;
      const ownPx = samplePixel(unDecoded.data, unDecoded.width, unDecoded.height, 0.25, ny);
      const otherPx = samplePixel(unDecoded.data, unDecoded.width, unDecoded.height, 0.75, ny);
      expect(ownPx[1]).toBeGreaterThan(150);
      expect(otherPx[0]).toBeGreaterThan(150);
    }

    // 2. Filtered capture (`hideAuthoredBy: 'others'`) eliminates all 4 other-player rows while keeping own content.
    const filtered = await handler.handle({
      v: PROTOCOL_VERSION,
      type: 'captureForSidekick',
      id: 2,
      maxDim: 512,
      hideAuthoredBy: 'others',
    });
    expect(isValidWebpBytes(filtered.reply.webp)).toBe(true);
    const fDecoded = await decodeWebpPixels(filtered.reply.webp);
    expect(fDecoded.width).toBe(512);
    expect(fDecoded.height).toBe(288);
    for (let row = 0; row < 4; row += 1) {
      const ny = (row + 0.5) / 4;
      const ownPx = samplePixel(fDecoded.data, fDecoded.width, fDecoded.height, 0.25, ny);
      const otherPx = samplePixel(fDecoded.data, fDecoded.width, fDecoded.height, 0.75, ny);
      // Own green quad remains visible; other-player red quad is completely absent (dark blue backdrop).
      expect(ownPx[1]).toBeGreaterThan(150);
      expect(otherPx[0]).toBeLessThan(60);
      expect(otherPx[2]).toBeGreaterThan(otherPx[0]);
    }

    // 3. Normal state restored: subsequent unfiltered captureOneShot() still renders other-player red quads.
    expect(state.hideOthers).toBe(false);
    const liveCheck = await r.captureOneShot({ scale: 1, maxDim: 512 });
    const liveOtherPx = samplePixel(
      new Uint8ClampedArray(liveCheck.rgba.buffer),
      liveCheck.width,
      liveCheck.height,
      0.75,
      0.125,
    );
    expect(liveOtherPx[0]).toBeGreaterThan(150);
  });

  it('steps WebP dimensions by quality tier (256 / 384 / 512) and logs real per-tier cost', async () => {
    const state: AuthoredQuadState = { hideOthers: false };
    const r = new Renderer({
      size: { width: 640, height: 360 },
      passes: [darkBackdropPass(), authoredCategoryPass('builds', 0, state)],
      flags: new Set(['sidekick']),
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(debugRing());
    await r.start();

    const guard: SidekickVisibilityGuard = {
      coveredCategories: SIDEKICK_HIDDEN_CATEGORIES,
      hideOthers() {
        state.hideOthers = true;
        return () => {
          state.hideOthers = false;
        };
      },
    };

    const tiers = [
      { quality: 'low' as const, preset: 'low' as const, expectedW: 256, expectedH: 144 },
      { quality: 'high' as const, preset: 'medium' as const, expectedW: 384, expectedH: 216 },
      { quality: 'high' as const, preset: 'high' as const, expectedW: 512, expectedH: 288 },
    ];

    for (const [idx, tier] of tiers.entries()) {
      const handler = createSidekickCaptureHandler({
        flags: new Set(['sidekick']),
        quality: tier.quality,
        preset: tier.preset,
        captureOneShot: (opts) => r.captureOneShot(opts),
        visibilityGuard: guard,
      });
      const res = await handler.handle({
        v: PROTOCOL_VERSION,
        type: 'captureForSidekick',
        id: 10 + idx,
        maxDim: 512,
        hideAuthoredBy: 'others',
      });
      expect(res.metrics.width).toBe(tier.expectedW);
      expect(res.metrics.height).toBe(tier.expectedH);
      expect(res.metrics.bytes).toBeGreaterThan(12);
      expect(res.metrics.bytes).toBeLessThan(65_536);
      console.info(
        `[sidekick-capture] tier=${tier.preset} ${res.metrics.width}x${res.metrics.height} bytes=${res.metrics.bytes} readback=${res.metrics.readbackMs.toFixed(2)}ms encode=${res.metrics.encodeMs.toFixed(2)}ms total=${res.metrics.totalMs.toFixed(2)}ms`,
      );
    }
  });
});
