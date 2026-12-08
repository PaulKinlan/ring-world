// Regression tests for #245:
// 1. ui-onboarding-and-privacy replaces the walking-skeleton hint and #skeleton-status bar
//    without suppressing real boot/no-frame warnings.
// 2. buildNavigationUrl preserves both ?telemetry= and ?q= when switching rings or classes.
import { PROTOCOL_VERSION } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkerFactory } from '../app.ts';
import { SKELETON_HINT, type Skeleton, startSkeleton } from '../skeleton/wire.ts';
import uiFlag, { buildNavigationUrl } from './ui-onboarding-and-privacy.ts';

class FakeWorker extends EventTarget {
  readonly messages: unknown[] = [];
  terminated = false;
  postMessage(data: unknown): void {
    this.messages.push(data);
    const m = data as { type?: string };
    if (m.type === 'init') {
      queueMicrotask(() => {
        this.dispatchEvent(
          new MessageEvent('message', {
            data: {
              v: PROTOCOL_VERSION,
              type: 'ready',
              adapter: { vendor: 'test', description: 'fake' },
            },
          }),
        );
      });
    }
    if (m.type === 'setRing') {
      queueMicrotask(() => {
        this.dispatchEvent(
          new MessageEvent('message', { data: { v: PROTOCOL_VERSION, type: 'firstFrame' } }),
        );
      });
    }
  }
  terminate(): void {
    this.terminated = true;
  }
}

function fakeWorkers(): WorkerFactory {
  return () => new FakeWorker() as unknown as Worker;
}

let sk: Skeleton | undefined;
beforeEach(() => setTelemetry(false));
afterEach(() => {
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 10));
}

describe('buildNavigationUrl (#245)', () => {
  const origin = 'https://arcward.app';

  it('preserves ?q=low|high and ?telemetry=off|on across class/world navigations', () => {
    expect(
      buildNavigationUrl(
        '/r/amber-hollow?class=great&flags=render-sky',
        '?q=low&flags=render-sky',
        origin,
      ),
    ).toBe('/r/amber-hollow?class=great&flags=render-sky&q=low');

    expect(
      buildNavigationUrl(
        '/r/other-ring?flags=render-sky#top',
        '?telemetry=off&q=LOW&flags=render-sky',
        origin,
      ),
    ).toBe('/r/other-ring?flags=render-sky&telemetry=off&q=low#top');
  });

  it('does not override explicit ?q= or ?telemetry= on destination and ignores invalid values', () => {
    expect(
      buildNavigationUrl('/r/other-ring?q=high&telemetry=on', '?q=low&telemetry=off', origin),
    ).toBe('/r/other-ring?q=high&telemetry=on');
    expect(buildNavigationUrl('/r/other-ring', '?q=ultra&telemetry=maybe', origin)).toBe(
      '/r/other-ring',
    );
  });
});

describe('walking-skeleton HUD suppression when @arcward/ui flag is active (#245)', () => {
  it('suppresses SKELETON_HINT and #skeleton-status when ui-onboarding-and-privacy is enabled', async () => {
    expect(uiFlag.replacesSkeletonHud).toBe(true);
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:320px;height:200px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow',
          search: '?flags=ui-onboarding-and-privacy',
          hash: '',
        },
        history: { state: null, replaceState: () => {} },
        workers: fakeWorkers(),
        hasWebGPU: true,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    await sk.app.firstFrame;
    await flushMicrotasks();

    expect(document.getElementById('skeleton-status')).toBeNull();
    expect(message.hidden).toBe(true);
    expect(message.textContent).not.toBe(SKELETON_HINT);
  });

  it('still shows SKELETON_HINT and #skeleton-status when no replacing overlay flag is active', async () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:320px;height:200px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    sk = startSkeleton(
      {
        canvas,
        message,
        location: { pathname: '/r/amber-hollow', search: '', hash: '' },
        history: { state: null, replaceState: () => {} },
        workers: fakeWorkers(),
        hasWebGPU: true,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    await sk.app.firstFrame;
    await flushMicrotasks();

    expect(document.getElementById('skeleton-status')).not.toBeNull();
    expect(message.hidden).toBe(false);
    expect(message.textContent).toBe(SKELETON_HINT);
  });
});
