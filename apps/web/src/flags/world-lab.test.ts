// Regression tests for #5661: preserve and coalesce `arcward:world-lab-apply` detail
// dispatched while the World Lab dynamic bridge import (`../world-lab/boot.ts`) is pending,
// and clear pending state cleanly on import rejection or teardown.
import type { RingSpec } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';

function makeApp(explicitFlags: readonly string[] = []): App {
  return {
    spec: { name: 'amber-reach', circumferenceM: 1_000_000 } as RingSpec,
    address: { ring: 'amber-reach', overrides: {}, flags: [...explicitFlags] },
    flags: ['world-lab'],
    started: Promise.resolve(true),
    sim: { send: vi.fn(), on: () => () => {} },
    render: { send: vi.fn(), on: () => () => {} },
    onRingChange: () => () => {},
  } as unknown as App;
}

function makeFakeDoc(): EventTarget {
  return Object.assign(new EventTarget(), {
    activeElement: null,
    documentElement: { classList: { contains: () => false } },
    body: { classList: { contains: () => false } },
    querySelector: () => null,
  });
}

async function flushMicrotasks(): Promise<void> {
  await vi.dynamicImportSettled();
  await Promise.resolve();
  await Promise.resolve();
}

const origDoc = globalThis.document;
let doc: EventTarget;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  doc = makeFakeDoc();
  globalThis.document = doc as unknown as Document;
});

afterEach(async () => {
  await flushMicrotasks();
  if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
  else globalThis.document = origDoc;
});

