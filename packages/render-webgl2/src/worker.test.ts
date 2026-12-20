import {
  type ObsPortMessage,
  PROTOCOL_VERSION,
  type RenderToMain,
  type WorkerScope,
} from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { RENDER_BACKEND_EVENT, type WebGl2RenderReadyMessage } from './context/contract-mirror.ts';
import type { WebGl2CanvasLike } from './context/webgl2-context.ts';
import type { WebGl2Pass } from './frame/pass.ts';
import { startWebGl2RenderWorker } from './worker.ts';

interface FakeCanvasHarness {
  canvas: WebGl2CanvasLike;
  emitLost(): void;
  emitRestored(): void;
  readonly gl: Record<string, ReturnType<typeof vi.fn> | number>;
}

function createFakeCanvas(
  opts: {
    webgl2Available?: boolean;
    rawVendor?: string;
    rawRenderer?: string;
    maxTex?: number;
  } = {},
): FakeCanvasHarness {
  const listeners = new Map<string, Set<EventListener>>();
  let contextLost = false;
  const gl = {
    VENDOR: 0x1f00,
    RENDERER: 0x1f01,
    MAX_TEXTURE_SIZE: 0x0d33,
    CW: 0x0900,
    BACK: 0x0405,
    CULL_FACE: 0x0b44,
    DEPTH_TEST: 0x0b71,
    LEQUAL: 0x0203,
    BLEND: 0x0be2,
    UNIFORM_BUFFER: 0x8a11,
    DYNAMIC_DRAW: 0x88e8,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    INVALID_INDEX: 0xffffffff,
    isContextLost: vi.fn(() => contextLost),
    getExtension: vi.fn(() => ({
      UNMASKED_VENDOR_WEBGL: 0x9245,
      UNMASKED_RENDERER_WEBGL: 0x9246,
    })),
    getParameter: vi.fn((p: number) => {
      if (p === 0x9245) return opts.rawVendor ?? 'Samsung Electronics';
      if (p === 0x9246) return opts.rawRenderer ?? 'ANGLE (Samsung Xclipse 940 SecretBuild)';
      if (p === 0x0d33) return opts.maxTex ?? 4096;
      return '';
    }),
    createBuffer: vi.fn(() => ({ id: 'ubo' })),
    deleteBuffer: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    bufferSubData: vi.fn(),
    bindBufferBase: vi.fn(),
    getUniformBlockIndex: vi.fn(() => 0),
    uniformBlockBinding: vi.fn(),
    frontFace: vi.fn(),
    cullFace: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    depthFunc: vi.fn(),
    depthMask: vi.fn(),
    clearDepth: vi.fn(),
    viewport: vi.fn(),
    clearColor: vi.fn(),
    clear: vi.fn(),
    readPixels: vi.fn(
      (
        _x: number,
        _y: number,
        w: number,
        h: number,
        _fmt: number,
        _type: number,
        dst: Uint8Array,
      ) => {
        // Bottom row (y=0 in GL) = red; top row (y=h-1 in GL) = blue.
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const idx = (y * w + x) * 4;
            dst[idx] = y === 0 ? 255 : 0;
            dst[idx + 1] = 0;
            dst[idx + 2] = y === h - 1 ? 255 : 0;
            dst[idx + 3] = 255;
          }
        }
      },
    ),
  };

  const canvas: WebGl2CanvasLike = {
    width: 4,
    height: 2,
    getContext: (id) =>
      id === 'webgl2' && opts.webgl2Available !== false
        ? (gl as unknown as WebGL2RenderingContext)
        : null,
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      if (typeof fn === 'function') set.add(fn);
    },
    removeEventListener(type, fn) {
      if (typeof fn === 'function') listeners.get(type)?.delete(fn);
    },
  };

  return {
    canvas,
    gl,
    emitLost() {
      contextLost = true;
      const ev = { preventDefault: vi.fn() } as unknown as Event;
      for (const fn of listeners.get('webglcontextlost') ?? []) fn(ev);
    },
    emitRestored() {
      contextLost = false;
      const ev = {} as Event;
      for (const fn of listeners.get('webglcontextrestored') ?? []) fn(ev);
    },
  };
}

