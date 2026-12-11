import {
  MODEL_MANIFEST_VERSION,
  type ModelManifest,
  PROTOCOL_VERSION,
  type RenderPass,
} from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerFactory, WorkerKind } from '../app.ts';
import { attachModels, type ModelsController } from '../models/boot.ts';
import {
  attachModelsRenderBridge,
  isModelsPortMessage,
  type ModelsPassTaker,
} from '../models/render-bridge.ts';
import { type Skeleton, startSkeleton } from '../skeleton/wire.ts';
import modelsFlag from './models.ts';

class FakeWorker extends EventTarget {
  readonly kind: WorkerKind;
  readonly messages: Array<Record<string, unknown>> = [];
  modelsPort: MessagePort | null = null;
  terminated = false;

  constructor(kind: WorkerKind) {
    super();
    this.kind = kind;
  }

  emit(data: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }

  postMessage(data: unknown): void {
    if (isModelsPortMessage(data)) {
      this.modelsPort = data.port;
    }
    const m = data as Record<string, unknown>;
    this.messages.push(m);
    if (m.type === 'init' && (this.kind === 'render' || this.kind === 'sim')) {
      queueMicrotask(() => {
        this.emit({
          v: PROTOCOL_VERSION,
          type: 'ready',
          adapter: { vendor: 'test', description: 'fake' },
        });
      });
    }
    if (m.type === 'setRing' && this.kind === 'render') {
      queueMicrotask(() => {
        this.emit({ v: PROTOCOL_VERSION, type: 'firstFrame' });
      });
    }
  }

  terminate(): void {
    this.terminated = true;
    try {
      this.modelsPort?.close();
    } catch {
      // Ignore already-closed ports.
    }
  }
}

function makeFakeWorkers() {
  let renderW: FakeWorker | undefined;
  let simW: FakeWorker | undefined;
  const workers: WorkerFactory = (kind) => {
    const w = new FakeWorker(kind);
    if (kind === 'render') renderW = w;
    if (kind === 'sim') simW = w;
    return w as unknown as Worker;
  };
  return {
    workers,
    getRender: () => renderW as FakeWorker,
    getSim: () => simW as FakeWorker,
  };
}

let sk: Skeleton | undefined;
let ctrl: ModelsController | undefined;

beforeEach(() => setTelemetry(false));
afterEach(() => {
  ctrl?.stop();
  ctrl = undefined;
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
});

