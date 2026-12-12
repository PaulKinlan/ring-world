import { AUDIO_SOUNDSCAPE_FLAG } from '@arcward/audio';
import { PROTOCOL_VERSION } from '@arcward/core';
import {
  AUDIO_CAPTIONS_STORAGE_KEY,
  AUDIO_MUTE_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_CUE_EVENT,
} from '@arcward/ui';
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
  try {
    localStorage.removeItem(AUDIO_MUTE_STORAGE_KEY);
    localStorage.removeItem(AUDIO_CAPTIONS_STORAGE_KEY);
  } catch {
    // Ignore storage restriction.
  }
  document.documentElement.removeAttribute(AUDIO_SOUNDSCAPE_ACTIVE_ATTR);
  document.documentElement.removeAttribute('data-arcward-audio-controls');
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
      { interval: 5, timeout: 15_000 },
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
      { interval: 5, timeout: 15_000 },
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
      // The sting loads lazily; in the full web run on a software GPU that takes over 1 s.
      { interval: 5, timeout: 15_000 },
    );
  });

  it('runs audio-soundscape by default on bare /, exposes HUD mute + captions toggles with persistence, and supports ?flags=no-audio-soundscape (#10443)', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);

    const workers: WorkerFactory = (kind) => new FakeWorker(kind) as unknown as Worker;

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/',
          search: '?telemetry=off',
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
    expect(sk.flags.map((f) => f.name)).toContain(AUDIO_SOUNDSCAPE_FLAG);

    const captionsPanel = await vi.waitFor(
      () => {
        const el = document.querySelector<HTMLElement>('[data-panel="audio-captions"]');
        const mute = el?.querySelector<HTMLButtonElement>('.aw-cap-mute');
        const toggle = el?.querySelector<HTMLButtonElement>('.aw-cap-toggle');
        if (!el || !mute || !toggle) throw new Error('waiting for mute and caption controls');
        return { el, mute, toggle };
      },
      { interval: 5, timeout: 15_000 },
    );

    // Bare `/` hides standalone audio mute/captions buttons while keeping captions functional (#5224).
    expect(document.documentElement.getAttribute('data-arcward-audio-controls')).toBe('off');
    const bareControls = captionsPanel.el.querySelector<HTMLElement>('.aw-cap-controls');
    expect(bareControls?.hidden).toBe(true);

    // Directional captions still render while sound controls live in Options.
    document.dispatchEvent(
      new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, {
        detail: { kind: 'rim-shear', label: 'Rim-wall shear', direction: 'left' },
      }),
    );
    expect(captionsPanel.el.textContent).toContain('Rim-wall shear');

    // Explicit `?flags=audio-soundscape` surfaces the standalone mute + captions controls.
    sk.stop();
    sk = undefined;
    document.body.replaceChildren();
    const canvasEx = document.createElement('canvas');
    const messageEx = document.createElement('div');
    document.body.append(canvasEx, messageEx);

    sk = startSkeleton(
      {
        canvas: canvasEx,
        message: messageEx,
        location: {
          pathname: '/',
          search: '?flags=audio-soundscape&telemetry=off',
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
    expect(document.documentElement.getAttribute('data-arcward-audio-controls')).toBe('on');

    const explicitPanel = await vi.waitFor(
      () => {
        const el = document.querySelector<HTMLElement>('[data-panel="audio-captions"]');
        const mute = el?.querySelector<HTMLButtonElement>('.aw-cap-mute');
        const toggle = el?.querySelector<HTMLButtonElement>('.aw-cap-toggle');
        if (!el || !mute || !toggle || mute.closest('[hidden]')) {
          throw new Error('waiting for visible explicit mute and caption controls');
        }
        return { el, mute, toggle };
      },
      { interval: 5, timeout: 15_000 },
    );

    expect(explicitPanel.mute.getAttribute('aria-pressed')).toBe('false');
    expect(explicitPanel.mute.textContent).toBe('Sound: On');
    expect(explicitPanel.toggle.getAttribute('aria-pressed')).toBe('true');

    explicitPanel.mute.click();
    expect(explicitPanel.mute.getAttribute('aria-pressed')).toBe('true');
    expect(explicitPanel.mute.textContent).toBe('Sound: Muted');
    expect(localStorage.getItem(AUDIO_MUTE_STORAGE_KEY)).toBe('muted');

    sk.stop();
    sk = undefined;
    document.body.replaceChildren();

    const canvas2 = document.createElement('canvas');
    const message2 = document.createElement('div');
    document.body.append(canvas2, message2);

    sk = startSkeleton(
      {
        canvas: canvas2,
        message: message2,
        location: {
          pathname: '/',
          search: '?flags=no-audio-soundscape&telemetry=off',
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
    expect(sk.flags.map((f) => f.name)).not.toContain(AUDIO_SOUNDSCAPE_FLAG);
    expect(document.documentElement.hasAttribute(AUDIO_SOUNDSCAPE_ACTIVE_ATTR)).toBe(false);
    const optedOutCaptions = await vi.waitFor(
      () => {
        const el = document.querySelector<HTMLElement>('[data-panel="audio-captions"]');
        if (!el) throw new Error('waiting for dormant audio-captions panel');
        return el;
      },
      { interval: 5, timeout: 15_000 },
    );
    expect(optedOutCaptions.childElementCount).toBe(0);
  });
});
