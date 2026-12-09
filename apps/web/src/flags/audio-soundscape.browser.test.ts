import { AUDIO_SOUNDSCAPE_FLAG } from '@arcward/audio';
import { PROTOCOL_VERSION } from '@arcward/core';
import { AUDIO_SOUNDSCAPE_CUE_EVENT } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkerFactory, WorkerKind } from '../app.ts';
import { type Skeleton, startSkeleton } from '../skeleton/wire.ts';
import soundscapeFlag from './audio-soundscape.ts';
import stingsFlag from './audio-stings.ts';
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
  document.body.replaceChildren();
});

describe('audio-soundscape browser flag (#178)', () => {
  it('mounts directional captions under ?flags=audio-soundscape and renders live cues cleanly', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);

    const workers: WorkerFactory = (kind) => new FakeWorker(kind) as unknown as Worker;

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow/ba-bil',
          search: `?flags=ui-onboarding-and-privacy,${AUDIO_SOUNDSCAPE_FLAG}&telemetry=off`,
          hash: '',
        },
        history: { replaceState: () => {}, state: null },
        workers,
        hasWebGPU: true,
        workerFlags: [],
        dev: false,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag, soundscapeFlag],
    );

    await expect(sk.app.started).resolves.toBe(true);
    await expect(sk.applied).resolves.toBe(true);

    const captionsPanel = await vi.waitFor(
      () => {
        const el = document.querySelector<HTMLElement>('[data-panel="audio-captions"]');
        if (!el) throw new Error('waiting for audio-captions panel');
        return el;
      },
      { interval: 5 },
    );

    document.dispatchEvent(
      new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, {
        detail: {
          kind: 'rim-shear',
          label: 'Rim-wall shear',
          direction: 'right',
        },
      }),
    );

    expect(captionsPanel.textContent).toContain('Rim-wall shear');
    expect(captionsPanel.textContent).toContain('RIGHT');

    document.dispatchEvent(
      new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, {
        detail: {
          kind: 'waterfall-roar',
          label: 'Waterfall cascading',
          direction: 'left',
        },
      }),
    );

    expect(captionsPanel.textContent).toContain('Waterfall cascading');
    expect(captionsPanel.textContent).toContain('LEFT');
  });

  it('forwards ?flags=audio-stings discovery captions into [data-panel="audio-captions"] (#1537)', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);

    let simWorker: FakeWorker | undefined;
    const workers: WorkerFactory = (kind) => {
      const w = new FakeWorker(kind);
      if (kind === 'sim') simWorker = w;
      return w as unknown as Worker;
    };

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow/ba-bil',
          search: '?flags=ui-onboarding-and-privacy,audio-stings&telemetry=off',
          hash: '',
        },
        history: { replaceState: () => {}, state: null },
        workers,
        hasWebGPU: true,
        workerFlags: [],
        dev: false,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag, stingsFlag],
    );

    await expect(sk.app.started).resolves.toBe(true);
    await expect(sk.applied).resolves.toBe(true);

    const captionsPanel = await vi.waitFor(
      () => {
        const el = document.querySelector<HTMLElement>('[data-panel="audio-captions"]');
        if (!el) throw new Error('waiting for audio-captions panel');
        return el;
      },
      { interval: 5 },
    );

    simWorker?.emit({
      v: PROTOCOL_VERSION,
      type: 'discovery',
      kind: 'ruin',
      id: 'ruin-test-1',
    });

    await vi.waitFor(
      () => {
        expect(captionsPanel.textContent).toContain('Discovery');
      },
      { interval: 5 },
    );
  });
});
