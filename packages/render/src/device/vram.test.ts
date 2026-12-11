// Unit tests for deterministic GPU VRAM estimation, device accounting, and pressure governor (#190).
import type { ObsRecord } from '@arcward/core';
import { flushAll, initObs, stopObs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  attachVramTracker,
  classifyVramSubsystem,
  estimateBufferBytes,
  estimateTextureBytes,
  formatBlockLayout,
  VRAM_CEILING_BYTES,
  VRAM_METRIC,
  VramGovernor,
  vramCeilingForQuality,
  vramTrackerFor,
} from './vram.ts';

function makeMockDevice() {
  let lostResolve!: (info: GPUDeviceLostInfo) => void;
  const lost = new Promise<GPUDeviceLostInfo>((res) => {
    lostResolve = res;
  });
  let deviceDestroyed = false;
  const device = {
    lost,
    createTexture(desc: GPUTextureDescriptor): GPUTexture {
      return {
        label: desc.label ?? '',
        destroy() {},
      } as unknown as GPUTexture;
    },
    createBuffer(desc: GPUBufferDescriptor): GPUBuffer {
      return {
        label: desc.label ?? '',
        size: desc.size,
        destroy() {},
      } as unknown as GPUBuffer;
    },
    destroy() {
      deviceDestroyed = true;
    },
  } as unknown as GPUDevice;
  return {
    device,
    lose: () =>
      lostResolve({ reason: 'unknown', message: 'simulated oom' } as unknown as GPUDeviceLostInfo),
    isDestroyed: () => deviceDestroyed,
  };
}

afterEach(() => {
  stopObs();
});

describe('estimateTextureBytes & estimateBufferBytes', () => {
  it('computes exact byte footprints for uncompressed, mip-mapped, 3D, array, and MSAA textures', () => {
    // 1920x1080 rgba16float = 8 B/px
    expect(
      estimateTextureBytes({
        size: { width: 1920, height: 1080 },
        format: 'rgba16float',
        usage: 0,
      }),
    ).toBe(1920 * 1080 * 8);

    // 4x 2048x2048 depth32float CSM array = 4 * 2048 * 2048 * 4 = 64 MiB
    expect(
      estimateTextureBytes({
        size: [2048, 2048, 4],
        format: 'depth32float',
        usage: 0,
      }),
    ).toBe(64 * 1024 * 1024);

    // 64x64 rgba8unorm with 3 mips: (64^2 + 32^2 + 16^2) * 4 = (4096 + 1024 + 256) * 4
    expect(
      estimateTextureBytes({
        size: { width: 64, height: 64 },
        format: 'rgba8unorm',
        mipLevelCount: 3,
        usage: 0,
      }),
    ).toBe((4096 + 1024 + 256) * 4);

    // 3D froxel volume 16x8x8 rgba16float with 2 mips: (16*8*8 + 8*4*4) * 8
    expect(
      estimateTextureBytes({
        dimension: '3d',
        size: { width: 16, height: 8, depthOrArrayLayers: 8 },
        format: 'rgba16float',
        mipLevelCount: 2,
        usage: 0,
      }),
    ).toBe((16 * 8 * 8 + 8 * 4 * 4) * 8);

    // 4x MSAA 256x256 rgba8unorm
    expect(
      estimateTextureBytes({
        size: { width: 256, height: 256 },
        format: 'rgba8unorm',
        sampleCount: 4,
        usage: 0,
      }),
    ).toBe(256 * 256 * 4 * 4);
  });

  it('computes exact compressed BC, ETC2, and ASTC block footprints including non-multiple dimensions', () => {
    expect(formatBlockLayout('bc1-rgba-unorm')).toEqual({
      blockWidth: 4,
      blockHeight: 4,
      bytesPerBlock: 8,
    });
    expect(formatBlockLayout('bc7-rgba-unorm')).toEqual({
      blockWidth: 4,
      blockHeight: 4,
      bytesPerBlock: 16,
    });
    expect(formatBlockLayout('astc-6x6-unorm')).toEqual({
      blockWidth: 6,
      blockHeight: 6,
      bytesPerBlock: 16,
    });

    // 5x5 BC7 -> ceil(5/4) * ceil(5/4) * 16 = 2 * 2 * 16 = 64 B
    expect(
      estimateTextureBytes({
        size: { width: 5, height: 5 },
        format: 'bc7-rgba-unorm',
        usage: 0,
      }),
    ).toBe(64);

    // 1024x1024 ASTC 8x8 = 128 * 128 * 16 = 262,144 B
    expect(
      estimateTextureBytes({
        size: { width: 1024, height: 1024 },
        format: 'astc-8x8-unorm-srgb',
        usage: 0,
      }),
    ).toBe(128 * 128 * 16);

    expect(estimateBufferBytes({ size: 1, usage: 0 })).toBe(4);
    expect(estimateBufferBytes({ size: 16, usage: 0 })).toBe(16);
    expect(estimateBufferBytes({ size: 0, usage: 0 })).toBe(0);
    expect(estimateBufferBytes({ size: Number.NaN, usage: 0 })).toBe(0);
  });

  it('accounts zero backing VRAM for TRANSIENT_ATTACHMENT textures while charging standard attachments (#4798)', () => {
    const descBase: GPUTextureDescriptor = {
      label: 'impostor bake depth',
      size: [1024, 256, 1],
      format: 'depth32float',
      usage: 0x10, // RENDER_ATTACHMENT
    };
    expect(estimateTextureBytes(descBase)).toBe(1024 * 256 * 4);
    expect(estimateTextureBytes({ ...descBase, usage: 0x10 | 0x20 })).toBe(0);

    const { device } = makeMockDevice();
    const tracker = attachVramTracker(device);
    const transientTex = device.createTexture({ ...descBase, usage: 0x10 | 0x20 });
    expect(tracker.snapshot().totalBytes).toBe(0);
    const standardTex = device.createTexture(descBase);
    expect(tracker.snapshot().totalBytes).toBe(1024 * 256 * 4);
    transientTex.destroy();
    standardTex.destroy();
    expect(tracker.snapshot().totalBytes).toBe(0);
    tracker.detach();
  });
});

