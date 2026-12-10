import { parseFlags, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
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
  RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_FLAG_NAMES,
  RINGWORLD_FLIGHT_WORKER_FLAGS,
  resolveRingworldFlightPlan,
} from './compose.ts';
import {
  formatRingworldFlightRegime,
  hasCuratedRingworldFlightGenerator,
  MAX_RINGWORLD_FLIGHT_WARNING_CHARS,
  RINGWORLD_FLIGHT_ENVELOPE_EVENT,
  RINGWORLD_FLIGHT_ONEILL_CEILING_FRAC,
  RINGWORLD_FLIGHT_READY_GENERATORS,
  resolveRingworldFlightBandPairs,
  resolveRingworldFlightCeilingM,
  resolveRingworldFlightGeneratorReadiness,
  resolveRingworldFlightHabitatStatus,
  sanitizeRingworldFlightEnvelope,
  sanitizeRingworldFlightText,
} from './envelope.ts';
import {
  buildFlightOverlayToggleUrl,
  RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_TOOLS,
} from './tools-dock.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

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

  it('enables all 24 clean flight spectacle + collapsed HUD flags and excludes the 13 competing HUD overlays (#3050)', () => {
    const registered = allFlags();
    const plan = resolveRingworldFlightPlan(
      parseFlags('?flags=ringworld-flight'),
      registered,
      ['render-terrain', 'sky-delighters'],
      new Set(['render-terrain', 'sky-delighters']),
    );

    expect(RINGWORLD_FLIGHT_FLAGS).toHaveLength(24);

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
      'ring-thermals',
      'chord-arc',
      'chord-drive',
      'boost-overdrive',
      'sky-arch-beacons',
      'flight-autopilot',
      'soaring-hud',
      'audio-soundscape',
      'audio-stings',
    ]) {
      expect(plan.activeNames).toContain(webFlag);
      expect(plan.delegatedWebFlags.some((f) => f.name === webFlag)).toBe(true);
    }

    // Regression lock (#3050): competing HUD-bearing overlays must NOT auto-activate on boot.
    for (const competingHudFlag of RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_FLAG_NAMES) {
      expect(RINGWORLD_FLIGHT_FLAGS).not.toContain(competingHudFlag);
      expect(plan.activeNames).not.toContain(competingHudFlag);
      expect(plan.addedWorkerFlags).not.toContain(competingHudFlag);
      expect(plan.delegatedWebFlags.some((f) => f.name === competingHudFlag)).toBe(false);
    }

    // Skeleton defaults like sky-delighters are active in the bundle without double-delegating.
    expect(plan.activeNames).toContain('sky-delighters');
    expect(plan.addedWorkerFlags).not.toContain('sky-delighters');
    expect(plan.delegatedWebFlags.some((f) => f.name === 'sky-delighters')).toBe(false);
  });

  it('keeps all 13 optional overlay tools 1:1 registered and builds clean toggle URLs', () => {
    expect(RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_FLAG_NAMES).toHaveLength(13);
    expect(RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_TOOLS.map((t) => t.flag)).toEqual(
      RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_FLAG_NAMES,
    );
    for (const tool of RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_TOOLS) {
      expect(tool.label.length).toBeGreaterThan(0);
      expect(tool.summary.length).toBeGreaterThan(0);
    }

    const added = buildFlightOverlayToggleUrl(
      'flight-deck',
      '?ring=amber-reach&flags=ringworld-flight',
      '/',
    );
    expect(added).toBe('/?ring=amber-reach&flags=ringworld-flight,flight-deck');
    expect(parseFlags(added.slice(1)).has('flight-deck')).toBe(true);

    const removed = buildFlightOverlayToggleUrl(
      'flight-deck',
      '?ring=amber-reach&flags=ringworld-flight,flight-deck,rim-scanner',
      '/',
    );
    expect(removed).toBe('/?ring=amber-reach&flags=ringworld-flight,rim-scanner');
    expect(parseFlags(removed.slice(1)).has('flight-deck')).toBe(false);
    expect(parseFlags(removed.slice(1)).has('rim-scanner')).toBe(true);

    // Enabling a previously opted-out flag strips `no-<flag>` / `-<flag>`.
    const unOpted = buildFlightOverlayToggleUrl(
      'sky-patrol',
      '?flags=ringworld-flight,no-sky-patrol',
      '/ring',
    );
    expect(unOpted).toBe('/ring?flags=ringworld-flight,sky-patrol');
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
      makeStubFlag('soaring-hud', {
        configure: () => {
          order.push('cfg:soaring-hud');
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
    expect(order).toEqual(['cfg:craft', 'cfg:chord-arc', 'cfg:soaring-hud']);

    stopConfigure();
    stopConfigure(); // idempotent
    expect(order).toEqual([
      'cfg:craft',
      'cfg:chord-arc',
      'cfg:soaring-hud',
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
      makeStubFlag('flight-autopilot', {
        apply: () => {
          events.push('apply:flight-autopilot');
          return () => events.push('stop:flight-autopilot');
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
      mountHud: false,
    });

    const ok = await ctrl.applied;
    expect(ok).toBe(true);
    expect(events).toEqual([
      'apply:craft',
      'apply:boost-overdrive',
      'apply:flight-autopilot',
      'apply:sky-riders',
    ]);

    const showcaseEv = dispatched.find((d) => d.type === RINGWORLD_FLIGHT_EVENT);
    expect(showcaseEv).toBeDefined();
    const detail = showcaseEv?.detail as RingworldFlightEventDetail;
    expect(detail.delegatedFlagNames).toEqual([
      'craft',
      'boost-overdrive',
      'flight-autopilot',
      'sky-riders',
    ]);

    ctrl.stop();
    ctrl.stop();
    expect(events.slice(4)).toEqual(['stop:sky-riders', 'stop:flight-autopilot', 'stop:craft']);

    // Stopping the flag handle before lazy boot resolves tears down cleanly without throwing.
    const stopFlag = ringworldFlightFlag.apply?.(makeFakeApp());
    stopFlag?.();
    await Promise.resolve();
    expect(RINGWORLD_FLIGHT_FLAGS).toHaveLength(24);
  });

  it('v2 covers all 24 live world generators, normalizes Option B even 6 / odd 3 (3L+3W), enforces <= 0.85 R ceiling, and sanitizes arcward:craft-flight-envelope', () => {
    expect(RINGWORLD_FLIGHT_ENVELOPE_EVENT).toBe('arcward:craft-flight-envelope');
    expect(RINGWORLD_FLIGHT_READY_GENERATORS.length).toBeGreaterThanOrEqual(24);

    const { spec: baseOpen } = ringSpecFromName('amber-reach', { ringClass: 'tuned' });
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(24);
    for (const id of new Set([...liveIds, 'future-biome-v9'])) {
      const readiness = resolveRingworldFlightGeneratorReadiness({ ...baseOpen, generator: id });
      expect(readiness.generatorId).toBe(id);
      expect(readiness.recommendedAglM).toBeGreaterThanOrEqual(10);
      expect(readiness.advisory.length).toBeGreaterThan(10);
    }

    // O'Neill Option B even 6 & odd 3 normalize identically to 3L+3W and clamp <= 0.85 * R
    const oneillEven: RingSpec = {
      ...baseOpen,
      ringClass: 'oneill',
      radiusM: 3_259,
      widthM: 32_000,
      circumferenceM: 20_480,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const oneillOdd: RingSpec = { ...oneillEven, bands: 3 };
    const tinyCyl: RingSpec = { ...oneillEven, radiusM: 200 }; // 0.85 * 200 = 170 m < 180 m base AGL

    expect(resolveRingworldFlightBandPairs(baseOpen)).toBe(0);
    expect(resolveRingworldFlightBandPairs(oneillEven)).toBe(3);
    expect(resolveRingworldFlightBandPairs(oneillOdd)).toBe(3);
    expect(resolveRingworldFlightCeilingM(baseOpen)).toBeNull();
    expect(resolveRingworldFlightCeilingM(oneillEven)).toBe(
      Math.floor(oneillEven.radiusM * RINGWORLD_FLIGHT_ONEILL_CEILING_FRAC),
    );
    expect(resolveRingworldFlightGeneratorReadiness(tinyCyl).recommendedAglM).toBe(170);

    // Sanitizer rejects malformed details and accepts live #3410 payloads
    expect(sanitizeRingworldFlightEnvelope(null)).toBeNull();
    expect(sanitizeRingworldFlightEnvelope({ regime: 'bogus' })).toBeNull();
    expect(formatRingworldFlightRegime('stratosphere-blend')).toBe('Aero/RCS Blend');
    expect(formatRingworldFlightRegime('oneill-axial-lowg')).toBe('Axial Low-G');

    const handoffEnv = sanitizeRingworldFlightEnvelope({
      regime: 'orbital-handoff',
      altitudeM: 50_200,
      aeroAuthority: 0,
      rcsAuthority: 1,
      localGravityG: 0.95,
      orbitalHandoffReady: true,
      isOneillCylinder: false,
      ceilingExceeded: false,
      overOptionBWindow: false,
      landingSafe: true,
      landingWarning: null,
    });
    expect(handoffEnv).not.toBeNull();
    const openHandoffStatus = resolveRingworldFlightHabitatStatus(baseOpen, handoffEnv);
    expect(openHandoffStatus.badgeState).toBe('handoff');
    expect(openHandoffStatus.orbitalHandoffReady).toBe(true);

    // Closed O'Neill cylinder enforces <= 0.85 * R ceiling even if an event claims orbitalHandoffReady
    const cylCeilingEnv = sanitizeRingworldFlightEnvelope({
      regime: 'oneill-axial-lowg',
      altitudeM: 2_900,
      aeroAuthority: 0.6,
      rcsAuthority: 0.4,
      localGravityG: 0.12,
      orbitalHandoffReady: true,
      isOneillCylinder: true,
      ceilingExceeded: false,
      overOptionBWindow: false,
      landingSafe: false,
      landingWarning: null,
    });
    const cylCeilingStatus = resolveRingworldFlightHabitatStatus(oneillOdd, cylCeilingEnv);
    expect(cylCeilingStatus.ceilingClamped).toBe(true);
    expect(cylCeilingStatus.orbitalHandoffReady).toBe(false);
    expect(cylCeilingStatus.badgeState).toBe('warn');
    expect(cylCeilingStatus.badgeLabel).toBe('Ceiling 0.85 R');

    // Option B glass-bay descent warning
    const glassBayEnv = sanitizeRingworldFlightEnvelope({
      regime: 'surface-aero',
      altitudeM: 220,
      aeroAuthority: 1,
      rcsAuthority: 0,
      localGravityG: 0.94,
      orbitalHandoffReady: false,
      isOneillCylinder: true,
      ceilingExceeded: false,
      overOptionBWindow: true,
      landingSafe: false,
      landingWarning: "Over O'Neill Option B glass bay — shift 350 m spinward to Land Strip.",
    });
    const glassStatus = resolveRingworldFlightHabitatStatus(oneillEven, glassBayEnv);
    expect(glassStatus.overOptionBWindow).toBe(true);
    expect(glassStatus.badgeState).toBe('warn');
    expect(glassStatus.advisoryLabel).toContain('glass bay');
  });

  it('v3: pins 26/26 curated generators with Object.hasOwn safety, defaulted Option B 3L+3W, prototype-safe envelope sanitizer & protocol-relative pathname guard', () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(26);
    expect(RINGWORLD_FLIGHT_READY_GENERATORS.length).toBeGreaterThanOrEqual(26);
    for (const id of liveIds) {
      expect(
        hasCuratedRingworldFlightGenerator(id),
        `missing curated ringworld-flight profile for ${id}`,
      ).toBe(true);
    }
    expect(hasCuratedRingworldFlightGenerator('bioluminescent-fjords-v1')).toBe(true);
    expect(hasCuratedRingworldFlightGenerator('redwood-calderas-v1')).toBe(true);

    // Prototype keys never leak Object.prototype methods.
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedRingworldFlightGenerator(protoKey)).toBe(false);
      const r = resolveRingworldFlightGeneratorReadiness({
        ends: 'rim',
        radiusM: 41_721,
        generator: protoKey,
      });
      expect(typeof r.title).toBe('string');
      expect(r.title).not.toContain('native code');
    }

    // Defaulted Option B (`ends: 'caps'` + `oneill-banded-v1` with omitted or NaN bands) -> 3 pairs,
    // explicit Option A (`bands: 1`) -> 0 pairs.
    expect(
      resolveRingworldFlightBandPairs({ ends: 'caps', generator: '  ONeill-Banded-V1 ' }),
    ).toBe(3);
    expect(
      resolveRingworldFlightBandPairs({
        ends: 'caps',
        bands: Number.NaN,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(3);
    expect(
      resolveRingworldFlightBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);

    // Prototype-inherited or array envelope details are rejected; warnings strip C0/DEL/C1 & cap length.
    const protoDetail = Object.create({ regime: 'orbital-handoff', orbitalHandoffReady: true });
    expect(sanitizeRingworldFlightEnvelope(protoDetail)).toBeNull();
    expect(sanitizeRingworldFlightEnvelope(['orbital-handoff'])).toBeNull();
    expect(sanitizeRingworldFlightText('Warn\x00\x1b\u0085Line')).toBe('Warn Line');
    expect(sanitizeRingworldFlightText('a'.repeat(400)).length).toBe(
      MAX_RINGWORLD_FLIGHT_WARNING_CHARS,
    );
    const cleanedEnv = sanitizeRingworldFlightEnvelope({
      regime: 'surface-aero',
      landingWarning: 'Glass\x00Bay\u009bAlert',
    });
    expect(cleanedEnv?.landingWarning).toBe('Glass Bay Alert');

    // Protocol-relative & backslash pathnames are neutralized to '/'.
    expect(
      buildFlightOverlayToggleUrl('flight-deck', '?flags=ringworld-flight', '//evil.example'),
    ).toMatch(/^\/\?flags=/);
    expect(
      buildFlightOverlayToggleUrl('flight-deck', '?flags=ringworld-flight', '/\\evil.example'),
    ).toMatch(/^\/\?flags=/);
  });
});
