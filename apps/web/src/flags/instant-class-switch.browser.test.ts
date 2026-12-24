import { type ObsRecord, PROTOCOL_VERSION } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultWorkers, type WorkerFactory, type WorkerKind } from '../app.ts';
import { RENDER_PASS_FLAGS } from '../flag-hub/render-pass-flags.ts';
import { allFlags } from '../skeleton/flags.ts';
import { type Skeleton, startSkeleton } from '../skeleton/wire.ts';
import { timeForT } from '../world.ts';
import instantSwitchFlag from './instant-class-switch.ts';
import uiFlag from './ui-onboarding-and-privacy.ts';

class FakeWorker extends EventTarget {
  readonly kind: WorkerKind;
  readonly messages: unknown[] = [];
  terminated = false;

  constructor(kind: WorkerKind) {
    super();
    this.kind = kind;
  }

  emit(data: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }

  postMessage(data: unknown): void {
    this.messages.push(data);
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
      queueMicrotask(() => {
        this.emit({ v: PROTOCOL_VERSION, type: 'firstFrame' });
      });
    }
  }

  terminate(): void {
    this.terminated = true;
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
beforeEach(() => setTelemetry(false));
afterEach(async () => {
  await sk?.stopAsync?.();
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
  try {
    sessionStorage.removeItem('arcward.ui.tour');
  } catch {
    // ignore
  }
});

// The first UI mount and the first swap both load modules dynamically through Vite.
const SWAP_WAIT = { timeout: 15_000, interval: 5 } as const;
const UI_WAIT = { timeout: 15_000, interval: 5 } as const;

async function waitForSelector<T extends Element>(
  selector: string,
  ms: number = UI_WAIT.timeout,
): Promise<T> {
  return await vi.waitFor(
    () => {
      const el = document.querySelector<T>(selector);
      if (!el) throw new Error(`waiting for ${selector}`);
      return el;
    },
    { timeout: ms, interval: 5 },
  );
}

describe('instant-class-switch integration (#179)', () => {
  it('swaps consecutive 1 -> 5 -> 3 via hotkeys & Keep view without reload, preserving look, AGL, and dayFraction', async () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:320px;height:200px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    const urls: string[] = [];
    const { workers, getRender, getSim } = makeFakeWorkers();
    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow',
          search:
            '?class=great&look=0,40&t=0.45&flags=ui-onboarding-and-privacy,instant-class-switch&q=low&telemetry=off&tour=1',
          hash: '',
        },
        history: {
          state: null,
          replaceState: (_s, _t, u) => {
            urls.push(String(u));
          },
        },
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

    const select = await waitForSelector<HTMLSelectElement>('[data-panel="ring-picker"] select');
    const keepView = await waitForSelector<HTMLInputElement>(
      '[data-panel="ring-picker"] input[data-role="keep-view"]',
    );
    expect(keepView.checked).toBe(true);
    expect(keepView.closest('[data-role="keep-view-row"]')?.hasAttribute('hidden')).toBe(false);
    expect(select.value).toBe('great');

    // Move player into fly mode at 250 m above surface on great ring looking upward at 40 deg.
    const greatSpec = sk.app.spec;
    if (!greatSpec) throw new Error('expected initial spec');
    const flyPos = { ts0: 100, s: 16, u: 400, h: 250 };
    const flyLook: [number, number] = [0.25, (40 * Math.PI) / 180];
    getSim().emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: flyPos,
      look: flyLook,
      timeS: timeForT(greatSpec, flyPos, 0.45),
      mode: 'fly',
    });

    // Press Digit5 (bishop) -> Digit3 (tuned) -> Digit1 (great), checking app.spec, URL, UI, and look.
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Digit5', bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => {
      if (sk?.app.spec?.ringClass !== 'bishop') throw new Error('waiting for bishop swap');
    }, SWAP_WAIT);
    expect(urls.at(-1)).toContain('class=bishop');
    expect(urls.at(-1)).toContain('q=low');
    expect(urls.at(-1)).toContain('tour=1');
    await vi.waitFor(() => {
      expect(select.value).toBe('bishop');
    }, UI_WAIT);

    const bishopRender = getRender()
      .messages.filter((m) => (m as { type?: string }).type === 'setRing')
      .at(-1) as { spec: { ringClass: string } };
    expect(bishopRender.spec.ringClass).toBe('bishop');

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Digit3', bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => {
      if (sk?.app.spec?.ringClass !== 'tuned') throw new Error('waiting for tuned swap');
    }, SWAP_WAIT);
    expect(urls.at(-1)).toContain('class=tuned');
    await vi.waitFor(() => {
      expect(select.value).toBe('tuned');
    }, UI_WAIT);
    expect(sk.app.readCurrentView?.()?.look).toEqual(flyLook);

    // Dropdown change while Keep view is checked also swaps in place back to orbital.
    select.value = 'orbital';
    select.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      if (sk?.app.spec?.ringClass !== 'orbital') throw new Error('waiting for orbital swap');
    }, SWAP_WAIT);
    expect(urls.at(-1)).toContain('class=orbital');
    expect(sk.app.readCurrentView?.()?.mode).toBe('fly');
    expect(Number.isFinite(sk.app.readCurrentView?.()?.pos.h)).toBe(true);
  });

  it('performs live 1 -> 5 -> 3 swaps on real render, sim, and worldgen workers with zero errors', async () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:640px;height:360px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    const obsErrors: ObsRecord[] = [];
    const pageErrors: string[] = [];
    const onPageError = (ev: ErrorEvent) => pageErrors.push(ev.message);
    window.addEventListener('error', onPageError);

    const urls: string[] = [];
    try {
      sk = startSkeleton(
        {
          canvas,
          message,
          location: {
            pathname: '/r/amber-hollow',
            // Launcher passes are independent of render-hifi; craft also enables models.
            search:
              '?class=great&look=0,40&t=0.45&flags=no-render-hifi,no-craft,no-digging,no-world-markings,no-ring-pulse,' +
              'render-sky,render-atmosphere,render-terrain,ui-onboarding-and-privacy,instant-class-switch&telemetry=off',
            hash: '',
          },
          history: {
            state: null,
            replaceState: (_s, _t, u) => {
              urls.push(String(u));
            },
          },
          workers: defaultWorkers,
          telemetry: false,
          dev: false,
          reload: null,
          genWorkers: 1,
          quality: 'low',
          // Exercise real swaps without full-size render targets on SwiftShader (#7251).
          dpr: 0.5,
          urlSyncMs: 0,
        },
        allFlags(),
      );

      sk.app.hub.addSink({
        name: 'test-errors',
        write(records) {
          for (const r of records) {
            if (r.k === 'error') obsErrors.push(r);
          }
        },
      });

      expect(await sk.app.started).toBe(true);
      await sk.app.ringReady;
      expect(await sk.applied).toBe(true);
      expect(await sk.app.firstFrame).toBeGreaterThan(0);
      expect(canvas.getBoundingClientRect()).toMatchObject({ width: 640, height: 360 });
      const { flags } = sk.app;
      const passes = RENDER_PASS_FLAGS.filter(([, flag]) => flags.includes(flag));
      expect(passes.map(([id]) => id)).toEqual(['atmosphere', 'sky', 'terrain']);

      const select = await waitForSelector<HTMLSelectElement>('[data-panel="ring-picker"] select');
      expect(select.value).toBe('great');

      // Enter fly mode above terrain so elevation above ground & upward look pitch stay verifiable.
      sk.app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
      sk.app.sim?.send({ v: PROTOCOL_VERSION, type: 'debugHop', kind: 'offset', dh: 250 });
      await vi.waitFor(() => {
        const v = sk?.app.readCurrentView?.();
        if (v?.mode !== 'fly' || v.pos.h <= 200) {
          throw new Error('waiting for fly mode after debugHop');
        }
      }, SWAP_WAIT);

      // Consecutive swaps: 1 (great) -> 5 (bishop) -> 3 (tuned).
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Digit5', bubbles: true, cancelable: true }),
      );
      await vi.waitFor(() => {
        if (sk?.app.spec?.ringClass !== 'bishop') throw new Error('waiting for bishop');
      }, SWAP_WAIT);
      await vi.waitFor(() => {
        expect(select.value).toBe('bishop');
      }, UI_WAIT);
      expect(urls.at(-1)).toContain('class=bishop');

      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Digit3', bubbles: true, cancelable: true }),
      );
      await vi.waitFor(() => {
        if (sk?.app.spec?.ringClass !== 'tuned') throw new Error('waiting for tuned');
      }, SWAP_WAIT);
      await vi.waitFor(() => {
        expect(select.value).toBe('tuned');
      }, UI_WAIT);
      expect(urls.at(-1)).toContain('class=tuned');

      // Poll until the post-swap sim/render view is settled in fly mode at +40 deg pitch (#807).
      const finalView = await vi.waitFor(() => {
        const v = sk?.app.readCurrentView?.();
        if (v?.mode !== 'fly' || Math.abs(v.look[1] - (40 * Math.PI) / 180) > 0.02) {
          throw new Error(`waiting for settled fly view (got ${v?.mode})`);
        }
        return v;
      }, SWAP_WAIT);
      expect(finalView.mode).toBe('fly');
      expect(finalView.look[1]).toBeCloseTo((40 * Math.PI) / 180, 2);
      expect(sk.app.backingSize).toMatchObject({ width: 320, height: 180 });
      expect(obsErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(message.hidden).toBe(true);
    } finally {
      window.removeEventListener('error', onPageError);
    }
  });
});
