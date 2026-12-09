import { parseFlags } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import ringworldFlightFlag, { RINGWORLD_FLIGHT_FLAG } from '../flags/ringworld-flight.ts';
import { allFlags, type FeatureFlag, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachRingworldFlight, type RingworldFlightEventDetail } from './boot.ts';
import {
  applyRingworldFlightConfigure,
  discoverFlightSiblingFlags,
  flightFlagByName,
  RINGWORLD_FLIGHT_EVENT,
  RINGWORLD_FLIGHT_FLAGS,
  RINGWORLD_FLIGHT_WORKER_FLAGS,
  resolveRingworldFlightPlan,
} from './compose.ts';

function makeStubFlag(
  name: string,
  hooks: {
    configure?: (opts: AppOptions) => (() => void) | undefined;
    apply?: (app: App) => (() => void) | undefined;
  } = {},
): FeatureFlag {
  return {
    name,
    task: `stub-${name}`,
    turnsOn: `Stub ${name}`,
    ...(hooks.configure ? { configure: hooks.configure } : {}),
    ...(hooks.apply ? { apply: hooks.apply } : {}),
  };
}

function makeFakeApp(flags: readonly string[] = [RINGWORLD_FLIGHT_FLAG]): App {
  const { spec } = ringSpecFromName('amber-reach', { ringClass: 'tuned' });
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [...flags] },
    flags: [...flags],
  } as unknown as App;
}

