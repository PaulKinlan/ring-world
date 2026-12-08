import { PROTOCOL_VERSION } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { SCENE_LUMINANCE_DATASET_KEY } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkerFactory, WorkerKind } from '../app.ts';
import { type Skeleton, startSkeleton } from '../skeleton/wire.ts';
import { buildRing } from '../world.ts';
import scrimFlag, { sceneLuminanceFromLight } from './ui-adaptive-scrim.ts';
import uiFlag from './ui-onboarding-and-privacy.ts';

class FakeWorker extends EventTarget {
  readonly kind: WorkerKind;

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

  terminate(): void {}
}

let sk: Skeleton | undefined;
afterEach(() => {
  sk?.stop();
  sk = undefined;
  delete document.documentElement.dataset[SCENE_LUMINANCE_DATASET_KEY];
  document.body.replaceChildren();
});

describe('ui-adaptive-scrim (#166)', () => {
  it('computes bounded scene luminance across lighting regimes', () => {
    expect(sceneLuminanceFromLight({ sunVisible: 0, skyLight: 0 })).toBe(0);
    expect(sceneLuminanceFromLight({ sunVisible: 1, skyLight: 1 })).toBe(1);
    expect(sceneLuminanceFromLight({ sunVisible: Number.NaN, skyLight: 0.5 })).toBeCloseTo(0.175);
  });

  it('adjusts --aw-bg-alpha across noon and night and respects artificial repairs', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);

    let simWorker: FakeWorker | undefined;
    const workers: WorkerFactory = (kind) => {
      const w = new FakeWorker(kind);
      if (kind === 'sim') simWorker = w;
      return w as unknown as Worker;
    };

    const { spec } = buildRing('amber-hollow', { ringClass: 'small' });
    const noonTimeS = timeForDayFraction(spec, 0, 0.5);
    const nightTimeS = timeForDayFraction(spec, 0, 0.0);

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow',
          search: '?class=small&flags=ui-onboarding-and-privacy,ui-adaptive-scrim',
          hash: '',
        },
        history: { state: null, replaceState: () => {} },
        workers,
        hasWebGPU: true,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag, scrimFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);

    const host = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('.aw-ui');
      if (!el) throw new Error('waiting for @arcward/ui host');
      return el;
    });

    // Night view -> low scrim alpha (near 0.76).
    simWorker?.emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ts0: 0, s: 0, u: 0, h: 2 },
      look: [0, 0],
      timeS: nightTimeS,
      mode: 'walk',
    });
    await vi.waitFor(
      () => {
        const alpha = Number(host.style.getPropertyValue('--aw-bg-alpha'));
        if (!(alpha <= 0.76)) throw new Error(`expected night scrim <= 0.76, got ${alpha}`);
      },
      { timeout: 2_000 },
    );

    // Noon view -> high scrim alpha (near 0.88).
    simWorker?.emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ts0: 0, s: 0, u: 0, h: 2 },
      look: [0, 0],
      timeS: noonTimeS,
      mode: 'walk',
    });
    await vi.waitFor(
      () => {
        const alpha = Number(host.style.getPropertyValue('--aw-bg-alpha'));
        if (!(alpha >= 0.85)) throw new Error(`expected noon scrim >= 0.85, got ${alpha}`);
      },
      { timeout: 2_000 },
    );

    // Artificial repair message fires cleanly without errors and teardown clears dataset key.
    simWorker?.emit({ v: PROTOCOL_VERSION, type: 'artificialRepairs', repairedMask: 1 });
    sk.stop();
    sk = undefined;
    expect(document.documentElement.dataset[SCENE_LUMINANCE_DATASET_KEY]).toBeUndefined();
  });
});