describe('world-lab flag pending-import event coalescing (#5661)', () => {
  it('replays arcward:world-lab-apply dispatched while explicit ?flags=world-lab import is pending', async () => {
    const replayed: unknown[] = [];
    const attachWorldLab = vi.fn(() => {
      const onApply = (ev: Event) => replayed.push((ev as CustomEvent).detail);
      doc.addEventListener('arcward:world-lab-apply', onApply);
      return () => doc.removeEventListener('arcward:world-lab-apply', onApply);
    });
    vi.doMock('../world-lab/boot.ts', () => ({ attachWorldLab }));

    const { default: worldLabFlag } = await import('./world-lab.ts');
    const app = makeApp(['world-lab']);
    const stop = worldLabFlag.apply?.(app);
    try {
      doc.dispatchEvent(
        new CustomEvent('arcward:world-lab-apply', { detail: { url: '/r/emerald-ring' } }),
      );
      await flushMicrotasks();

      expect(attachWorldLab).toHaveBeenCalledExactlyOnceWith(app, undefined);
      expect(replayed).toEqual([{ url: '/r/emerald-ring' }]);
    } finally {
      stop?.();
    }
  });

  it('coalesces a second arcward:world-lab-apply during a pending non-explicit wake-up to the latest detail', async () => {
    const replayed: unknown[] = [];
    const attachWorldLab = vi.fn(() => {
      const onApply = (ev: Event) => replayed.push((ev as CustomEvent).detail);
      doc.addEventListener('arcward:world-lab-apply', onApply);
      return () => doc.removeEventListener('arcward:world-lab-apply', onApply);
    });
    vi.doMock('../world-lab/boot.ts', () => ({ attachWorldLab }));

    const { default: worldLabFlag } = await import('./world-lab.ts');
    const app = makeApp([]);
    const stop = worldLabFlag.apply?.(app);
    try {
      doc.dispatchEvent(
        new CustomEvent('arcward:world-lab-apply', { detail: { url: '/r/first-ring' } }),
      );
      doc.dispatchEvent(
        new CustomEvent('arcward:world-lab-apply', { detail: { url: '/r/second-ring' } }),
      );
      await flushMicrotasks();

      expect(attachWorldLab).toHaveBeenCalledExactlyOnceWith(app, undefined);
      expect(replayed).toEqual([{ url: '/r/second-ring' }]);
    } finally {
      stop?.();
    }
  });

  it('preserves both openOnStart and apply detail regardless of event order while import is pending', async () => {
    const replayedA: unknown[] = [];
    const attachWorldLabA = vi.fn(() => {
      const onApply = (ev: Event) => replayedA.push((ev as CustomEvent).detail);
      doc.addEventListener('arcward:world-lab-apply', onApply);
      return () => doc.removeEventListener('arcward:world-lab-apply', onApply);
    });
    vi.doMock('../world-lab/boot.ts', () => ({ attachWorldLab: attachWorldLabA }));

    const { default: worldLabFlagA } = await import('./world-lab.ts');
    const appA = makeApp([]);
    const stopA = worldLabFlagA.apply?.(appA);
    try {
      doc.dispatchEvent(new CustomEvent('arcward:open-world-lab', { cancelable: true }));
      doc.dispatchEvent(
        new CustomEvent('arcward:world-lab-apply', { detail: { url: '/r/open-then-apply' } }),
      );
      await flushMicrotasks();

      expect(attachWorldLabA).toHaveBeenCalledExactlyOnceWith(appA, { openOnStart: true });
      expect(replayedA).toEqual([{ url: '/r/open-then-apply' }]);
    } finally {
      stopA?.();
    }

    vi.resetModules();
    const replayedB: unknown[] = [];
    const attachWorldLabB = vi.fn(() => {
      const onApply = (ev: Event) => replayedB.push((ev as CustomEvent).detail);
      doc.addEventListener('arcward:world-lab-apply', onApply);
      return () => doc.removeEventListener('arcward:world-lab-apply', onApply);
    });
    vi.doMock('../world-lab/boot.ts', () => ({ attachWorldLab: attachWorldLabB }));

    const { default: worldLabFlagB } = await import('./world-lab.ts');
    const appB = makeApp([]);
    const stopB = worldLabFlagB.apply?.(appB);
    try {
      doc.dispatchEvent(
        new CustomEvent('arcward:world-lab-apply', { detail: { url: '/r/apply-then-open' } }),
      );
      doc.dispatchEvent(new CustomEvent('arcward:open-world-lab', { cancelable: true }));
      await flushMicrotasks();

      expect(attachWorldLabB).toHaveBeenCalledExactlyOnceWith(appB, { openOnStart: true });
      expect(replayedB).toEqual([{ url: '/r/apply-then-open' }]);
    } finally {
      stopB?.();
    }
  });

  it('clears pending apply detail and openOnStart if the dynamic import fails before a later retry', async () => {
    // Case A: failed import after apply must not replay the stale apply detail on a later open retry.
    const replayedA: unknown[] = [];
    const attachWorldLabA = vi.fn(() => {
      const onApply = (ev: Event) => replayedA.push((ev as CustomEvent).detail);
      doc.addEventListener('arcward:world-lab-apply', onApply);
      return () => doc.removeEventListener('arcward:world-lab-apply', onApply);
    });
    let failedLoads = 0;
    vi.doMock('../world-lab/boot.ts', () => {
      failedLoads += 1;
      throw new Error('simulated chunk load failure');
    });

    const { default: worldLabFlagA } = await import('./world-lab.ts');
    const appA = makeApp([]);
    const stopA = worldLabFlagA.apply?.(appA);
    try {
      doc.dispatchEvent(
        new CustomEvent('arcward:world-lab-apply', { detail: { url: '/r/stale-after-failure' } }),
      );
      await flushMicrotasks();
      expect(failedLoads).toBe(1);
      expect(attachWorldLabA).not.toHaveBeenCalled();

      vi.doMock('../world-lab/boot.ts', () => ({ attachWorldLab: attachWorldLabA }));
      doc.dispatchEvent(new CustomEvent('arcward:open-world-lab', { cancelable: true }));
      await flushMicrotasks();

      expect(attachWorldLabA).toHaveBeenCalledExactlyOnceWith(appA, { openOnStart: true });
      expect(replayedA).toEqual([]);
    } finally {
      stopA?.();
    }

    // Case B: failed import after open must not leak stale openOnStart into a later apply retry.
    vi.resetModules();
    const replayedB: unknown[] = [];
    const attachWorldLabB = vi.fn(() => {
      const onApply = (ev: Event) => replayedB.push((ev as CustomEvent).detail);
      doc.addEventListener('arcward:world-lab-apply', onApply);
      return () => doc.removeEventListener('arcward:world-lab-apply', onApply);
    });
    let failedLoadsB = 0;
    vi.doMock('../world-lab/boot.ts', () => {
      failedLoadsB += 1;
      throw new Error('simulated chunk load failure');
    });

    const { default: worldLabFlagB } = await import('./world-lab.ts');
    const appB = makeApp([]);
    const stopB = worldLabFlagB.apply?.(appB);
    try {
      doc.dispatchEvent(new CustomEvent('arcward:open-world-lab', { cancelable: true }));
      await flushMicrotasks();
      expect(failedLoadsB).toBe(1);
      expect(attachWorldLabB).not.toHaveBeenCalled();

      vi.doMock('../world-lab/boot.ts', () => ({ attachWorldLab: attachWorldLabB }));
      doc.dispatchEvent(
        new CustomEvent('arcward:world-lab-apply', { detail: { url: '/r/retry-ring' } }),
      );
      await flushMicrotasks();

      expect(attachWorldLabB).toHaveBeenCalledExactlyOnceWith(appB, undefined);
      expect(replayedB).toEqual([{ url: '/r/retry-ring' }]);
    } finally {
      stopB?.();
    }
  });

  it('drops pending apply detail and skips attach/replay when stop() runs during a pending import', async () => {
    const replayed: unknown[] = [];
    const attachWorldLab = vi.fn(() => {
      const onApply = (ev: Event) => replayed.push((ev as CustomEvent).detail);
      doc.addEventListener('arcward:world-lab-apply', onApply);
      return () => doc.removeEventListener('arcward:world-lab-apply', onApply);
    });
    vi.doMock('../world-lab/boot.ts', () => ({ attachWorldLab }));

    const { default: worldLabFlag } = await import('./world-lab.ts');
    const app = makeApp(['world-lab']);
    const stop = worldLabFlag.apply?.(app);
    doc.dispatchEvent(
      new CustomEvent('arcward:world-lab-apply', { detail: { url: '/r/stopped-ring' } }),
    );
    stop?.();
    await flushMicrotasks();

    expect(attachWorldLab).not.toHaveBeenCalled();
    expect(replayed).toEqual([]);
  });
});
