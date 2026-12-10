import { fromAbsS, TILE_BASE_M, type WorkerScope } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  attachCraftBoostGatesRenderBridge,
  CRAFT_BOOST_GATES_MAX_BRIDGE_ITEMS,
  createCraftBoostGatesSender,
  sanitizeBoostGateItem,
  sanitizeBoostGateItems,
} from './render-bridge.ts';
import {
  BOOST_COURSE_MAX_GATES,
  BOOST_COURSE_MIN_GATES,
  buildBoostCourse,
  createBoostCourseSession,
  loadBestCourseTimeS,
  saveBestCourseTimeS,
  stepBoostCourse,
  toRenderGates,
} from './session.ts';

describe('craft-boost-gates session & render-bridge', () => {
  it('builds deterministic 8–12 gate valley courses and tracks chord crossing + splits across s = 0', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;
    const seamOrigin = fromAbsS(C - 50, C, 0, 20);
    const elev = () => 15;

    const a = buildBoostCourse(spec, seamOrigin, elev, 0);
    const b = buildBoostCourse(spec, seamOrigin, elev, 0);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThanOrEqual(BOOST_COURSE_MIN_GATES);
    expect(a.length).toBeLessThanOrEqual(BOOST_COURSE_MAX_GATES);

    const session = createBoostCourseSession(a, null, 0);
    // Step directly across gate 0 across the ring seam without tunneling.
    const g0 = a[0];
    if (!g0) throw new Error('expected gate 0');
    const g0S = floorAbs(g0.pos.ts0, g0.pos.s, C);
    const before = fromAbsS((g0S - 40 + C) % C, C, g0.pos.u, g0.pos.h);
    const after = fromAbsS((g0S + 40) % C, C, g0.pos.u, g0.pos.h);

    const step0 = stepBoostCourse(session, before, after, C, 100);
    expect(step0.clearedGateIndex).toBe(0);
    expect(step0.boostActive).toBe(true);
    expect(session.nextIndex).toBe(1);
    expect(toRenderGates(session).map((g) => g.state)).toEqual([
      'cleared',
      'next',
      ...Array(a.length - 2).fill('upcoming'),
    ]);

    // Step cleanly through remaining gates to complete the course and set bestTimeS.
    let simT = 104;
    for (let i = 1; i < a.length; i++) {
      const gi = a[i];
      if (!gi) throw new Error('expected gate');
      const giS = floorAbs(gi.pos.ts0, gi.pos.s, C);
      const res = stepBoostCourse(
        session,
        fromAbsS((giS - 10 + C) % C, C, gi.pos.u, gi.pos.h),
        fromAbsS((giS + 10) % C, C, gi.pos.u, gi.pos.h),
        C,
        simT,
      );
      expect(res.clearedGateIndex).toBe(i);
      if (i === a.length - 1) {
        expect(res.completedCourse).toBe(true);
        expect(res.isNewBest).toBe(true);
        expect(session.bestTimeS).toBeCloseTo(simT - 100, 6);
      }
      simT += 3;
    }
  });

  it('isolates localStorage errors and verifies async MessagePort delivery, ring isolation, and clear in render-bridge', async () => {
    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadBestCourseTimeS('ring', throwingStorage)).toBeNull();
    expect(saveBestCourseTimeS('ring', 12.5, throwingStorage)).toBe(false);

    const mem = new Map<string, string>();
    const okStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    expect(saveBestCourseTimeS('amber', 42.25, okStorage)).toBe(true);
    expect(loadBestCourseTimeS('amber', okStorage)).toBe(42.25);

    expect(sanitizeBoostGateItem(null)).toBeNull();
    expect(sanitizeBoostGateItem({ pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 } })).toBeNull();
    expect(
      sanitizeBoostGateItems(
        Array.from({ length: 50 }, (_, i) => ({
          id: i,
          pos: { ts0: 0, s: i * 10, u: 0, h: 30 },
          radiusM: 200,
        })),
      ).length,
    ).toBe(CRAFT_BOOST_GATES_MAX_BRIDGE_ITEMS);

    // End-to-end async MessageChannel delivery + ring-switch isolation + clear test.
    const ch = new MessageChannel();
    const waitPortMessage = async (emit: () => void): Promise<void> => {
      let delivered = false;
      const onMessage = (): void => {
        delivered = true;
      };
      ch.port2.addEventListener('message', onMessage, { once: true });
      try {
        emit();
        await vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 });
      } finally {
        ch.port2.removeEventListener('message', onMessage);
      }
    };
    try {
      const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
      const scope = {
        addEventListener(type: string, fn: (ev: MessageEvent) => void) {
          let s = listeners.get(type);
          if (!s) {
            s = new Set();
            listeners.set(type, s);
          }
          s.add(fn);
        },
      };
      const setBoostGates = vi.fn();
      const setActive = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const { spec: otherSpec } = ringSpecFromName('lapis-reef', {});
      const hooks = attachCraftBoostGatesRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      );
      hooks.onPasses?.(
        [
          {
            name: 'craft-boost-gates',
            order: 332,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setBoostGates,
            setActive,
            setReducedMotion,
          } as never,
        ],
        spec,
      );

      for (const fn of listeners.get('message') ?? []) {
        // Malformed port message without addEventListener is safely ignored.
        fn({ data: { __arcwardCraftBoostGatesPort: true, port: {} } } as MessageEvent);
        fn({ data: { __arcwardCraftBoostGatesPort: true, port: ch.port2 } } as MessageEvent);
      }

      setBoostGates.mockClear();
      setActive.mockClear();
      setReducedMotion.mockClear();

      const sender = createCraftBoostGatesSender(ch.port1);
      await waitPortMessage(() => {
        sender.setReducedMotion(true);
      });
      expect(setReducedMotion).toHaveBeenCalledWith(true);

      const { ringKey } = await import('@arcward/ringspec');
      const keyA = ringKey(spec);
      await waitPortMessage(() => {
        sender.send(keyA, [{ id: 1, pos: { ts0: 0, s: 10, u: 0, h: 30 }, state: 'next' }], {
          active: true,
          reducedMotion: true,
        });
      });
      expect(setActive).toHaveBeenLastCalledWith(true);
      expect(setBoostGates).toHaveBeenLastCalledWith([
        {
          id: 1,
          pos: { ts0: 0, s: 10, u: 0, h: 30 },
          radiusM: 18,
          fwdS: 1,
          fwdU: 0,
          state: 'next',
        },
      ]);

      // Switching ring hides stale gates from keyA.
      hooks.onRing?.(otherSpec);
      expect(setActive).toHaveBeenLastCalledWith(false);
      expect(setBoostGates).toHaveBeenLastCalledWith([]);

      // Switching back restores keyA gates, then clear(keyA) sets active=false.
      hooks.onRing?.(spec);
      expect(setActive).toHaveBeenLastCalledWith(true);
      expect(setBoostGates).toHaveBeenCalled();

      await waitPortMessage(() => {
        sender.clear(keyA);
      });
      expect(setActive).toHaveBeenLastCalledWith(false);
      expect(setBoostGates).toHaveBeenLastCalledWith([]);

      sender.close();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });
});

function floorAbs(ts0: number, s: number, circM: number): number {
  return (((ts0 * TILE_BASE_M + s) % circM) + circM) % circM;
}
