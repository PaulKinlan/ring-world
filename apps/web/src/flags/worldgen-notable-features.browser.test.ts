import { PROTOCOL_VERSION } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkerFactory, WorkerKind } from '../app.ts';
import { type Skeleton, startSkeleton } from '../skeleton/wire.ts';
import notableFeaturesFlag from './worldgen-notable-features.ts';

class FakeWorker extends EventTarget {
  readonly kind: WorkerKind;
  terminated = false;

  constructor(kind: WorkerKind) {
    super();
    this.kind = kind;
  }

  emit(data: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }

  postMessage(data: unknown): void {
    const m = data as { type?: string };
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
      queueMicrotask(() => this.emit({ v: PROTOCOL_VERSION, type: 'firstFrame' }));
    }
  }

  terminate(): void {
    this.terminated = true;
  }
}

let active: Skeleton | undefined;

afterEach(() => {
  active?.stop();
  active = undefined;
  document.body.innerHTML = '';
});

describe('worldgen-notable-features flag (Chromium)', () => {
  it('mounts debug marker overlay on ?flags=worldgen-notable-features and removes it cleanly on stop()', async () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:800px;height:600px;display:block;';
    const message = document.createElement('div');
    document.body.append(canvas, message);

    const workersByKind: Partial<Record<WorkerKind, FakeWorker>> = {};
    const workers: WorkerFactory = (kind) => {
      const w = new FakeWorker(kind);
      workersByKind[kind] = w;
      return w as unknown as Worker;
    };

    active = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/flag-marker-test/ba-bil',
          search: '?flags=worldgen-notable-features,no-ui-onboarding-and-privacy',
          hash: '',
        },
        history: { replaceState: () => {}, state: null },
        workers,
        hasWebGPU: true,
        sharedMemory: false,
        genWorkers: 1,
        telemetry: false,
        reload: null,
        dev: false,
      },
      [notableFeaturesFlag],
    );

    await active.applied;
    const overlay = document.querySelector<HTMLCanvasElement>(
      'canvas[data-flag="worldgen-notable-features"]',
    );
    expect(overlay).toBeTruthy();
    expect(Number(overlay?.style.zIndex)).toBeLessThan(10);

    // Emit a simulated sim view message so the overlay renders its badge/markers without error.
    workersByKind.sim?.emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ts0: 10, s: 12, u: 0, h: 42 },
      look: [0, 0],
    });
    await vi.waitFor(
      () => {
        expect(overlay?.width).toBeGreaterThan(0);
      },
      { interval: 5 },
    );

    active.stop();
    active = undefined;
    expect(document.querySelector('canvas[data-flag="worldgen-notable-features"]')).toBeNull();
  });
});