describe('?flags=ringworld-flight composite showcase bundle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers uniquely in allFlags(), stays off bare /, and avoids self/umbrella recursion', () => {
    const registered = allFlags();
    const matches = registered.filter((f) => f.name === RINGWORLD_FLIGHT_FLAG);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toBe(ringworldFlightFlag);

    expect(SKELETON_DEFAULT_FLAGS).not.toContain(RINGWORLD_FLIGHT_FLAG);
    const bareOn = flagsOn(SKELETON_DEFAULT_FLAGS, registered);
    expect(bareOn.some((f) => f.name === RINGWORLD_FLIGHT_FLAG)).toBe(false);

    const siblings = discoverFlightSiblingFlags();
    expect(siblings.some((f) => f.name === RINGWORLD_FLIGHT_FLAG)).toBe(false);
    expect(siblings.some((f) => f.name === 'living-explore')).toBe(false);
    expect(flightFlagByName(RINGWORLD_FLIGHT_FLAG, registered)).toBeUndefined();
    expect(flightFlagByName('living-explore', registered)).toBeUndefined();
  });

  it('enables all live Niven + NMS render passes and web flight HUD flags currently on main', () => {
    const registered = allFlags();
    const plan = resolveRingworldFlightPlan(
      parseFlags('?flags=ringworld-flight'),
      registered,
      ['render-terrain', 'sky-delighters'],
      new Set(['render-terrain', 'sky-delighters']),
    );

    for (const renderFlag of [
      'sky-riders',
      'craft-sonic-cone',
      'warp-streaks',
      'rim-spires',
      'space-tethers',
      'shadow-squares',
      'starship-docks',
      'wingtip-trails',
      'wind-ribbons',
      'rim-meteors',
      'traversal-feel',
    ]) {
      expect(RINGWORLD_FLIGHT_WORKER_FLAGS.has(renderFlag)).toBe(true);
      expect(plan.activeNames).toContain(renderFlag);
      expect(plan.addedWorkerFlags).toContain(renderFlag);
    }

    for (const webFlag of [
      'models',
      'craft',
      'craft-boost-gates',
      'craft-slipstream',
      'craft-ghost',
      'flight-deck',
      'flight-trials',
      'flight-autopilot',
      'soaring-hud',
      'chord-arc',
      'chord-drive',
      'boost-router',
      'rim-scanner',
      'landing-beacons',
      'sky-patrol',
      'sky-trails',
      'rim-aurora',
      'starwell-beams',
      'thermal-plumes',
      'ring-thermals',
    ]) {
      expect(plan.activeNames).toContain(webFlag);
      expect(plan.delegatedWebFlags.some((f) => f.name === webFlag)).toBe(true);
    }

    // Skeleton defaults like sky-delighters are active in the bundle without double-delegating.
    expect(plan.activeNames).toContain('sky-delighters');
    expect(plan.addedWorkerFlags).not.toContain('sky-delighters');
    expect(plan.delegatedWebFlags.some((f) => f.name === 'sky-delighters')).toBe(false);
  });

  it('automatically picks up newly-landed web flags dynamically while safely skipping unmerged entries', () => {
    const base = [makeStubFlag('craft'), makeStubFlag('sky-riders')];
    const withoutOverdrive = resolveRingworldFlightPlan(
      parseFlags('?flags=ringworld-flight'),
      base,
    );
    expect(withoutOverdrive.missingNames).toContain('boost-overdrive');
    expect(withoutOverdrive.delegatedWebFlags.map((f) => f.name)).toEqual(['craft', 'sky-riders']);

    const withNewFlags = [
      ...base,
      makeStubFlag('boost-overdrive'),
      makeStubFlag('craft-sonic-cone'),
      makeStubFlag('starship-docks'),
    ];
    const resolved = resolveRingworldFlightPlan(
      parseFlags('?flags=ringworld-flight'),
      withNewFlags,
    );
    expect(resolved.missingNames).not.toContain('boost-overdrive');
    expect(resolved.delegatedWebFlags.map((f) => f.name)).toEqual([
      'craft',
      'boost-overdrive',
      'sky-riders',
      'craft-sonic-cone',
      'starship-docks',
    ]);
  });

  it('honors no-<flag> and -<flag> opt-outs and avoids duplicating explicitly requested flags', () => {
    const requested = parseFlags(
      '?flags=ringworld-flight,craft,no-audio-soundscape,-shadow-squares',
    );
    const plan = resolveRingworldFlightPlan(requested, allFlags(), ['render-hifi']);

    expect(plan.disabledNames).toContain('audio-soundscape');
    expect(plan.disabledNames).toContain('shadow-squares');
    expect(plan.activeNames).not.toContain('audio-soundscape');
    expect(plan.activeNames).not.toContain('shadow-squares');
    expect(plan.addedWorkerFlags).not.toContain('audio-soundscape');
    expect(plan.addedWorkerFlags).not.toContain('shadow-squares');
    expect(plan.delegatedWebFlags.some((f) => f.name === 'audio-soundscape')).toBe(false);

    // Explicit `?flags=...,craft` runs via startSkeleton directly and must not double-delegate.
    expect(plan.activeNames).toContain('craft');
    expect(plan.addedWorkerFlags).not.toContain('craft');
    expect(plan.delegatedWebFlags.some((f) => f.name === 'craft')).toBe(false);
  });

  it('runs pre-boot child configure() hooks, deduplicates workerFlags, and cleans up in reverse order', () => {
    const order: string[] = [];
    const badThrow = new Error('boom-configure');
    const stubs = [
      makeStubFlag('craft', {
        configure: (opts) => {
          order.push('cfg:craft');
          opts.workerFlags = [...(opts.workerFlags ?? []), 'custom-craft-hook'];
          return () => order.push('stop:craft');
        },
      }),
      makeStubFlag('rim-aurora', {
        configure: () => {
          order.push('cfg:rim-aurora');
          throw badThrow;
        },
      }),
      makeStubFlag('chord-arc', {
        configure: () => {
          order.push('cfg:chord-arc');
          return () => order.push('stop:chord-arc');
        },
      }),
    ];

    const opts = {
      canvas: {} as HTMLCanvasElement,
      message: {} as HTMLElement,
      location: { pathname: '/', search: '?flags=ringworld-flight,-wind-ribbons', hash: '' },
      workerFlags: ['render-hifi'],
    } satisfies AppOptions;

    const stopConfigure = applyRingworldFlightConfigure(opts, stubs);
    expect(opts.workerFlags).toContain('render-hifi');
    expect(opts.workerFlags).toContain('sky-riders');
    expect(opts.workerFlags).toContain('shadow-squares');
    expect(opts.workerFlags).toContain('craft');
    expect(opts.workerFlags).toContain('custom-craft-hook');
    expect(opts.workerFlags).not.toContain('wind-ribbons');
    expect(order).toEqual(['cfg:craft', 'cfg:chord-arc', 'cfg:rim-aurora']);

    stopConfigure();
    stopConfigure(); // idempotent
    expect(order).toEqual([
      'cfg:craft',
      'cfg:chord-arc',
      'cfg:rim-aurora',
      'stop:chord-arc',
      'stop:craft',
    ]);
  });

  it('lazily delegates registered flags via staggered slices, dispatches event, and stops cleanly', async () => {
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    vi.stubGlobal('window', {
      dispatchEvent(ev: { type: string; detail?: unknown }) {
        dispatched.push({ type: ev.type, detail: ev.detail });
        return true;
      },
    });
    if (typeof CustomEvent !== 'function') {
      vi.stubGlobal(
        'CustomEvent',
        class StubCustomEvent {
          readonly type: string;
          readonly detail: unknown;
          constructor(type: string, init?: { detail?: unknown }) {
            this.type = type;
            this.detail = init?.detail;
          }
        },
      );
    }

    const events: string[] = [];
    const stubs = [
      makeStubFlag('craft', {
        apply: () => {
          events.push('apply:craft');
          return () => events.push('stop:craft');
        },
      }),
      makeStubFlag('flight-deck', {
        apply: () => {
          events.push('apply:flight-deck');
          return () => events.push('stop:flight-deck');
        },
      }),
      makeStubFlag('sky-riders', {
        apply: () => {
          events.push('apply:sky-riders');
          return () => events.push('stop:sky-riders');
        },
      }),
      makeStubFlag('boost-overdrive', {
        apply: () => {
          events.push('apply:boost-overdrive');
          throw new Error('child apply failure isolated');
        },
      }),
    ];

    const ctrl = attachRingworldFlight(makeFakeApp(), {
      search: '?flags=ringworld-flight',
      registeredFlags: stubs,
      yieldFrame: async () => {},
    });

    const ok = await ctrl.applied;
    expect(ok).toBe(true);
    expect(events).toEqual([
      'apply:craft',
      'apply:boost-overdrive',
      'apply:flight-deck',
      'apply:sky-riders',
    ]);

    const showcaseEv = dispatched.find((d) => d.type === RINGWORLD_FLIGHT_EVENT);
    expect(showcaseEv).toBeDefined();
    const detail = showcaseEv?.detail as RingworldFlightEventDetail;
    expect(detail.delegatedFlagNames).toEqual([
      'craft',
      'boost-overdrive',
      'flight-deck',
      'sky-riders',
    ]);

    ctrl.stop();
    ctrl.stop();
    expect(events.slice(4)).toEqual(['stop:sky-riders', 'stop:flight-deck', 'stop:craft']);

    // Stopping the flag handle before lazy boot resolves tears down cleanly without throwing.
    const stopFlag = ringworldFlightFlag.apply?.(makeFakeApp());
    stopFlag?.();
    await Promise.resolve();
    expect(RINGWORLD_FLIGHT_FLAGS.length).toBeGreaterThanOrEqual(30);
  });
});