describe('classifyVramSubsystem', () => {
  it('routes all render resource label conventions into the expected subsystems', () => {
    expect(classifyVramSubsystem('hifi.sceneCopy')).toBe('targets');
    expect(classifyVramSubsystem('hifi.waterDepth')).toBe('targets');
    expect(classifyVramSubsystem('hifi.waterSurface')).toBe('targets');
    expect(classifyVramSubsystem('resolve.historyA')).toBe('targets');
    expect(classifyVramSubsystem('shadow.csm.array')).toBe('shadows');
    expect(classifyVramSubsystem('hfShadow.atlas')).toBe('shadows');
    expect(classifyVramSubsystem('terrain.heights')).toBe('terrain');
    expect(classifyVramSubsystem('water.surfaceBed')).toBe('terrain');
    expect(classifyVramSubsystem('groundcover.instances')).toBe('terrain');
    expect(classifyVramSubsystem('surfaces.albedo')).toBe('assets');
    expect(classifyVramSubsystem('trees.impostorAtlas')).toBe('assets');
    expect(classifyVramSubsystem('clouds.noise3d')).toBe('atmosphere');
    expect(classifyVramSubsystem('atmo.froxelLut')).toBe('atmosphere');
    expect(classifyVramSubsystem('gtao.raw')).toBe('atmosphere');
    expect(classifyVramSubsystem(undefined)).toBe('other');
    expect(classifyVramSubsystem('debug.grid')).toBe('other');
  });
});

