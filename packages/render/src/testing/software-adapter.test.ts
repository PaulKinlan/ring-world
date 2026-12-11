import { describe, expect, it, vi } from 'vitest';
import {
  assertHardwareGpuTimestampBudget,
  DEFAULT_HARDWARE_HERO_TIER,
  DEFAULT_HARDWARE_LAPTOP_TIER,
  DEFAULT_SOFTWARE_HERO_TIER,
  DEFAULT_SOFTWARE_LAPTOP_TIER,
  isSoftwareWebGpuAdapter,
  isSoftwareWebGpuAdapterInfo,
  tierForAdapter,
} from './software-adapter.ts';

describe('testing/software-adapter (#1496)', () => {
  it('classifies fallback flags and software rasterizer strings while preserving hardware GPUs', () => {
    expect(isSoftwareWebGpuAdapter(null)).toBe(false);
    expect(isSoftwareWebGpuAdapter(undefined)).toBe(false);
    expect(isSoftwareWebGpuAdapterInfo(null)).toBe(false);

    // WebGPU isFallbackAdapter flags (both legacy GPUAdapter and modern GPUAdapterInfo)
    expect(isSoftwareWebGpuAdapter({ isFallbackAdapter: true })).toBe(true);
    expect(
      isSoftwareWebGpuAdapter({
        isFallbackAdapter: false,
        info: { isFallbackAdapter: true },
      }),
    ).toBe(true);

    // Common software rasterizers across CI, Linux, and Windows
    expect(
      isSoftwareWebGpuAdapter({
        info: { vendor: 'google', description: 'Google SwiftShader WebGPU' },
      }),
    ).toBe(true);
    expect(
      isSoftwareWebGpuAdapter({
        info: { vendor: 'mesa', architecture: 'llvmpipe', device: 'cpu' },
      }),
    ).toBe(true);
    expect(
      isSoftwareWebGpuAdapter({
        info: { description: 'Microsoft Basic Render Driver' },
      }),
    ).toBe(true);

    // Works with `{ adapter }` wrappers matching `Gpu` from `createGpu()`
    expect(
      isSoftwareWebGpuAdapter({
        adapter: { info: { description: 'SwiftShader Device (Subzero)' } },
      }),
    ).toBe(true);

    // Real hardware GPUs must stay classified as hardware
    expect(
      isSoftwareWebGpuAdapter({
        adapter: {
          isFallbackAdapter: false,
          info: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Max' },
        },
      }),
    ).toBe(false);
    expect(
      isSoftwareWebGpuAdapter({
        info: { vendor: 'nvidia', architecture: 'ada-lovelace', description: 'RTX 4090' },
      }),
    ).toBe(false);
    expect(
      isSoftwareWebGpuAdapter({
        info: { vendor: 'amd', architecture: 'rdna-3', description: 'Radeon RX 7900' },
      }),
    ).toBe(false);
  });

  it('selects compact 320x180/4 tiers for SwiftShader and full 1080p/1440p tiers for hardware GPUs', () => {
    const sw = tierForAdapter({
      info: { vendor: 'google', description: 'SwiftShader' },
    });
    expect(sw.kind).toBe('software');
    expect(sw.software).toBe(true);
    expect({ width: sw.width, height: sw.height, frames: sw.frames }).toEqual(
      DEFAULT_SOFTWARE_LAPTOP_TIER,
    );
    expect(sw.laptop).toEqual(DEFAULT_SOFTWARE_LAPTOP_TIER);
    expect(sw.hero).toEqual(DEFAULT_SOFTWARE_HERO_TIER);

    const hw = tierForAdapter({
      info: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3' },
    });
    expect(hw.kind).toBe('hardware');
    expect(hw.software).toBe(false);
    expect({ width: hw.width, height: hw.height, frames: hw.frames }).toEqual(
      DEFAULT_HARDWARE_LAPTOP_TIER,
    );
    expect(hw.laptop).toEqual(DEFAULT_HARDWARE_LAPTOP_TIER);
    expect(hw.hero).toEqual(DEFAULT_HARDWARE_HERO_TIER);

    // Validates and sanitizes non-finite/non-positive overrides safely
    const customSw = tierForAdapter(
      { isFallbackAdapter: true },
      { software: { width: 480.9, height: Number.NaN, frames: 2 } },
    );
    expect(customSw.laptop).toEqual({ width: 480, height: 180, frames: 2 });
    expect(customSw.hero.frames).toBe(2);

    const customHw = tierForAdapter(
      { info: { vendor: 'apple', architecture: 'metal-3' } },
      { hardware: { laptop: { frames: 12 }, hero: { frames: -5 } } },
    );
    expect(customHw.laptop).toEqual({ width: 1920, height: 1080, frames: 12 });
    expect(customHw.hero).toEqual({ width: 2560, height: 1440, frames: 24 });

    // Arrays, nullish opts, and throwing getters do not crash adapter classification.
    expect(isSoftwareWebGpuAdapter([] as unknown as { isFallbackAdapter?: boolean })).toBe(false);
    expect(isSoftwareWebGpuAdapterInfo([] as unknown as { vendor?: string })).toBe(false);
    const throwingAdapter = {
      get isFallbackAdapter(): boolean {
        throw new Error('lost adapter');
      },
      get info(): undefined {
        throw new Error('lost info');
      },
    };
    expect(isSoftwareWebGpuAdapter(throwingAdapter)).toBe(false);
    expect(
      tierForAdapter(throwingAdapter, null as unknown as Parameters<typeof tierForAdapter>[1])
        .laptop,
    ).toEqual(DEFAULT_HARDWARE_LAPTOP_TIER);
  });

  it('enforces strict hardware GPU p50 budgets while skipping brittle wall-clock caps on software adapters (#5060)', () => {
    expect(
      assertHardwareGpuTimestampBudget({
        label: 'gpu.rim-lightning',
        p50Ms: 0.21,
        p95Ms: 0.35,
        hardwareCapMs: 2.5,
        software: false,
        sampleCount: 24,
      }),
    ).toBe(true);

    expect(() =>
      assertHardwareGpuTimestampBudget({
        label: 'gpu.rim-lightning',
        p50Ms: 2.5,
        hardwareCapMs: 2.5,
        software: false,
      }),
    ).toThrow(/exceeded budget 2\.5 ms/);

    expect(() =>
      assertHardwareGpuTimestampBudget({
        label: 'gpu.rim-lightning',
        p50Ms: 4.1,
        hardwareCapMs: 2.5,
        software: false,
      }),
    ).toThrow(/4\.1000 ms exceeded budget 2\.5 ms/);

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      // High software timing (e.g. 232 ms SwiftShader load spike) logs cleanly and does not fail.
      expect(
        assertHardwareGpuTimestampBudget({
          label: 'gpu.rim-lightning',
          p50Ms: 232.0,
          p95Ms: 310.5,
          hardwareCapMs: 2.5,
          software: true,
          sampleCount: 6,
        }),
      ).toBe(false);
      expect(infoSpy).toHaveBeenCalledWith(
        expect.stringContaining('software WebGPU p50=232.0000 ms p95=310.5000 ms (n=6)'),
      );
    } finally {
      infoSpy.mockRestore();
    }

    // Invalid/NaN/negative readings still fail on both hardware and software adapters.
    expect(() =>
      assertHardwareGpuTimestampBudget({
        label: 'gpu.bad',
        p50Ms: Number.NaN,
        hardwareCapMs: 2.5,
        software: true,
      }),
    ).toThrow(/finite non-negative/);
    expect(() =>
      assertHardwareGpuTimestampBudget({
        label: 'gpu.bad',
        p50Ms: -0.1,
        hardwareCapMs: 2.5,
        software: true,
      }),
    ).toThrow(/finite non-negative/);
    expect(() =>
      assertHardwareGpuTimestampBudget({
        label: 'gpu.bad',
        p50Ms: 0.1,
        hardwareCapMs: 0,
        software: false,
      }),
    ).toThrow(/positive finite hardwareCapMs/);
  });
});
