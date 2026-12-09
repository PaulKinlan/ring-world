import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { createEchoStonesPass, type EchoStonesPass } from './pass.ts';
import {
  buildEchoStonesPreset,
  createEchoStonesWorkbenchController,
  ECHO_STONES_WORKBENCH_PRESETS,
  parseEchoStonesWorkbenchQuery,
} from './workbench.ts';

function makeFakeTarget() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    target: {
      addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        for (const fn of listeners.get(ev.type) ?? []) {
          if (typeof fn === 'function') fn(ev);
          else fn.handleEvent(ev);
        }
        return true;
      },
    } as unknown as EventTarget,
    listenerCount(): number {
      let total = 0;
      for (const s of listeners.values()) total += s.size;
      return total;
    },
  };
}

function makeMockEchoDevice() {
  const rpEncoder = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setVertexBuffer: vi.fn(),
    setIndexBuffer: vi.fn(),
    draw: vi.fn(),
    drawIndexed: vi.fn(),
    end: vi.fn(),
  };
  const mockBuf = () => ({ destroy: vi.fn() }) as unknown as GPUBuffer;
  const mockTex = () =>
    ({
      createView: vi.fn(() => ({}) as GPUTextureView),
      destroy: vi.fn(),
    }) as unknown as GPUTexture;
  const device = {
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
    createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
    createBuffer: vi.fn(mockBuf),
    createTexture: vi.fn(mockTex),
    createSampler: vi.fn(() => ({}) as GPUSampler),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
  } as unknown as GPUDevice;
  return { device, rpEncoder };
}

describe('EchoStonesWorkbenchController (#1720, #1968)', () => {
  it('parses Echo-Stones workbench query options and ignores malformed inputs', () => {
    expect(
      parseEchoStonesWorkbenchQuery(
        '?preset=cadence-showcase&quality=high&timbre=brass&cadence=wonder&activation=0.9&patina=0.35&dist=240&reduced=1&play=0&fov=68',
      ),
    ).toEqual({
      preset: 'cadence-showcase',
      quality: 'high',
      timbreFilter: 'brass',
      cadenceOverride: 'wonder',
      activation: 0.9,
      patinaOverride: 0.35,
      drawDistanceM: 240,
      reducedMotion: true,
      playing: false,
      fovDeg: 68,
    });
    expect(parseEchoStonesWorkbenchQuery('preset=nope&timbre=wood&cadence=loud&dist=NaN')).toEqual({
      preset: undefined,
      quality: undefined,
      timbreFilter: undefined,
      cadenceOverride: undefined,
      activation: undefined,
      patinaOverride: undefined,
      drawDistanceM: undefined,
      reducedMotion: undefined,
      playing: undefined,
      fovDeg: undefined,
    });
  });

  it('builds every Echo-Stones preset deterministically with all visible items', () => {
    const ring = debugRing();
    for (const preset of ECHO_STONES_WORKBENCH_PRESETS) {
      const ctrl = createEchoStonesWorkbenchController({ ring, preset });
      const scene = buildEchoStonesPreset(preset, ring);
      const snap = ctrl.snapshot();
      expect(snap.preset).toBe(preset);
      expect(snap.sourceItemCount).toBe(scene.items.length);
      expect(snap.activeItemCount).toBe(scene.items.length);
      expect(snap.previewVisibleCount).toBe(scene.items.length);
      const view = ctrl.cameraView();
      expect(Number.isFinite(view.s)).toBe(true);
      expect(Number.isFinite(view.u)).toBe(true);
      expect(Number.isFinite(view.h)).toBe(true);
      ctrl.destroy();
    }
  });

  it('filters timbres, overrides cadence/patina/activation, and encodes cleanly on EchoStonesPass', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
      VERTEX: 32,
      INDEX: 16,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 1,
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      RENDER_ATTACHMENT: 16,
    });

    const ring = debugRing();
    const { device, rpEncoder } = makeMockEchoDevice();
    const pass = createEchoStonesPass();
    pass.setRing?.(ring);
    await pass.init(device, ring);

    const ctrl = createEchoStonesWorkbenchController({
      ring,
      preset: 'seam-sanctuary',
      pass,
    });
    expect(pass.getEchoStones().length).toBe(4);

    ctrl.setTimbreFilter('basalt');
    expect(pass.getEchoStones().length).toBe(1);
    expect(pass.getEchoStones()[0]?.timbre).toBe('basalt');

    ctrl.setTimbreFilter('all');
    ctrl.setCadenceOverride('warning');
    ctrl.setPatinaOverride(0.92);
    ctrl.setActivation(0.4);
    ctrl.pulseStone(1);
    expect(pass.getEchoStones()[1]?.activation).toBe(1);
    expect(pass.getEchoStones()[0]?.cadence).toBe('warning');
    expect(pass.getEchoStones()[0]?.patina).toBeCloseTo(0.92, 6);

    ctrl.setDrawDistance(999); // clamped to 400
    expect(ctrl.snapshot().drawDistanceM).toBe(400);

    const cam = ctrl.cameraView();
    const shadows = ShadowResources.acquire(device);
    const ctx = {
      encoder: { beginRenderPass: vi.fn(() => rpEncoder) } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      view: {
        ...cam,
        prevTs0: cam.ts0,
        prevS: cam.s,
        prevU: cam.u,
        prevH: cam.h,
        fovRad: cam.fovRad,
      },
      tick: 1,
      timeS: cam.timeS,
      shadows,
    } as unknown as HifiFrameContext;

    pass.encode(ctx);
    expect(pass.stats.lastVisibleCount).toBe(4);
    expect(pass.stats.lastDrawCalls).toBe(2);

    // WebGPU recovery attaches a fresh pass instance and preserves state
    const recovered: EchoStonesPass = createEchoStonesPass();
    ctrl.setReducedMotion(true);
    ctrl.attachPass(recovered);
    expect(recovered.getEchoStones().length).toBe(4);

    shadows.release();
    ctrl.destroy();
    pass.destroy();
    recovered.destroy();
    vi.unstubAllGlobals();
  });

  it('binds DOM pointer/wheel/keyboard shortcuts cleanly and removes all listeners on destroy', () => {
    const canvas = makeFakeTarget();
    const doc = makeFakeTarget();
    const statsEl = { textContent: null as string | null };
    const ctrl = createEchoStonesWorkbenchController();
    ctrl.bindDomControls({
      canvas: canvas.target,
      doc: doc.target as unknown as Document,
      statsEl,
    });
    expect(canvas.listenerCount()).toBe(5);
    expect(doc.listenerCount()).toBe(1);
    expect(statsEl.textContent).toContain('echo-stones');

    doc.target.dispatchEvent({
      type: 'keydown',
      key: '4',
      code: 'Digit4',
      defaultPrevented: false,
    } as unknown as KeyboardEvent);
    expect(ctrl.snapshot().preset).toBe('weathering-gallery');

    ctrl.orbitBy(0.5, 0.25);
    doc.target.dispatchEvent({
      type: 'keydown',
      key: 'r',
      code: 'KeyR',
      defaultPrevented: false,
    } as unknown as KeyboardEvent);
    expect(ctrl.snapshot().orbitYawRad).toBeCloseTo(0.02, 5);

    ctrl.destroy();
    expect(canvas.listenerCount()).toBe(0);
    expect(doc.listenerCount()).toBe(0);
  });
});
