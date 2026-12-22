// The real keys with the real HUD mounted: a gesture must reach the friend, and must not do
// anything else. (Bare digits switch the ring class, and the HUD hears every key first.)
import { PROTOCOL_VERSION, type RingPos } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkerFactory } from '../app.ts';
import instantSwitchFlag from '../flags/instant-class-switch.ts';
import uiFlag from '../flags/ui-onboarding-and-privacy.ts';
import { type Skeleton, startSkeleton } from '../skeleton/wire.ts';
import { attachSharedMoments, type SharedMomentsController } from './boot.ts';

class FakeWorker extends EventTarget {
  readonly kind: string;
  constructor(kind: string) {
    super();
    this.kind = kind;
  }
  #emit(data: unknown): void {
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data })));
  }
  postMessage(data: unknown): void {
    const type = (data as { type?: string }).type;
    if (type === 'init' && this.kind !== 'gen') {
      this.#emit({
        v: PROTOCOL_VERSION,
        type: 'ready',
        adapter: { vendor: 'test', description: 'fake' },
      });
    }
    if (type === 'setRing' && this.kind === 'render') {
      this.#emit({ v: PROTOCOL_VERSION, type: 'firstFrame' });
    }
  }
  terminate(): void {}
}

const WAIT = { timeout: 15_000, interval: 5 } as const;
let sk: Skeleton | undefined;
let moments: SharedMomentsController | undefined;

beforeEach(() => setTelemetry(false));
afterEach(async () => {
  moments?.stop();
  moments = undefined;
  await sk?.stopAsync?.();
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
});

function press(code: string, key: string, shiftKey = false): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { code, key, shiftKey, bubbles: true, cancelable: true });
  document.body.dispatchEvent(e);
  return e;
}

it('waves and holds up a light with the HUD mounted, and leaves the ring alone', async () => {
  const canvas = document.createElement('canvas');
  const message = document.createElement('div');
  document.body.append(canvas, message);
  const workers: WorkerFactory = (kind) => new FakeWorker(kind) as unknown as Worker;
  sk = startSkeleton(
    {
      canvas,
      message,
      location: {
        pathname: '/w/amber-hollow',
        search: '?class=great&flags=ui-onboarding-and-privacy,instant-class-switch&q=low',
        hash: '',
      },
      history: { state: null, replaceState: () => {} },
      workers,
      hasWebGPU: true,
      sharedMemory: false,
      telemetry: false,
      dev: false,
      reload: null,
      genWorkers: 1,
    },
    [instantSwitchFlag, uiFlag],
  );
  expect(await sk.app.started).toBe(true);
  expect(await sk.applied).toBe(true);
  await vi.waitFor(() => {
    if (!document.querySelector('[data-panel="ring-picker"] select')) throw new Error('no HUD yet');
  }, WAIT);

  const { app } = sk;
  const here = app.readCurrentView?.()?.pos as RingPos;
  const setEmote = vi.fn();
  const friend = {
    entityId: 7,
    actorKind: 'human',
    emote: 'none',
    pos: { ...here, s: here.s + 5 },
  };
  moments = attachSharedMoments(
    app,
    {
      client: { actors: () => [friend] },
      status: () => ({ visibility: 'public' }),
      setEmote,
    } as unknown as Parameters<typeof attachSharedMoments>[1],
    { manual: true },
  );
  moments.step();

  const before = app.spec;
  expect(press('Semicolon', ';').defaultPrevented).toBe(true);
  expect(setEmote).toHaveBeenLastCalledWith('wave', expect.any(Number));
  expect(press('Semicolon', ':', true).defaultPrevented).toBe(true);
  expect(setEmote).toHaveBeenLastCalledWith('beacon', expect.any(Number));
  expect(setEmote).toHaveBeenCalledTimes(2);
  expect(app.spec).toBe(before);

  // The HUD really is listening: a digit is its key, and is not a gesture.
  expect(press('Digit2', '2').defaultPrevented).toBe(true);
  expect(setEmote).toHaveBeenCalledTimes(2);
});
