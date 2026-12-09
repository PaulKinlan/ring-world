import type { RenderPass, WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { FAUNA_GUIDE_ACTION_EVENT, FAUNA_GUIDE_EVENT, type FaunaGuideDetail } from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachFaunaExperience, FAUNA_STATE_EVENT } from './boot.ts';
import { attachFaunaRenderBridge, type FaunaRenderBatch } from './render-bridge.ts';

function makeFakeApp(initialName = 'amber-arc') {
  let spec = ringSpecFromName(initialName).spec;
  let pos = { ts0: 20, s: 16, u: 0, h: 20 };
  let timeS = 43_200;
  let ringListener: ((next: AppRingUpdate) => void) | null = null;

  const app = {
    get spec() {
      return spec;
    },
    flags: ['fauna'],
    readLiveView: () => ({
      tick: 1,
      pos,
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos,
      look: [0, 0] as const,
      timeS,
      mode: 'walk' as const,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    setPos(next: { ts0: number; s: number; u: number; h: number }) {
      pos = next;
    },
    setTimeS(next: number) {
      timeS = next;
    },
    swapRing(name: string) {
      spec = ringSpecFromName(name).spec;
      ringListener?.({
        spec,
        address: {
          ring: name,
          overrides: {},
          flags: ['fauna'],
        } as unknown as AppRingUpdate['address'],
        spawn: pos,
        look: [0, 0],
        timeS,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

describe('fauna/boot & render-bridge (#1356)', () => {
  it('populates worldgen fauna, bridges MessagePort batches to FaunaPass, and cleans up on stop()', async () => {
    const { app, setPos, swapRing } = makeFakeApp('verdant-halo');
    const channel = new MessageChannel();

    const scopeListeners = new Set<(ev: MessageEvent) => void>();
    const fakeScope = {
      addEventListener: (type: string, fn: (ev: MessageEvent) => void) => {
        if (type === 'message') scopeListeners.add(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const batches: Array<FaunaRenderBatch | null> = [];
    const fakePass: RenderPass & { setFaunaBatch(b: FaunaRenderBatch | null): void } = {
      name: 'fauna',
      order: 250,
      setFaunaBatch(b) {
        batches.push(b);
      },
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };

    const hooks = attachFaunaRenderBridge(fakeScope);
    if (!app.spec) throw new Error('expected ring spec');
    hooks.onPasses?.([fakePass], app.spec);

    // Hand port2 to render-bridge worker hook just like configure() does.
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardFaunaPort: true, port: channel.port2 } } as MessageEvent);
    }

    const ctrl = attachFaunaExperience(app, {
      renderPort: channel.port1,
      intervalMs: 60_000,
    });

    const snap = ctrl.snapshot;
    expect(snap).not.toBeNull();
    expect(snap?.active).toBe(true);
    expect(snap?.speciesCount).toBeGreaterThan(0);
    expect(snap?.creatureCount).toBeGreaterThan(0);
    expect(snap?.unlockedAudio).toBe(false);

    ctrl.unlockAudio();
    const afterUnlock = ctrl.stepNow();
    expect(afterUnlock?.unlockedAudio).toBe(true);

    // Wait briefly for MessagePort delivery into FaunaPass mock.
    await new Promise((r) => setTimeout(r, 25));
    expect(batches.some((b) => b !== null && b.count > 0)).toBe(true);

    // Non-finite view position must keep last valid snapshot cleanly without throwing.
    setPos({ ts0: Number.NaN, s: 0, u: 0, h: 0 });
    expect(ctrl.stepNow()).not.toBeNull();

    // Restore valid pose, verify ring hot-swap + scatter + stop().
    setPos({ ts0: 20, s: 16, u: 0, h: 20 });
    expect(ctrl.triggerScatter(400)).toBeGreaterThanOrEqual(0);
    const prevKey = afterUnlock?.ringKey;
    swapRing('amber-arc');
    const swapped = ctrl.stepNow();
    expect(swapped?.ringKey).not.toBe(prevKey);

    expect(FAUNA_STATE_EVENT).toBe('arcward:fauna');
    ctrl.stop();
    await new Promise((r) => setTimeout(r, 25));
    expect(batches[batches.length - 1]).toBeNull();
    expect(ctrl.snapshot).toBeNull();
  });

  it('meets <= 0.50 ms/tick main-thread bridge CPU budget (<= 5.0 ms CI 10x cap) via measureBudget', async () => {
    const { app } = makeFakeApp('amber-arc');
    const ctrl = attachFaunaExperience(app, { intervalMs: 60_000 });
    expect(ctrl.snapshot?.creatureCount).toBeGreaterThan(0);

    const measured = await measureBudget(
      () => {
        ctrl.stepNow();
      },
      { warmups: 5, rounds: 30 },
    );

    console.log(
      `[web-fauna-flag] stepNow=${measured.ms.toFixed(4)} ms (norm ${measured.normalisedMs.toFixed(4)} ms, factor ${measured.runnerFactor.toFixed(2)}, real budget 0.50 ms)`,
    );
    expect(measured.normalisedMs).toBeLessThan(5.0);
    ctrl.stop();
  });

  it('wires Creature Field Guide events and Quiet Observe state cleanly through attachFaunaExperience', () => {
    const { app } = makeFakeApp('verdant-halo');
    const docListeners = new Map<string, Set<EventListener>>();
    const guideEvents: FaunaGuideDetail[] = [];
    const doc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
      addEventListener(type: string, fn: EventListener) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        if (ev.type === FAUNA_GUIDE_EVENT) {
          guideEvents.push((ev as CustomEvent<FaunaGuideDetail>).detail);
        }
        for (const fn of docListeners.get(ev.type) ?? []) {
          fn(ev);
        }
        return true;
      },
    } as unknown as Document;

    const ctrl = attachFaunaExperience(app, {
      doc,
      intervalMs: 60_000,
      guideStorage: null,
      discoverRadiusM: 400,
    });
    expect(guideEvents.length).toBeGreaterThanOrEqual(1);
    expect(guideEvents.at(-1)?.active).toBe(true);
    expect(ctrl.quietObserve).toBe(false);

    doc.dispatchEvent(
      new CustomEvent(FAUNA_GUIDE_ACTION_EVENT, {
        detail: { action: 'quiet-observe', enabled: true },
      }),
    );
    expect(ctrl.quietObserve).toBe(true);
    expect(guideEvents.at(-1)?.quietObserve).toBe(true);

    ctrl.stop();
    expect(guideEvents.at(-1)?.active).toBe(false);
    expect(guideEvents.at(-1)?.species).toEqual([]);
  });
});
