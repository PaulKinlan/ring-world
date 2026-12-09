import type { RenderPass, WorkerScope } from '@arcward/core';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  collectRenderWorkerBridgeAttachers,
  composeRenderWorkerBridges,
} from './render-bridges.ts';

describe('workers/render-bridges import.meta.glob auto-discovery (#1494)', () => {
  it('discovers all existing ../*/render-bridge.ts adapters with zero missing hooks', () => {
    const attachers = collectRenderWorkerBridgeAttachers();
    // Covers caves-lighting, fauna, system-space, transit, world-markings (+ any future bridges).
    expect(attachers.length).toBeGreaterThanOrEqual(5);
    for (const fn of attachers) {
      expect(typeof fn).toBe('function');
    }
  });

  it('rejects malformed render-bridge modules missing an attach*RenderBridge export', () => {
    expect(() =>
      collectRenderWorkerBridgeAttachers({
        '../broken/render-bridge.ts': { unrelatedHelper: () => {} },
      }),
    ).toThrow(/attachRenderBridge/);
  });

  it('composes discovered bridges atop baseHooks preserving onInit, onRing, and onPasses', () => {
    const events: string[] = [];
    const scopeListeners: EventListener[] = [];
    const scope = {
      addEventListener(_type: string, fn: EventListener) {
        scopeListeners.push(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const baseHooks: RenderWorkerHooks = {
      onInit: vi.fn(() => events.push('base:init')),
      onRing: vi.fn(() => events.push('base:ring')),
      onPasses: vi.fn(() => events.push('base:passes')),
    };

    const composed = composeRenderWorkerBridges(scope, baseHooks);
    expect(scopeListeners.length).toBeGreaterThanOrEqual(4);

    const { spec } = ringSpecFromName('bridge-glob-test', { ringClass: 'small' });
    composed.onInit?.({} as Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]);
    composed.onRing?.(spec);
    composed.onPasses?.([] as readonly RenderPass[], spec);

    expect(events).toEqual(['base:init', 'base:ring', 'base:passes']);
    expect(baseHooks.onInit).toHaveBeenCalledTimes(1);
    expect(baseHooks.onRing).toHaveBeenCalledTimes(1);
    expect(baseHooks.onPasses).toHaveBeenCalledTimes(1);
  });

  it('guards nullish modules/baseHooks, ignores inherited attachRenderBridge, and isolates throwing or nullish bridges (#2087)', () => {
    expect(
      collectRenderWorkerBridgeAttachers(
        null as unknown as Readonly<Record<string, Readonly<Record<string, unknown>>>>,
      ),
    ).toEqual([]);

    // Inherited attachRenderBridge on prototype must not bypass own-property check.
    const proto = { attachRenderBridge: () => ({}) };
    const inheritedMod = Object.create(proto) as Record<string, unknown>;
    expect(() =>
      collectRenderWorkerBridgeAttachers({
        '../inherited/render-bridge.ts': inheritedMod,
      }),
    ).toThrow(/attachRenderBridge/);

    const events: string[] = [];
    const scope = {
      addEventListener() {},
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const baseHooks: RenderWorkerHooks = {
      onInit: () => events.push('base:init'),
    };

    const composed = composeRenderWorkerBridges(scope, baseHooks, {
      '../01-good/render-bridge.ts': {
        attachRenderBridge: (_s: unknown, prev: RenderWorkerHooks = {}) => ({
          ...prev,
          onInit: (d: Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]) => {
            prev.onInit?.(d);
            events.push('good1:init');
          },
        }),
      },
      '../02-throws/render-bridge.ts': {
        attachRenderBridge: () => {
          throw new Error('bridge exploded');
        },
      },
      '../03-nullish/render-bridge.ts': {
        attachRenderBridge: () => undefined as unknown as RenderWorkerHooks,
      },
      '../04-after/render-bridge.ts': {
        attachRenderBridge: (_s: unknown, prev: RenderWorkerHooks = {}) => ({
          ...prev,
          onInit: (d: Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]) => {
            prev.onInit?.(d);
            events.push('good4:init');
          },
        }),
      },
    });

    composed.onInit?.({} as Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]);
    expect(events).toEqual(['base:init', 'good1:init', 'good4:init']);

    // Nullish baseHooks does not crash composition.
    const fromNullBase = composeRenderWorkerBridges(
      scope,
      null as unknown as RenderWorkerHooks,
      {},
    );
    expect(fromNullBase).toEqual({});

    // Array modules / module entries / baseHooks / returned hooks are rejected cleanly.
    expect(
      collectRenderWorkerBridgeAttachers(
        [] as unknown as Parameters<typeof collectRenderWorkerBridgeAttachers>[0],
      ),
    ).toEqual([]);
    expect(
      collectRenderWorkerBridgeAttachers({
        '../01-arr/render-bridge.ts': [] as unknown as Readonly<Record<string, unknown>>,
      }),
    ).toEqual([]);
    const arrayEvents: string[] = [];
    const fromArrayBaseAndRet = composeRenderWorkerBridges(
      scope,
      [] as unknown as RenderWorkerHooks,
      {
        '../01-arr-ret/render-bridge.ts': {
          attachRenderBridge: () => [] as unknown as RenderWorkerHooks,
        },
        '../02-good/render-bridge.ts': {
          attachRenderBridge: (_s: unknown, prev: RenderWorkerHooks = {}) => ({
            ...prev,
            onInit: () => {
              arrayEvents.push('good:init');
            },
          }),
        },
      },
    );
    fromArrayBaseAndRet.onInit?.({} as Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]);
    expect(arrayEvents).toEqual(['good:init']);
  });
});