describe('?flags=models web integration (#1116)', () => {
  it('changes nothing and transfers no models port with ?flags=no-models', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    const { workers, getRender } = makeFakeWorkers();
    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow/ba-bil',
          search: '?class=small&t=0.4&telemetry=off&flags=no-models',
          hash: '',
        },
        workers,
        hasWebGPU: true,
        sharedMemory: false,
        telemetry: false,
        dev: false,
        reload: null,
        genWorkers: 1,
      },
      [modelsFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    expect(getRender().modelsPort).toBeNull();
    expect(getRender().messages.some((m) => isModelsPortMessage(m))).toBe(false);
  });

  it('transfers the models port when ?flags=models is on and streams known ruin instances to ModelPass', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    const { workers, getRender, getSim } = makeFakeWorkers();
    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow/ba-bil',
          search: '?class=small&t=0.4&flags=models&telemetry=off',
          hash: '',
        },
        workers,
        hasWebGPU: true,
        sharedMemory: false,
        telemetry: false,
        dev: false,
        reload: null,
        genWorkers: 1,
      },
      [modelsFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    expect(getRender().modelsPort).not.toBeNull();

    // Verify full end-to-end site packing -> MessagePort -> render-worker bridge -> ModelPass taker.
    const spec = sk.app.spec;
    if (!spec) throw new Error('expected ring spec');
    const channel = new MessageChannel();
    const fakeScope = new EventTarget();
    const hooks = attachModelsRenderBridge(fakeScope as unknown as Worker);

    let drawnCount = 0;
    const fakeModelPass: RenderPass & ModelsPassTaker = {
      name: 'models',
      order: 230,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setInstances(_packed, count) {
        drawnCount = count;
      },
    };
    fakeScope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardModelsPort: true, port: channel.port2 },
      }),
    );
    hooks.onPasses?.([fakeModelPass], spec);

    const testManifest: ModelManifest = {
      version: MODEL_MANIFEST_VERSION,
      models: [
        {
          id: 'ruin/arch',
          kind: 'ruin',
          file: 'ruin/arch.12345678.glb',
          bytes: 4096,
          vertexCount: 48,
          lods: [
            { firstIndex: 0, indexCount: 120, maxDistanceM: 80 },
            { firstIndex: 120, indexCount: 60, maxDistanceM: 320 },
            { firstIndex: 180, indexCount: 24, maxDistanceM: 1200 },
          ],
          boundsM: { min: [-2, 0, -2], max: [2, 6, 2], radius: 4 },
          materials: ['stone'],
        },
      ],
    };

    const spawn = { ts0: 20, s: 10, u: 0, h: 12 };
    getSim().emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: spawn,
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
    });

    ctrl = attachModels(sk.app, {
      renderPort: channel.port1,
      fetchManifest: async () => testManifest,
      tileLevel: 2,
      radiusM: 256,
      queryModelSites: (_ctx, key) => ({
        key,
        sites:
          key.ts === 5 && key.tu === 0
            ? [
                {
                  modelKind: 'ruin',
                  pos: { ts0: 20, s: 30, u: 5, h: 12 },
                  yawRad: 0.2,
                  scale: 1,
                  seed: 3,
                },
              ]
            : [],
      }),
    });

    await ctrl.ready;
    await vi.waitFor(
      () => {
        expect(drawnCount).toBe(1);
      },
      { interval: 5, timeout: 10_000 },
    );

    ctrl.stop();
    await vi.waitFor(
      () => {
        expect(drawnCount).toBe(0);
      },
      { interval: 5, timeout: 10_000 },
    );
    channel.port2.close();
  });

  it('fetches real /assets/models/manifest.json and streams real worldgen ruin sites at a known ruin address', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    const { workers, getSim } = makeFakeWorkers();
    // Omit `[modelsFlag]` here so `startSkeleton` does not spawn a second competing real
    // `site-worker.ts` alongside the explicit `attachModels` under test (#5082).
    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/kulnon-berosrus/ba-bil/-127.501,11.763',
          search: '?t=0.42&look=0,-4&class=small&flags=models&telemetry=off',
          hash: '',
        },
        workers,
        hasWebGPU: true,
        sharedMemory: false,
        telemetry: false,
        dev: false,
        reload: null,
        genWorkers: 1,
      },
      [],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    const spec = sk.app.spec;
    if (!spec) throw new Error('expected ring spec');

    const channel = new MessageChannel();
    const fakeScope = new EventTarget();
    const hooks = attachModelsRenderBridge(fakeScope as unknown as Worker);

    const received: { manifest: ModelManifest | null; baseUrl?: string } = { manifest: null };
    let drawnCount = 0;
    const fakeModelPass: RenderPass & ModelsPassTaker = {
      name: 'models',
      order: 230,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setManifest(m, opts) {
        received.manifest = m;
        received.baseUrl = opts?.baseUrl;
      },
      setInstances(_packed, count) {
        drawnCount = count;
      },
    };
    fakeScope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardModelsPort: true, port: channel.port2 },
      }),
    );
    hooks.onPasses?.([fakeModelPass], spec);

    // Emit the initial view from the parsed ruin-adjacent address.
    const snap = sk.app.readCurrentView?.();
    if (!snap) throw new Error('expected initial view snapshot');
    getSim().emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: snap.pos,
      look: [snap.look[0], snap.look[1]],
      timeS: snap.timeS,
      mode: 'walk',
    });

    // Use real default fetch('/assets/models/manifest.json') and real default modelSitesFor!
    ctrl = attachModels(sk.app, { renderPort: channel.port1 });
    await ctrl.ready;

    await vi.waitFor(
      () => {
        expect(received.manifest).not.toBeNull();
        expect(received.baseUrl).toBe('/assets/models/');
        expect(drawnCount).toBeGreaterThanOrEqual(3);
      },
      // Give real `site-worker.ts` cold-bundling + worldgen ruin streaming headroom under full parallel Chromium runs (#5082).
      { interval: 5, timeout: 20_000 },
    );
    expect(received.manifest?.models.some((m) => m.kind === 'ruin')).toBe(true);

    ctrl.stop();
    await vi.waitFor(
      () => {
        expect(drawnCount).toBe(0);
      },
      { interval: 5, timeout: 10_000 },
    );
    channel.port2.close();
  }, 30_000);
});
