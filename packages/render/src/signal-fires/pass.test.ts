// Node tests for `SignalFiresPass` with a stand-in device (#4925).
import { PASS_ORDER, type RingPos } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as passModule from './pass.ts';
import createSignalFiresPass, {
  flag,
  SIGNAL_FIRES_SHADER_WGSL,
  type SignalFiresPass,
} from './pass.ts';
import { SIGNAL_FIRES_PASS_ORDER, SIGNAL_FIRES_PEAK_EXPOSED_LUMINANCE } from './types.ts';

function mockDevice() {
  const writes: { label: string; bytes: number }[] = [];
  const device = {
    features: new Set<string>(),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createShaderModule: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(async () => ({})),
    createBuffer: vi.fn((d: { label?: string; size: number }) => ({
      label: d.label,
      size: d.size,
      destroy() {},
    })),
    createBindGroup: vi.fn(() => ({})),
    queue: {
      writeBuffer: vi.fn(
        (buf: { label?: string }, _o: number, _d: unknown, _s?: number, size?: number) => {
          writes.push({ label: buf.label ?? '', bytes: (size ?? 0) * 4 });
        },
      ),
    },
  };
  return { device: device as unknown as GPUDevice, writes };
}

function frame(view: Partial<RingPos> = {}) {
  const draws: number[][] = [];
  const rp = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setVertexBuffer: vi.fn(),
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    draw: vi.fn((...a: number[]) => draws.push(a)),
    end: vi.fn(),
  };
  const encoder = { beginRenderPass: vi.fn(() => rp) };
  const ctx = {
    encoder,
    colorView: {},
    depthView: {},
    frameUniforms: {},
    view: { ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1.15, ...view },
    origin: { absS: 0, u: 0, h: 0 },
    ring: debugRing(),
    timeS: 0,
    quality: 'high',
    width: 1280,
    height: 720,
  } as unknown as HifiFrameContext;
  return { ctx, draws, encoder };
}

const farFire = (sM: number) => ({ pos: { ts0: Math.floor(sM / 64), s: sM % 64, u: 0, h: 0 } });

describe('SignalFiresPass (?flags=signal-fires)', () => {
  it('is registered behind the flag, after the clouds and before the resolve', () => {
    const all = [{ id: 'signal-fires', module: passModule }] satisfies PassEntry[];
    expect(flag).toBe('signal-fires');
    expect(SIGNAL_FIRES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(SIGNAL_FIRES_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).length).toBe(0);
    expect(enabledPasses(all, new Set([flag])).length).toBe(1);
  });

  it('zero fires costs zero draws, zero uploads and no render pass', async () => {
    const { device, writes } = mockDevice();
    const pass = createSignalFiresPass() as SignalFiresPass;
    await pass.init(device, debugRing());
    writes.length = 0;
    const f = frame();
    pass.encode(f.ctx);
    expect(f.draws).toEqual([]);
    expect(f.encoder.beginRenderPass).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect(pass.lastFarCount).toBe(0);
    expect(pass.lastNearCount).toBe(0);
  });

  it('draws every far point in one instanced draw', async () => {
    const { device } = mockDevice();
    const pass = createSignalFiresPass() as SignalFiresPass;
    await pass.init(device, debugRing());
    pass.setFires([], [farFire(1_000_000), farFire(2_000_000), farFire(3_000_000)]);
    const f = frame();
    pass.encode(f.ctx);
    expect(f.draws).toEqual([[4, 3]]);
    expect(pass.lastFarCount).toBe(3);
  });

  it('uploads the points once, then only the small camera block while standing still', async () => {
    const { device, writes } = mockDevice();
    const pass = createSignalFiresPass() as SignalFiresPass;
    await pass.init(device, debugRing());
    pass.setFires([], [farFire(1_000_000)]);
    pass.encode(frame().ctx);
    expect(writes.filter((w) => w.label === 'signal-fires-far').length).toBe(1);
    writes.length = 0;
    pass.encode(frame().ctx);
    pass.encode(frame({ s: 5 }).ctx);
    expect(writes.filter((w) => w.label === 'signal-fires-far')).toEqual([]);
    // A long walk re-anchors the points.
    pass.encode(frame({ ts0: 20 }).ctx);
    expect(writes.filter((w) => w.label === 'signal-fires-far').length).toBe(1);
  });

  it('hands near fires to the hearth effect (firelight + flame) and keeps at most four', async () => {
    const { device } = mockDevice();
    const pass = createSignalFiresPass() as SignalFiresPass;
    await pass.init(device, debugRing());
    const near = [10, 20, 30, 40, 50, 60].map((s) => ({ pos: { ts0: 0, s, u: 3, h: 0 } }));
    pass.setFires(near, []);
    const f = frame();
    pass.encode(f.ctx);
    expect(pass.lastNearCount).toBe(4);
    expect(pass.lastFirelightActive).toBe(true);
    expect(f.draws.length).toBe(2); // deferred firelight + flame billboard in one pass
    expect(f.encoder.beginRenderPass).toHaveBeenCalledTimes(1);

    pass.setFirelightEnabled(false);
    const fNoLight = frame();
    pass.encode(fNoLight.ctx);
    expect(pass.lastFirelightActive).toBe(false);
    expect(fNoLight.draws.length).toBe(1);
  });

  it('turning it off draws nothing', async () => {
    const { device } = mockDevice();
    const pass = createSignalFiresPass() as SignalFiresPass;
    await pass.init(device, debugRing());
    pass.setFires([{ pos: { ts0: 0, s: 10, u: 0, h: 0 } }], [farFire(1_000_000)]);
    pass.setActive(false);
    const f = frame();
    pass.encode(f.ctx);
    expect(f.draws).toEqual([]);
  });

  it('the shader carries the peak and never raises it', () => {
    expect(SIGNAL_FIRES_SHADER_WGSL).toContain('fn cylinderCamRelPos');
    expect(SIGNAL_FIRES_SHADER_WGSL).toContain(
      `const FIRE_PEAK: f32 = ${SIGNAL_FIRES_PEAK_EXPOSED_LUMINANCE};`,
    );
  });
});
