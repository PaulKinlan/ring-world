// Lifecycle, re-init/mid-init cancellation, partial-throw cleanup, and non-finite guards (#746).
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cullWaterfallsInto, evaluateWaterfallVisibility, type VisibleWaterfall } from './cull.ts';
import { buildWaterfallPreset } from './features.ts';
import {
  fillMistBillboardsInto,
  fillMistVolumesInto,
  MIST_BILLBOARD_INSTANCE_FLOATS,
  MIST_VOLUME_INSTANCE_FLOATS,
  mistLifecycleAlpha,
} from './mist.ts';
import { createWaterfallsPass } from './pass.ts';
import { buildRibbonMesh, ribbonLipOverlapM, ribbonPlungeSinkM } from './ribbon.ts';

interface FakeBuffer {
  label: string;
  destroyed: boolean;
  destroy: () => void;
}

function makeFakeDevice(
  opts: {
    failBufferAt?: number;
    pipelineDeferreds?: Array<{ resolve: (p: GPURenderPipeline) => void }>;
  } = {},
) {
  const buffers: FakeBuffer[] = [];
  let createdCount = 0;
  let pipelineIndex = 0;

  const device = {
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createBuffer: vi.fn((desc: GPUBufferDescriptor) => {
      createdCount++;
      if (opts.failBufferAt !== undefined && createdCount === opts.failBufferAt) {
        throw new Error(`simulated createBuffer OOM at #${createdCount}`);
      }
      const buf: FakeBuffer = {
        label: desc.label ?? '',
        destroyed: false,
        destroy() {
          this.destroyed = true;
        },
      };
      buffers.push(buf);
      return buf as unknown as GPUBuffer;
    }),
    createRenderPipelineAsync: vi.fn(() => {
      const idx = pipelineIndex++;
      if (opts.pipelineDeferreds) {
        return new Promise<GPURenderPipeline>((resolve) => {
          opts.pipelineDeferreds?.push({ resolve });
        });
      }
      return Promise.resolve({ id: idx } as unknown as GPURenderPipeline);
    }),
    queue: {
      writeBuffer: vi.fn(),
    },
  } as unknown as GPUDevice;

  return { device, buffers };
}

const savedBufferUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
const savedShaderStage = (globalThis as Record<string, unknown>).GPUShaderStage;

beforeEach(() => {
  if (!('GPUBufferUsage' in globalThis)) {
    (globalThis as Record<string, unknown>).GPUBufferUsage = {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    };
  }
  if (!('GPUShaderStage' in globalThis)) {
    (globalThis as Record<string, unknown>).GPUShaderStage = {
      VERTEX: 1,
      FRAGMENT: 2,
      COMPUTE: 4,
    };
  }
});

afterEach(() => {
  if (savedBufferUsage === undefined) {
    delete (globalThis as Record<string, unknown>).GPUBufferUsage;
  } else {
    (globalThis as Record<string, unknown>).GPUBufferUsage = savedBufferUsage;
  }
  if (savedShaderStage === undefined) {
    delete (globalThis as Record<string, unknown>).GPUShaderStage;
  } else {
    (globalThis as Record<string, unknown>).GPUShaderStage = savedShaderStage;
  }
});

describe('WaterfallsPass lifecycle & guards (#746)', () => {
  const ring = ringSpecFromName('amber-falls', presets.small).spec;

  it('destroys prior GPU buffers on re-init and on destroy()', async () => {
    const pass = createWaterfallsPass();
    const first = makeFakeDevice();
    await pass.init(first.device, ring);
    expect(first.buffers.length).toBe(10);
    expect(first.buffers.every((b) => !b.destroyed)).toBe(true);

    // Re-init on the same device must destroy all 10 prior buffers first.
    await pass.init(first.device, ring);
    expect(first.buffers.length).toBe(20);
    expect(first.buffers.slice(0, 10).every((b) => b.destroyed)).toBe(true);
    expect(first.buffers.slice(10).every((b) => !b.destroyed)).toBe(true);

    pass.destroy();
    expect(first.buffers.every((b) => b.destroyed)).toBe(true);
  });

  it('allocates zero GPU buffers when destroyed mid-init during async pipeline compilation', async () => {
    const pass = createWaterfallsPass();
    const deferreds: Array<{ resolve: (p: GPURenderPipeline) => void }> = [];
    const fake = makeFakeDevice({ pipelineDeferreds: deferreds });

    const pending = pass.init(fake.device, ring);
    expect(deferreds.length).toBe(3);
    expect(fake.buffers.length).toBe(0);

    // Destroy mid-init before pipelines resolve.
    pass.destroy();
    for (const d of deferreds) d.resolve({} as GPURenderPipeline);
    await pending;

    expect(fake.buffers.length).toBe(0);
  });

  it('destroys already-allocated buffers if createBuffer throws mid-init', async () => {
    const pass = createWaterfallsPass();
    const fake = makeFakeDevice({ failBufferAt: 5 });

    await expect(pass.init(fake.device, ring)).rejects.toThrow(/simulated createBuffer OOM/);
    expect(fake.buffers.length).toBe(4);
    expect(fake.buffers.every((b) => b.destroyed)).toBe(true);
  });

  it('guards cull, mist, and ribbon helpers against non-finite and out-of-range inputs', () => {
    const preset = buildWaterfallPreset('cataract-300m', ring);
    const feat = preset.features[0];
    expect(feat).toBeDefined();
    if (!feat) return;
    const validCam = {
      camTs0: feat.ts0,
      camS: feat.s + 300,
      camU: feat.u,
      camH: feat.lipH - feat.dropM * 0.5,
      yaw: Math.PI,
      pitch: 0,
      fovRad: 1.0,
      aspect: 16 / 9,
      heightPx: 720,
    };

    expect(
      evaluateWaterfallVisibility(
        feat,
        { ...validCam, camU: Number.NaN },
        ring.circumferenceM,
        ring.radiusM,
        true,
      ),
    ).toBeNull();
    expect(
      evaluateWaterfallVisibility(
        { ...feat, dropM: Number.NaN },
        validCam,
        ring.circumferenceM,
        ring.radiusM,
        true,
      ),
    ).toBeNull();

    const pool: VisibleWaterfall[] = [];
    const vis: VisibleWaterfall[] = [];
    expect(
      cullWaterfallsInto(
        [feat],
        validCam,
        ring.circumferenceM,
        ring.radiusM,
        true,
        Number.NaN,
        pool,
        vis,
      ),
    ).toBe(0);

    expect(mistLifecycleAlpha(Number.NaN)).toBe(0);
    expect(mistLifecycleAlpha(Number.POSITIVE_INFINITY)).toBe(0);

    const bOut = new Float32Array(MIST_BILLBOARD_INSTANCE_FLOATS * 4);
    const vOut = new Float32Array(MIST_VOLUME_INSTANCE_FLOATS * 2);
    expect(fillMistBillboardsInto(vis, Number.NaN, ring.radiusM, 0, 0, 0, 4, bOut)).toBe(0);
    expect(fillMistVolumesInto(vis, 0, 0, 2, vOut)).toBe(0);

    expect(() => buildRibbonMesh(0, 4, 24)).toThrow(RangeError);
    expect(() => buildRibbonMesh(Number.NaN, 4, 24)).toThrow(RangeError);
    expect(() => buildRibbonMesh(300, 100, 200)).toThrow(RangeError);
    expect(ribbonLipOverlapM(Number.NaN, Number.POSITIVE_INFINITY)).toBe(2.5);
    expect(ribbonPlungeSinkM(Number.NaN)).toBe(0.6);
  });
});