describe('VramTracker & attachVramTracker', () => {
  it('tracks live bytes by subsystem, handles idempotent double destroy, and throttles obs.count', async () => {
    const records: ObsRecord[] = [];
    const ch = new MessageChannel();
    ch.port1.onmessage = (e: MessageEvent<{ records?: ObsRecord[] }>) => {
      if (e.data.records) records.push(...e.data.records);
    };
    initObs({ thread: 'render', port: ch.port2, dev: false });

    let nowMs = 10_000;
    const { device, isDestroyed } = makeMockDevice();
    const tracker = attachVramTracker(device, { reportIntervalMs: 1500, now: () => nowMs });
    expect(attachVramTracker(device)).toBe(tracker);
    expect(vramTrackerFor(device)).toBe(tracker);

    const t1 = device.createTexture({
      label: 'hifi.sceneColor',
      size: { width: 100, height: 100 },
      format: 'rgba16float',
      usage: 0,
    });
    const b1 = device.createBuffer({ label: 'terrain.tiles', size: 4096, usage: 0 });
    const t2 = device.createTexture({
      label: 'shadow.csm',
      size: { width: 128, height: 128, depthOrArrayLayers: 2 },
      format: 'depth32float',
      usage: 0,
    });

    const expectedT1 = 100 * 100 * 8;
    const expectedB1 = 4096;
    const expectedT2 = 128 * 128 * 2 * 4;
    expect(tracker.totalBytes).toBe(expectedT1 + expectedB1 + expectedT2);
    expect(tracker.peakBytes).toBe(expectedT1 + expectedB1 + expectedT2);
    expect(tracker.subsystemBytes('targets')).toBe(expectedT1);
    expect(tracker.subsystemBytes('terrain')).toBe(expectedB1);
    expect(tracker.subsystemBytes('shadows')).toBe(expectedT2);
    expect(tracker.liveTextures).toBe(2);
    expect(tracker.liveBuffers).toBe(1);

    // Double destroy must subtract strictly once.
    t1.destroy();
    t1.destroy();
    expect(tracker.liveTextures).toBe(1);
    expect(tracker.subsystemBytes('targets')).toBe(0);
    expect(tracker.totalBytes).toBe(expectedB1 + expectedT2);
    expect(tracker.peakBytes).toBe(expectedT1 + expectedB1 + expectedT2);

    // Advance past reportIntervalMs and destroy b1 -> triggers exactly one throttled report.
    nowMs += 2000;
    b1.destroy();
    expect(tracker.liveBuffers).toBe(0);
    expect(tracker.totalBytes).toBe(expectedT2);

    // Flush obs and verify mem.gpu.est count record was emitted (sum of initial t1 + post-2s b1 destroy).
    flushAll();
    await new Promise((r) => setTimeout(r, 15));
    const memCounts = records.filter((r) => r.k === 'count' && r.n === VRAM_METRIC);
    expect(memCounts.length).toBeGreaterThanOrEqual(1);
    const totalReported = memCounts.reduce((acc, r) => acc + (r.k === 'count' ? r.v : 0), 0);
    expect(totalReported).toBe(expectedT1 + expectedT2);

    // Destroy remaining resources and device -> live zeroes out, peak preserved.
    t2.destroy();
    device.destroy();
    expect(isDestroyed()).toBe(true);
    expect(tracker.detached).toBe(true);
    expect(tracker.totalBytes).toBe(0);
    expect(tracker.liveTextures).toBe(0);
    expect(tracker.liveBuffers).toBe(0);
    expect(tracker.peakBytes).toBe(expectedT1 + expectedB1 + expectedT2);

    ch.port1.close();
    ch.port2.close();
    expect(VRAM_METRIC).toBe('mem.gpu.est');
  });

  it('detaches cleanly on device.lost without throwing', async () => {
    const { device, lose } = makeMockDevice();
    const tracker = attachVramTracker(device);
    device.createBuffer({ label: 'terrain.buf', size: 1024, usage: 0 });
    expect(tracker.totalBytes).toBe(1024);
    lose();
    await Promise.resolve();
    await Promise.resolve();
    expect(tracker.detached).toBe(true);
    expect(tracker.totalBytes).toBe(0);
    expect(tracker.peakBytes).toBe(1024);
  });
});

