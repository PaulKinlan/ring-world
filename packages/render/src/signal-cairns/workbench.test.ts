import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createSignalCairnsPass, { type SignalCairnsPass } from './pass.ts';
import {
  buildSignalCairnsPreset,
  createSignalCairnsWorkbenchController,
  parseSignalCairnsWorkbenchQuery,
  SIGNAL_CAIRNS_WORKBENCH_PRESETS,
} from './workbench.ts';

function makeFakeTarget() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addCount: 0,
    removeCount: 0,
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
    listenerCount(type?: string): number {
      if (type) return listeners.get(type)?.size ?? 0;
      let total = 0;
      for (const s of listeners.values()) total += s.size;
      return total;
    },
  };
}

function makeMockPassDevice() {
  const rpEncoder = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
    end: vi.fn(),
  };
  const device = {
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
    createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
    createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    queue: { writeBuffer: vi.fn() },
  } as unknown as GPUDevice;
  return { device, rpEncoder };
}

describe('SignalCairnsWorkbenchController (#1696, #1968)', () => {
  it('parses workbench query params safely and ignores invalid values', () => {
    expect(
      parseSignalCairnsWorkbenchQuery(
        '?preset=horizon-beacons&quality=high&active=0&reduced=1&play=0&charge=0.5&scale=1.8&fov=72',
      ),
    ).toEqual({
      preset: 'horizon-beacons',
      quality: 'high',
      active: false,
      reducedMotion: true,
      playing: false,
      chargeScale: 0.5,
      scaleMultiplier: 1.8,
      fovDeg: 72,
    });
    expect(parseSignalCairnsWorkbenchQuery('preset=bogus&quality=ultra&charge=NaN')).toEqual({
      preset: undefined,
      quality: undefined,
      active: undefined,
      reducedMotion: undefined,
      playing: undefined,
      chargeScale: undefined,
      scaleMultiplier: undefined,
      fovDeg: undefined,
    });
  });

  it('builds every preset deterministically and frames visible items across seam wrap', () => {
    const ring = debugRing();
    for (const preset of SIGNAL_CAIRNS_WORKBENCH_PRESETS) {
      const ctrl = createSignalCairnsWorkbenchController({ ring, preset });
      const scene = buildSignalCairnsPreset(preset, ring);
      const snap = ctrl.snapshot();
      expect(snap.preset).toBe(preset);
      expect(snap.itemCount).toBe(scene.items.length);
      if (preset === 'dormant-empty') {
        expect(snap.active).toBe(false);
        expect(snap.previewVisibleCount).toBe(0);
      } else {
        expect(snap.active).toBe(true);
        expect(snap.previewVisibleCount).toBeGreaterThan(0);
      }
      const view = ctrl.cameraView();
      expect(Number.isFinite(view.s)).toBe(true);
      expect(Number.isFinite(view.u)).toBe(true);
      expect(Number.isFinite(view.h)).toBe(true);
      ctrl.destroy();
    }
  });

  it('syncs attached pass state, clamps orbit/zoom/charge/step, and replays across recovery', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });

    const ring = debugRing();
    const { device, rpEncoder } = makeMockPassDevice();
    const pass = createSignalCairnsPass() as SignalCairnsPass;
    pass.setRing?.(ring);
    await pass.init(device, ring);

    const ctrl = createSignalCairnsWorkbenchController({
      ring,
      preset: 'seam-crossing',
      pass,
    });
    expect(pass.active).toBe(true);

    ctrl.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);

    ctrl.orbitBy(0.5, 99);
    ctrl.zoomBy(-999);
    ctrl.setChargeScale(Number.NaN);
    ctrl.setScaleMultiplier(99);
    ctrl.step(10); // clamped to 0.25s max step
    const snap = ctrl.snapshot();
    expect(snap.orbitPitchRad).toBeLessThanOrEqual(1.35);
    expect(snap.orbitDistM).toBe(4);
    expect(snap.chargeScale).toBe(1);
    expect(snap.scaleMultiplier).toBe(2.5);
    expect(snap.timeS).toBeCloseTo(0.25, 6);

    const cam = ctrl.cameraView();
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
    } as unknown as HifiFrameContext;

    pass.encode(ctx);
    expect(pass.lastInstanceCount).toBeGreaterThan(0);
    expect(pass.lastSkipReason).toBe('ok');

    // Simulate WebGPU recovery creating a fresh pass instance
    const recovered = createSignalCairnsPass() as SignalCairnsPass;
    ctrl.attachPass(recovered);
    expect(recovered.active).toBe(true);
    expect(recovered.reducedMotion).toBe(true);

    ctrl.setPreset('dormant-empty');
    expect(pass.lastSkipReason).toBe('ok');
    expect(recovered.active).toBe(false);
    ctrl.destroy();
    pass.destroy();
    recovered.destroy();
    vi.unstubAllGlobals();
  });

  it('binds DOM pointer/wheel/keyboard listeners with editable-target guard and full teardown', () => {
    const canvas = makeFakeTarget();
    const doc = makeFakeTarget();
    const statsEl = { textContent: null as string | null };
    const ctrl = createSignalCairnsWorkbenchController();
    ctrl.bindDomControls({
      canvas: canvas.target,
      doc: doc.target as unknown as Document,
      statsEl,
    });
    expect(canvas.listenerCount()).toBe(5);
    expect(doc.listenerCount()).toBe(1);
    expect(statsEl.textContent).toContain('signal-cairns');

    // Drag orbit + wheel zoom
    canvas.target.dispatchEvent({
      type: 'pointerdown',
      clientX: 100,
      clientY: 100,
    } as PointerEvent);
    canvas.target.dispatchEvent({ type: 'pointermove', clientX: 150, clientY: 80 } as PointerEvent);
    canvas.target.dispatchEvent({ type: 'pointerup' } as PointerEvent);
    const wheelPrevent = vi.fn();
    canvas.target.dispatchEvent({
      type: 'wheel',
      deltaY: 40,
      preventDefault: wheelPrevent,
    } as unknown as WheelEvent);
    expect(wheelPrevent).toHaveBeenCalledTimes(1);
    expect(ctrl.snapshot().orbitDistM).toBeCloseTo(23, 3);

    // Preset shortcut & Space pause + editable target guard
    doc.target.dispatchEvent({
      type: 'keydown',
      key: '2',
      code: 'Digit2',
      defaultPrevented: false,
    } as unknown as KeyboardEvent);
    expect(ctrl.snapshot().preset).toBe('horizon-beacons');

    doc.target.dispatchEvent({
      type: 'keydown',
      key: ' ',
      code: 'Space',
      target: { tagName: 'INPUT' },
      defaultPrevented: false,
    } as unknown as KeyboardEvent);
    expect(ctrl.snapshot().playing).toBe(true);

    doc.target.dispatchEvent({
      type: 'keydown',
      key: ' ',
      code: 'Space',
      defaultPrevented: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(ctrl.snapshot().playing).toBe(false);

    ctrl.destroy();
    expect(canvas.listenerCount()).toBe(0);
    expect(doc.listenerCount()).toBe(0);
  });
});