function createFakeScope() {
  const posted: (RenderToMain | WebGl2RenderReadyMessage)[] = [];
  const listeners = new Set<(ev: MessageEvent) => void>();
  let nextRafId = 1;
  const rafQueue = new Map<number, (t: number) => void>();

  const scope: WorkerScope & {
    removeEventListener: WorkerScope['addEventListener'];
    cancelAnimationFrame: (id: number) => void;
  } = {
    crossOriginIsolated: false,
    postMessage(msg) {
      posted.push(msg as RenderToMain);
    },
    addEventListener(type: string, fn: (ev: never) => void) {
      if (type === 'message') listeners.add(fn as (ev: MessageEvent) => void);
    },
    removeEventListener(type: string, fn: (ev: never) => void) {
      if (type === 'message') listeners.delete(fn as (ev: MessageEvent) => void);
    },
    requestAnimationFrame(cb) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      rafQueue.delete(id);
    },
  };

  return {
    scope,
    posted,
    send(data: unknown) {
      for (const fn of [...listeners]) fn({ data } as MessageEvent);
    },
    flushRaf(timestampMs: number) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(timestampMs);
    },
  };
}

function createObsPort() {
  const batches: ObsPortMessage[] = [];
  const port = {
    postMessage: vi.fn((msg: ObsPortMessage) => batches.push(msg)),
    close: vi.fn(),
    start: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as MessagePort;
  return { port, batches };
}

describe('startWebGl2RenderWorker', () => {
  it('boots WebGL2, emits privacy-safe render.backend telemetry, paces to 30 fps, and flips captureFrame', async () => {
    const rawRenderer = 'ANGLE (Samsung Xclipse 940 SecretBuild-XYZ)';
    const harness = createFakeCanvas({ rawVendor: 'Samsung', rawRenderer });
    const fakeScope = createFakeScope();
    const obsPort = createObsPort();
    const snapshotPort = {
      close: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      start: vi.fn(),
    } as unknown as MessagePort;

    const passLog: string[] = [];
    const testPass: WebGl2Pass = {
      name: 'test',
      order: 10,
      init: () => passLog.push('init'),
      resize: () => passLog.push('resize'),
      setRing: () => passLog.push('setRing'),
      draw: (frame) => {
        frame.context.recordDrawCall(2);
        passLog.push('draw');
      },
      onContextLost: () => passLog.push('lost'),
      onContextRestored: () => passLog.push('restored'),
      destroy: () => passLog.push('destroy'),
    };

    const worker = startWebGl2RenderWorker(fakeScope.scope, {
      fallbackReason: 'no-adapter',
      createPasses: () => [testPass],
    });

    fakeScope.send({
      v: PROTOCOL_VERSION,
      type: 'init',
      canvas: harness.canvas,
      quality: 'low',
      flags: ['webgl2-fallback'],
      dpr: 3,
      snapshots: { input: null, view: null },
      worldgen: [],
      snapshotPort,
      obs: obsPort.port,
    });

    const ready = fakeScope.posted.find((m) => m.type === 'ready') as WebGl2RenderReadyMessage;
    expect(ready).toBeDefined();
    expect(ready.backend).toBe('webgl2');
    expect(ready.fallbackReason).toBe('no-adapter');
    expect(ready.adapter.vendorGroup).toBe('samsung');
    expect(JSON.stringify(ready)).not.toContain('Xclipse');
    expect(JSON.stringify(ready)).not.toContain('SecretBuild');

    // First rAF renders and posts firstFrame; a second rAF 10 ms later is skipped by 30 fps pacing.
    fakeScope.flushRaf(100);
    expect(fakeScope.posted.some((m) => m.type === 'firstFrame')).toBe(true);
    expect(worker.renderer?.stats.frames).toBe(1);
    expect(worker.renderer?.stats.drawCalls).toBe(2);

    fakeScope.flushRaf(110);
    expect(worker.renderer?.stats.frames).toBe(1);

    fakeScope.flushRaf(135);
    expect(worker.renderer?.stats.frames).toBe(2);

    // Resize, setRing, captureFrame, unsupported sidekick/debug messages.
    fakeScope.send({ v: PROTOCOL_VERSION, type: 'resize', width: 4, height: 2, dpr: 1 });
    const { spec } = ringSpecFromName('kestrel');
    fakeScope.send({ v: PROTOCOL_VERSION, type: 'setRing', spec });
    fakeScope.send({ v: PROTOCOL_VERSION, type: 'captureFrame', id: 7 });
    fakeScope.send({ v: PROTOCOL_VERSION, type: 'probeShaderDebug', normX: 0.5, normY: 0.5 });
    fakeScope.send({
      v: PROTOCOL_VERSION,
      type: 'captureForSidekick',
      id: 8,
      maxDim: 256,
      hideAuthoredBy: 'none',
    });
    fakeScope.send({
      v: PROTOCOL_VERSION,
      type: 'captureSidekickBuild',
      id: 9,
      ringKey: 'kestrel',
      job: { id: 'j1', phase: 'done', partsPlaced: 1 },
      parts: [],
    });

    const captured = fakeScope.posted.find((m) => m.type === 'capturedFrame');
    expect(captured?.type === 'capturedFrame' && captured.rgba).toBeInstanceOf(ArrayBuffer);
    if (captured?.type === 'capturedFrame' && captured.rgba) {
      const px = new Uint8Array(captured.rgba);
      // Top row after vertical flip must be blue (GL y=h-1); bottom row must be red (GL y=0).
      expect([px[0], px[1], px[2], px[3]]).toEqual([0, 0, 255, 255]);
      const bottomRowStart = (captured.height - 1) * captured.width * 4;
      expect([
        px[bottomRowStart],
        px[bottomRowStart + 1],
        px[bottomRowStart + 2],
        px[bottomRowStart + 3],
      ]).toEqual([255, 0, 0, 255]);
    }

    const sidekickBuild = fakeScope.posted.find((m) => m.type === 'sidekickBuildCapture');
    expect(sidekickBuild).toEqual({
      v: PROTOCOL_VERSION,
      type: 'sidekickBuildCapture',
      id: 9,
      webps: null,
    });
    expect(fakeScope.posted.some((m) => m.type === 'shaderDebugProbe')).toBe(false);

    // Context lost & restored lifecycle.
    harness.emitLost();
    expect(worker.renderer?.stats.contextLost).toBe(true);
    harness.emitRestored();
    expect(worker.renderer?.stats.contextLost).toBe(false);
    expect(worker.renderer?.stats.recoveries).toBe(1);

    await worker.stopAsync();
    expect(worker.renderer).toBeNull();
    expect(passLog).toEqual([
      'init',
      'draw',
      'draw',
      'resize',
      'setRing',
      'draw',
      'lost',
      'restored',
      'setRing',
      'destroy',
    ]);

    // Privacy check: raw UNMASKED_RENDERER_WEBGL string must never appear in any obs record.
    const allRecords = obsPort.batches.flatMap((b) => b.records);
    const backendEvent = allRecords.find(
      (rec) => rec.k === 'event' && rec.n === RENDER_BACKEND_EVENT,
    );
    expect(backendEvent).toBeDefined();
    expect(backendEvent && backendEvent.k === 'event' ? backendEvent.d?.glVendorGroup : null).toBe(
      'samsung',
    );
    expect(JSON.stringify(allRecords)).not.toContain('Xclipse');
    expect(JSON.stringify(allRecords)).not.toContain('SecretBuild');
  });

  it('posts fatal with webgl2-unavailable when OffscreenCanvas has no WebGL2 context', async () => {
    const harness = createFakeCanvas({ webgl2Available: false });
    const fakeScope = createFakeScope();
    const obsPort = createObsPort();
    const snapshotPort = {
      close: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      start: vi.fn(),
    } as unknown as MessagePort;

    const worker = startWebGl2RenderWorker(fakeScope.scope);
    fakeScope.send({
      v: PROTOCOL_VERSION,
      type: 'init',
      canvas: harness.canvas,
      quality: 'low',
      flags: ['webgl2-fallback'],
      dpr: 1,
      snapshots: { input: null, view: null },
      worldgen: [],
      snapshotPort,
      obs: obsPort.port,
    });

    expect(fakeScope.posted).toContainEqual({
      v: PROTOCOL_VERSION,
      type: 'fatal',
      reason: 'webgl2-unavailable',
    });
    await worker.stopAsync();
  });
});
