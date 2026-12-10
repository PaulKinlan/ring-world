import { PROTOCOL_VERSION } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerFactory, WorkerKind } from '../app.ts';
import { type Skeleton, startSkeleton } from '../skeleton/wire.ts';
import craftFlag from './craft.ts';
import uiFlag from './ui-onboarding-and-privacy.ts';

class FakeWorker extends EventTarget {
  readonly kind: WorkerKind;
  readonly messages: Array<Record<string, unknown>> = [];
  terminated = false;

  constructor(kind: WorkerKind) {
    super();
    this.kind = kind;
  }

  emit(data: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }

  postMessage(data: unknown): void {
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
  }
}

function makeFakeWorkers() {
  let simW: FakeWorker | undefined;
  const workers: WorkerFactory = (kind) => {
    const w = new FakeWorker(kind);
    if (kind === 'sim') simW = w;
    return w as unknown as Worker;
  };
  return { workers, getSim: () => simW as FakeWorker };
}

let sk: Skeleton | undefined;
beforeEach(() => setTelemetry(false));
afterEach(() => {
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
});

async function waitForSelector<T extends Element>(selector: string, ms = 4_000): Promise<T> {
  return await vi.waitFor(
    () => {
      const el = document.querySelector<T>(selector);
      if (!el) throw new Error(`waiting for ${selector}`);
      return el;
    },
    { timeout: ms, interval: 5 },
  );
}

describe('?flags=craft web wiring (#331)', () => {
  it('leaves the Craft HUD hidden and KeyG inert when ?flags=no-craft opts out', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    const { workers, getSim } = makeFakeWorkers();
    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow/ba-bil',
          search: '?class=tuned&t=0.45&flags=no-craft&telemetry=off',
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
      [craftFlag, uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);

    const panel = await waitForSelector<HTMLElement>('[data-panel="craft"]');
    expect(panel.hidden).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
    expect(getSim().messages.filter((m) => m.type === 'setCraftTier')).toEqual([]);
  });

  it('switches craft tiers, exits debug fly cleanly, toggles Calm roll, and updates live telemetry', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);

    const { workers, getSim } = makeFakeWorkers();
    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow/ba-bil',
          search: '?class=tuned&t=0.45&flags=ui-onboarding-and-privacy,craft&telemetry=off',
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
      [craftFlag, uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);

    const panel = await waitForSelector<HTMLElement>('[data-panel="craft"]');
    expect(panel.hidden).toBe(false);

    const spec = sk.app.spec;
    if (!spec) throw new Error('expected ring spec');
    getSim().emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ts0: 10, s: 0, u: 0, h: 120 },
      look: [0, 0],
      timeS: 0,
      mode: 'fly',
    });

    const flycycleBtn = await waitForSelector<HTMLButtonElement>(
      '[data-panel="craft"] button[data-craft-tier="flycycle"]',
    );
    flycycleBtn.click();

    await vi.waitFor(
      () => {
        const types = getSim().messages.map((m) => m.type);
        expect(types).toContain('setCraftTier');
      },
      { interval: 5 },
    );
    const modeIdx = getSim().messages.findIndex((m) => m.type === 'setMode' && m.mode === 'walk');
    const tierIdx = getSim().messages.findIndex(
      (m) => m.type === 'setCraftTier' && m.tier === 'flycycle',
    );
    expect(modeIdx).toBeGreaterThanOrEqual(0);
    expect(tierIdx).toBeGreaterThan(modeIdx);

    // KeyG cycles Flycycle -> Ship.
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyG', bubbles: true }));
    await vi.waitFor(
      () => {
        expect(getSim().messages.some((m) => m.type === 'setCraftTier' && m.tier === 'ship')).toBe(
          true,
        );
      },
      { interval: 5 },
    );

    // Live telemetry pushed by sim renders immediately in the HUD panel.
    getSim().emit({
      v: PROTOCOL_VERSION,
      type: 'craft',
      tier: 'ship',
      mounted: true,
      speedMps: 1400,
      velS: -1395,
      velU: 0,
      velH: 25,
      altAglM: 32_000,
      energy: 0.45,
      boostActive: true,
      overWater: false,
      grounded: false,
      airDensity: 0,
      effectiveG: 0.01,
      rollRad: 0.08,
      reducedMotion: false,
    });

    await vi.waitFor(
      () => {
        const text = panel.textContent ?? '';
        expect(text).toContain('1.4 km/s · -s Anti');
        expect(text).toContain('32.0 km AGL');
        expect(text).toContain('0.00 g · Orbital float');
        expect(text).toContain('Vacuum · Ballistic');
        expect(text).toContain('45% · Boosting');
      },
      { interval: 5 },
    );

    const calmBtn = await waitForSelector<HTMLButtonElement>(
      '[data-panel="craft"] [data-action="calm-roll"]',
    );
    calmBtn.click();
    await vi.waitFor(
      () => {
        expect(
          getSim().messages.some((m) => m.type === 'setCraftOptions' && m.reducedMotion === true),
        ).toBe(true);
      },
      { interval: 5 },
    );
  });
});