describe('VramGovernor', () => {
  it('enforces tier ceilings, escalates immediately, and recovers only after hysteresis + dwell', () => {
    expect(vramCeilingForQuality('low')).toBe(VRAM_CEILING_BYTES.low);
    expect(vramCeilingForQuality('laptop')).toBe(VRAM_CEILING_BYTES.low);
    expect(vramCeilingForQuality('high')).toBe(VRAM_CEILING_BYTES.high);
    expect(vramCeilingForQuality('hero')).toBe(VRAM_CEILING_BYTES.high);

    let nowMs = 0;
    const { device } = makeMockDevice();
    const tracker = attachVramTracker(device, { now: () => nowMs });
    const transitions: string[] = [];
    const gov = new VramGovernor({
      tracker,
      quality: 'high',
      ceilingBytes: 1000,
      dwellMs: 3000,
      now: () => nowMs,
      onPressureChange: (g) => transitions.push(`${g.pressure}:${g.internalScaleCap}`),
    });

    // Nominal (< 70%)
    const g0 = gov.evaluate(nowMs);
    expect(g0.pressure).toBe('nominal');
    expect(g0.internalScaleCap).toBe(1);
    expect(g0.surfaceTierCap).toBe('2k');
    expect(g0.csmResolutionScale).toBe(1);

    // Allocate 760 B (76%) -> immediate escalation to elevated
    const b1 = device.createBuffer({ label: 'terrain.a', size: 760, usage: 0 });
    const g1 = gov.evaluate(nowMs);
    expect(g1).toBe(g0); // Zero-allocation reused guidance object.
    expect(g1.pressure).toBe('elevated');
    expect(g1.internalScaleCap).toBe(0.85);
    expect(g1.tilePoolScale).toBe(0.8);

    // Allocate +200 B (96%) -> immediate jump to critical
    const b2 = device.createBuffer({ label: 'hifi.target', size: 200, usage: 0 });
    const g2 = gov.evaluate(nowMs);
    expect(g2.pressure).toBe('critical');
    expect(g2.internalScaleCap).toBe(0.6);
    expect(g2.tilePoolScale).toBe(0.5);
    expect(g2.surfaceTierCap).toBe('1k');
    expect(g2.csmResolutionScale).toBe(0.5);

    // Wrap FrameHooks -> clamps requested internalScale cleanly.
    const hooks = gov.wrapFrameHooks({ internalScale: () => 0.9 });
    expect(hooks.internalScale?.('hero', 16)).toBe(0.6);

    // Free b2 -> ratio drops to 76% (< 85% critical recovery threshold), but dwellMs not yet met!
    b2.destroy();
    nowMs = 1000;
    expect(gov.evaluate(nowMs).pressure).toBe('critical');
    nowMs = 3999;
    expect(gov.evaluate(nowMs).pressure).toBe('critical');

    // Once sustained >= 3000 ms (from t=1000 to t=4000), steps down one level (critical -> high).
    nowMs = 4000;
    expect(gov.evaluate(nowMs).pressure).toBe('high');
    expect(gov.evaluate(nowMs).internalScaleCap).toBe(0.72);

    // Free b1 -> 0% usage: requires dwell at each step (high -> elevated -> nominal).
    b1.destroy();
    nowMs = 4500;
    expect(gov.evaluate(nowMs).pressure).toBe('high');
    nowMs = 7500;
    expect(gov.evaluate(nowMs).pressure).toBe('elevated');
    nowMs = 8000;
    expect(gov.evaluate(nowMs).pressure).toBe('elevated');
    nowMs = 11000;
    expect(gov.evaluate(nowMs).pressure).toBe('nominal');
    expect(gov.evaluate(nowMs).internalScaleCap).toBe(1);

    expect(transitions).toEqual([
      'elevated:0.85',
      'critical:0.6',
      'high:0.72',
      'elevated:0.85',
      'nominal:1',
    ]);
  });

  it('guards NaN/non-finite texture descriptors, mip shift wrap, rate limits, and governor knobs (#709)', () => {
    // Non-finite texture dims/mips/samples must never yield NaN; mipLevelCount > 32 must not wrap.
    const nanTexBytes = estimateTextureBytes({
      size: { width: 16, height: Number.NaN, depthOrArrayLayers: Number.POSITIVE_INFINITY },
      format: 'rgba8unorm',
      mipLevelCount: Number.NaN,
      sampleCount: Number.NaN,
      usage: 0,
    });
    expect(Number.isFinite(nanTexBytes)).toBe(true);
    expect(nanTexBytes).toBe(16 * 1 * 4);

    const normalMips = estimateTextureBytes({
      size: [16, 16, 1],
      format: 'rgba8unorm',
      mipLevelCount: 5,
      usage: 0,
    });
    const excessiveMips = estimateTextureBytes({
      size: [16, 16, 1],
      format: 'rgba8unorm',
      mipLevelCount: 40,
      usage: 0,
    });
    expect(excessiveMips).toBe(normalMips);

    // VramTracker sanitizes NaN reportIntervalMs and ignores non-finite maybeReport/forceReport clocks.
    const nowMs = 2000;
    const { device } = makeMockDevice();
    const tracker = attachVramTracker(device, {
      reportIntervalMs: Number.NaN,
      now: () => nowMs,
    });
    expect(tracker.maybeReport(Number.NaN)).toBe(false);
    expect(tracker.maybeReport(2000)).toBe(true);
    expect(tracker.maybeReport(2500)).toBe(false); // default 1500 ms interval still enforced
    tracker.forceReport(Number.NaN);
    expect(tracker.maybeReport(2600)).toBe(false);

    // VramGovernor sanitizes NaN dwellMs, Infinity ceilingBytes, NaN nowMs, and NaN base internalScale.
    const gov = new VramGovernor({
      tracker,
      quality: 'high',
      ceilingBytes: Number.POSITIVE_INFINITY,
      dwellMs: Number.NaN,
      now: () => nowMs,
    });
    expect(gov.ceilingBytes).toBe(VRAM_CEILING_BYTES.high);

    const govFinite = new VramGovernor({
      tracker,
      quality: 'high',
      ceilingBytes: 1000,
      dwellMs: Number.NaN,
      now: () => nowMs,
    });
    const buf = device.createBuffer({ label: 'terrain.a', size: 960, usage: 0 });
    expect(govFinite.evaluate(1000).pressure).toBe('critical');
    buf.destroy();
    // NaN nowMs must not lock recovery; valid timestamps still step down after default 3000 ms dwell.
    expect(govFinite.evaluate(Number.NaN).pressure).toBe('critical');
    expect(govFinite.evaluate(2000).pressure).toBe('critical');
    expect(govFinite.evaluate(5000).pressure).toBe('high');

    const hooks = govFinite.wrapFrameHooks({ internalScale: () => Number.NaN });
    expect(hooks.internalScale?.('hero', 16)).toBe(0.72);
    tracker.detach();
  });

  it('guards prototype keys, >2^32 mip dims, null descriptors, backward clock jumps, and throwing telemetry (#1913)', () => {
    // Prototype keys must never return Object.prototype functions (which caused NaN -> 0 bytes).
    expect(formatBlockLayout('astc-toString-unorm')).toEqual({
      blockWidth: 4,
      blockHeight: 4,
      bytesPerBlock: 16,
    });
    expect(
      estimateTextureBytes({
        size: { width: 64, height: 64 },
        format: 'astc-toString-unorm' as GPUTextureFormat,
        usage: 0,
      }),
    ).toBe(16 * 16 * 16);
    expect(formatBlockLayout('toString')).toEqual({
      blockWidth: 1,
      blockHeight: 1,
      bytesPerBlock: 4,
    });
    expect(formatBlockLayout(null as unknown as string)).toEqual({
      blockWidth: 1,
      blockHeight: 1,
      bytesPerBlock: 4,
    });
    expect(classifyVramSubsystem(123 as unknown as string)).toBe('other');
    expect(vramCeilingForQuality('toString' as unknown as 'low')).toBe(VRAM_CEILING_BYTES.low);

    // Null/malformed descriptors and >2^32 extents / extreme buffer sizes must stay finite & accurate.
    expect(estimateTextureBytes(null as unknown as GPUTextureDescriptor)).toBe(0);
    expect(
      estimateTextureBytes({
        size: null as unknown as GPUExtent3D,
        format: 'rgba8unorm',
        usage: 0,
      }),
    ).toBe(0);
    expect(estimateBufferBytes(null as unknown as GPUBufferDescriptor)).toBe(0);
    expect(estimateBufferBytes({ size: Number.POSITIVE_INFINITY, usage: 0 })).toBe(0);
    expect(Number.isFinite(estimateBufferBytes({ size: Number.MAX_VALUE, usage: 0 }))).toBe(true);
    // 2^33 x 1 r8unorm with 2 mips: level 0 = 2^33, level 1 = 2^32 (must not wrap via >>> to 0 -> 1).
    expect(
      estimateTextureBytes({
        size: { width: 2 ** 33, height: 1 },
        format: 'r8unorm',
        mipLevelCount: 2,
        usage: 0,
      }),
    ).toBe(2 ** 33 + 2 ** 32);

    // Backward clock jump must not permanently stall VramTracker.maybeReport or VramGovernor recovery.
    const nowMs = 10_000;
    const { device } = makeMockDevice();
    const tracker = attachVramTracker(device, { reportIntervalMs: 1500, now: () => nowMs });
    expect(tracker.subsystemBytes('toString' as unknown as 'other')).toBe(0);
    expect(tracker.maybeReport(10_000)).toBe(true);
    // Clock resets back to 100 -> rebases #lastReportMs so 1600 emits normally.
    expect(tracker.maybeReport(100)).toBe(false);
    expect(tracker.maybeReport(1600)).toBe(true);

    const gov = new VramGovernor({
      tracker,
      quality: 'high',
      ceilingBytes: 1000,
      dwellMs: 3000,
      now: () => nowMs,
    });
    const b = device.createBuffer({ label: 'terrain.big', size: 960, usage: 0 });
    expect(gov.evaluate(10_000).pressure).toBe('critical');
    b.destroy();
    // Begin recovery at t=10_500, then clock jumps backward to t=200 -> must rebase & recover at t=3200.
    expect(gov.evaluate(10_500).pressure).toBe('critical');
    expect(gov.evaluate(200).pressure).toBe('critical');
    expect(gov.evaluate(3199).pressure).toBe('critical');
    expect(gov.evaluate(3200).pressure).toBe('high');
    tracker.detach();

    // Throwing clock inside VramTracker must never hide created resources or skip origDestroy().
    let origBufDestroyed = 0;
    let origTexDestroyed = 0;
    const dev2 = {
      lost: new Promise<GPUDeviceLostInfo>(() => {}),
      createTexture(desc: GPUTextureDescriptor): GPUTexture {
        return {
          label: desc.label ?? '',
          destroy() {
            origTexDestroyed++;
          },
        } as unknown as GPUTexture;
      },
      createBuffer(desc: GPUBufferDescriptor): GPUBuffer {
        return {
          label: desc.label ?? '',
          size: desc.size,
          destroy() {
            origBufDestroyed++;
          },
        } as unknown as GPUBuffer;
      },
      destroy() {},
    } as unknown as GPUDevice;
    const tracker2 = attachVramTracker(dev2, {
      now: () => {
        throw new Error('clock boom');
      },
    });
    const tex = dev2.createTexture({
      label: 'terrain.t',
      size: [8, 8],
      format: 'rgba8unorm',
      usage: 0,
    });
    const buf = dev2.createBuffer({ label: 'terrain.b', size: 64, usage: 0 });
    expect(tracker2.totalBytes).toBe(8 * 8 * 4 + 64);
    tex.destroy();
    buf.destroy();
    expect(origTexDestroyed).toBe(1);
    expect(origBufDestroyed).toBe(1);
    expect(tracker2.totalBytes).toBe(0);
    tracker2.detach();
  });
});
