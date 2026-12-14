import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import {
  applyCavesToDensity,
  baseFoundationHeightAt,
  caveEntrancesNear,
  caveSampleInto,
  createCaveSample,
  heightAt,
  ringContext,
} from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, AppRingUpdate, WorkerFactory } from '../app.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import {
  computeCaveAcousticCoupling,
  type NaturalCaveWorldgenApi,
  probeCaveEnclosure,
  probeNaturalCaveAt,
} from '../underground-caves/acoustics.ts';
import { attachUndergroundCavesRenderBridge } from '../underground-caves/render-bridge.ts';
import { buildRing } from '../world.ts';
import flag, { UNDERGROUND_CAVES_FLAG } from './underground-caves.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function sampleSpec(name = 'cavern-audio') {
  return buildRing(name, { ringClass: 'tuned' }).spec;
}

describe('underground-caves acoustic coupling and flag (#1111)', () => {
  it('registers under ?flags=underground-caves and returns zero acoustics above ground', () => {
    expect(flag.name).toBe(UNDERGROUND_CAVES_FLAG);
    const spec = sampleSpec('cavern-audio');

    const surface = computeCaveAcousticCoupling({
      spec,
      pos: { ts0: 0, s: 0, u: 0, h: 15 },
      groundH: 10,
      probe: { enclosure: 0, ceilingCover: 0, wallCover: 0 },
    });
    expect(surface.depthBelowM).toBe(0);
    expect(surface.enclosure).toBe(0);
    expect(surface.caveDepth).toBe(0);
    expect(surface.dripActivity).toBe(0);
    expect(surface.caveGain).toBe(0);
    expect(surface.rt60EstS).toBe(0);
  });

  it('distinguishes open sky, walled canyon/trench, and enclosed cavern via probeCaveEnclosure', () => {
    const pos = { ts0: 0, s: 10, u: 0, h: 0 };

    // Open sky everywhere (negative SDF = open air)
    const open = probeCaveEnclosure(() => -10, pos);
    expect(open).toEqual({ enclosure: 0, ceilingCover: 0, wallCover: 0 });

    // Open canyon/trench: walls on ±s and ±u, but open sky overhead
    const canyon = probeCaveEnclosure(
      (_ts0, s, u, h) => (h > 0.5 ? -5 : Math.abs(s - 10) > 1 || Math.abs(u) > 1 ? 5 : -5),
      pos,
    );
    expect(canyon.ceilingCover).toBe(0);
    expect(canyon.wallCover).toBe(1);
    expect(canyon.enclosure).toBeCloseTo(0.2, 6);

    // Enclosed deep chamber: rock roof + all four walls solid
    const cavern = probeCaveEnclosure(() => 5, pos);
    expect(cavern.ceilingCover).toBe(1);
    expect(cavern.wallCover).toBe(1);
    expect(cavern.enclosure).toBe(1);

    // Non-finite position returns safe zeroes without throwing
    const badPos = probeCaveEnclosure(() => 5, {
      ts0: Number.NaN,
      s: 0,
      u: 0,
      h: Number.POSITIVE_INFINITY,
    });
    expect(badPos).toEqual({ enclosure: 0, ceilingCover: 0, wallCover: 0 });
  });

  it('scales CaveReverb caveDepth, dripActivity, caveGain, and RT60 monotonically with depth and edits', () => {
    const spec = sampleSpec('cavern-audio');
    const probe = { enclosure: 0.9, ceilingCover: 1, wallCover: 0.75 };

    const shallow = computeCaveAcousticCoupling({
      spec,
      pos: { ts0: 0, s: 0, u: 0, h: 6 },
      groundH: 10,
      probe,
      editCount: 0,
    });
    const deep = computeCaveAcousticCoupling({
      spec,
      pos: { ts0: 0, s: 0, u: 0, h: -35 },
      groundH: 10,
      probe,
      editCount: 4,
    });

    expect(shallow.caveDepth).toBeGreaterThan(0.1);
    expect(deep.caveDepth).toBeGreaterThan(shallow.caveDepth);
    expect(deep.rt60EstS).toBeGreaterThan(shallow.rt60EstS);
    expect(deep.caveGain).toBeGreaterThan(shallow.caveGain);
    expect(deep.dripActivity).toBeGreaterThan(0);
  });

  it('silences CaveReverb cleanly on vacuum rings and guards NaN/Infinity inputs', () => {
    const base = sampleSpec('vacuum-cavern');
    const vacuum = { ...base, atmosphere: { ...base.atmosphere, density: 0 } };
    const vac = computeCaveAcousticCoupling({
      spec: vacuum,
      pos: { ts0: 0, s: 0, u: 0, h: -40 },
      groundH: 10,
      probe: { enclosure: 1, ceilingCover: 1, wallCover: 1 },
    });
    expect(vac.caveDepth).toBe(0);
    expect(vac.caveGain).toBe(0);
    expect(vac.rt60EstS).toBe(0);

    const nanState = computeCaveAcousticCoupling({
      spec: base,
      pos: { ts0: Number.NaN, s: 0, u: 0, h: Number.NaN },
      groundH: Number.POSITIVE_INFINITY,
      probe: {
        enclosure: Number.NaN,
        ceilingCover: Number.NEGATIVE_INFINITY,
        wallCover: Number.NaN,
      },
      editCount: Number.NaN,
    });
    expect(Number.isFinite(nanState.depthBelowM)).toBe(true);
    expect(Number.isFinite(nanState.enclosure)).toBe(true);
    expect(Number.isFinite(nanState.caveDepth)).toBe(true);
    expect(Number.isFinite(nanState.dripActivity)).toBe(true);
    expect(Number.isFinite(nanState.caveGain)).toBe(true);
    expect(Number.isFinite(nanState.rt60EstS)).toBe(true);
    expect(nanState.caveKind).toBe('none');
    expect(nanState.caveTheme).toBe('root-hall');
    expect(nanState.skylightFactor).toBe(0);
    expect(nanState.flooded).toBe(false);
  });

  it('shapes CaveReverb acoustics across natural caverns, undercrofts, vented starwells, flooded sea-caves, and dry ember-tubes (#1410)', () => {
    const spec = sampleSpec('natural-cave-acoustics');
    const pos = { ts0: 0, s: 12, u: 0, h: -20 };
    const probe = { enclosure: 0.95, ceilingCover: 1, wallCover: 0.75 };

    const tunnel = computeCaveAcousticCoupling({
      spec,
      pos,
      groundH: 10,
      probe,
      cave: { carveM: 4, kind: 'tunnel', theme: 'root-hall', skylightFactor: 0, flooded: false },
    });
    const cavern = computeCaveAcousticCoupling({
      spec,
      pos,
      groundH: 10,
      probe,
      cave: { carveM: 12, kind: 'cavern', theme: 'root-hall', skylightFactor: 0, flooded: false },
    });
    const undercroft = computeCaveAcousticCoupling({
      spec,
      pos,
      groundH: 10,
      probe,
      cave: {
        carveM: 5,
        kind: 'undercroft',
        theme: 'undercroft',
        skylightFactor: 0,
        flooded: false,
      },
    });
    const starwell = computeCaveAcousticCoupling({
      spec,
      pos,
      groundH: 10,
      probe,
      cave: { carveM: 6, kind: 'starwell', theme: 'root-hall', skylightFactor: 1, flooded: false },
    });
    const floodedSeaCave = computeCaveAcousticCoupling({
      spec,
      pos,
      groundH: 10,
      probe,
      cave: { carveM: 8, kind: 'cavern', theme: 'sea-cave', skylightFactor: 0, flooded: true },
    });
    const dryEmberTube = computeCaveAcousticCoupling({
      spec,
      pos,
      groundH: 10,
      probe,
      cave: { carveM: 6, kind: 'tunnel', theme: 'ember-tube', skylightFactor: 0, flooded: false },
    });

    expect(cavern.caveKind).toBe('cavern');
    expect(cavern.caveDepth).toBeGreaterThan(tunnel.caveDepth);
    expect(cavern.rt60EstS).toBeGreaterThan(tunnel.rt60EstS);
    expect(undercroft.caveDepth).toBeGreaterThan(tunnel.caveDepth);

    // Open starwell vents enclosure and lowers RT60 relative to sealed tunnel/cavern.
    expect(starwell.caveKind).toBe('starwell');
    expect(starwell.skylightFactor).toBe(1);
    expect(starwell.enclosure).toBeLessThan(tunnel.enclosure * 0.65);
    expect(starwell.rt60EstS).toBeLessThan(tunnel.rt60EstS);

    // Flooded sea-cave dramatically increases dripActivity vs dry volcanic ember-tube.
    expect(floodedSeaCave.flooded).toBe(true);
    expect(floodedSeaCave.caveTheme).toBe('sea-cave');
    expect(floodedSeaCave.dripActivity).toBeGreaterThan(dryEmberTube.dripActivity + 0.35);

    // Vacuum still silences reverb while preserving natural-cave metadata.
    const vacuumSpec = { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } };
    const vacCavern = computeCaveAcousticCoupling({
      spec: vacuumSpec,
      pos,
      groundH: 10,
      probe,
      cave: { carveM: 12, kind: 'cavern', theme: 'sea-cave', skylightFactor: 0.25, flooded: true },
    });
    expect(vacCavern.caveGain).toBe(0);
    expect(vacCavern.caveDepth).toBe(0);
    expect(vacCavern.dripActivity).toBe(0);
    expect(vacCavern.rt60EstS).toBe(0);
    expect(vacCavern.caveKind).toBe('cavern');
    expect(vacCavern.flooded).toBe(true);

    // Corrupt/non-finite cave metadata sanitizes cleanly.
    const corrupt = computeCaveAcousticCoupling({
      spec,
      pos,
      groundH: 10,
      probe,
      cave: {
        carveM: Number.NaN,
        kind: 'bogus' as unknown as 'none',
        theme: 'bogus' as unknown as 'root-hall',
        skylightFactor: Number.POSITIVE_INFINITY,
        flooded: true,
      },
    });
    expect(corrupt.caveKind).toBe('none');
    expect(corrupt.caveTheme).toBe('root-hall');
    expect(corrupt.skylightFactor).toBe(0);
    expect(corrupt.flooded).toBe(false);
  });

  it('reuses center-column terrain height across roof probes, clamps rim u, and composes natural cave SDF voids (#1410)', () => {
    const spec = sampleSpec('natural-cave-probe');
    const wctx = ringContext(spec);
    const heightCalls: Array<[number, number, number]> = [];

    // Synthetic starwell shaft: open vertical void on center column (pS === 10 && pU === halfW),
    // solid rock everywhere around it -> ceilingCover must be 0 while wallCover is 1!
    const fakeWg: NaturalCaveWorldgenApi = {
      heightAt: vi.fn((_ctx, ts0, s, u) => {
        heightCalls.push([ts0, s, u]);
        return 40;
      }),
      baseFoundationHeightAt: vi.fn(() => -200),
      caveSampleInto: vi.fn((_ctx, _ts0, s, u, _h, _gh, _fh, out) => {
        const inShaft = Math.abs(s - 10) < 1 && Math.abs(u - wctx.halfWidthM) < 1;
        out.carveM = inShaft ? 8 : 0;
        out.kind = inShaft ? 'starwell' : 'none';
        out.theme = 'root-hall';
        out.skylightFactor = inShaft ? 0.9 : 0;
        out.flooded = false;
      }),
      applyCavesToDensity,
    };

    const centerCave = createCaveSample();
    const probeCave = createCaveSample();
    const res = probeNaturalCaveAt(
      fakeWg,
      wctx,
      { ts0: 0, s: 10, u: wctx.halfWidthM, h: 10 },
      centerCave,
      probeCave,
    );

    // 1 center call + 3 non-center cardinal wall calls = 4 heightAt calls at rim (+u clamps to centerU,
    // and both roof probes reuse center groundH!).
    expect(heightCalls).toHaveLength(4);
    for (const [, , u] of heightCalls) {
      expect(Math.abs(u)).toBeLessThanOrEqual(wctx.halfWidthM);
    }
    expect(res.cave?.kind).toBe('starwell');
    expect(res.cave?.skylightFactor).toBeCloseTo(0.9, 6);
    // Natural shaft opens the overhead roof (ceilingCover = 0), while 3 rock walls surround the rim.
    expect(res.probe?.ceilingCover).toBe(0);
    expect(res.probe?.wallCover).toBeGreaterThanOrEqual(0.75);

    // Interior position (u = 0): 1 center + 4 distinct cardinal walls = 5 heightAt calls (saves 2 roof calls).
    heightCalls.length = 0;
    probeNaturalCaveAt(fakeWg, wctx, { ts0: 0, s: 10, u: 0, h: 10 }, centerCave, probeCave);
    expect(heightCalls).toHaveLength(5);
  });

  it('probes real @arcward/worldgen caves within the < 0.5 ms 10 Hz poll budget (#1410)', async () => {
    const spec = sampleSpec('natural-cave-budget');
    const wctx = ringContext(spec);
    const wg: NaturalCaveWorldgenApi = {
      heightAt,
      baseFoundationHeightAt,
      caveSampleInto,
      applyCavesToDensity,
    };
    const entrances = caveEntrancesNear(wctx, { ts0: 0, s: 0, u: 0, h: 0 }, 8_000);
    const target = entrances[0]?.pos ?? { ts0: 0, s: 32, u: 0, h: -20 };
    const samplePos = {
      ts0: target.ts0,
      s: target.s,
      u: target.u,
      h: entrances[0] ? entrances[0].topHM - Math.min(12, entrances[0].depthM * 0.5) : -20,
    };

    const centerCave = createCaveSample();
    const probeCave = createCaveSample();
    const first = probeNaturalCaveAt(wg, wctx, samplePos, centerCave, probeCave);
    expect(first.groundH).toBeTypeOf('number');
    expect(first.probe).toBeDefined();

    // Real budget: < 0.5 ms per 10 Hz poll; Rule 9 test ceiling is 10x (5.0 ms).
    const ITERS = 40;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          probeNaturalCaveAt(wg, wctx, samplePos, centerCave, probeCave);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perPollRawMs = m.ms / ITERS;
    const perPollNormMs = m.normalisedMs / ITERS;
    console.log(
      `[underground-caves #1410] natural probe raw=${perPollRawMs.toFixed(4)} ms normalised=${perPollNormMs.toFixed(4)} ms (factor=${m.runnerFactor.toFixed(2)}, budget=0.500 ms)`,
    );
    expect(perPollNormMs).toBeLessThan(5.0);
  });
});

describe('underground-caves render-bridge wiring & lifecycle', () => {
  it('transfers dedicated MessagePort only to the render worker and cleans up on early abort', () => {
    const messagesByKind: Array<{ readonly kind: string; readonly msg: unknown }> = [];
    const baseWorkers: WorkerFactory = (kind) =>
      ({
        postMessage(msg: unknown) {
          messagesByKind.push({ kind, msg });
        },
        terminate() {},
      }) as unknown as Worker;

    const bootOpts = { workers: baseWorkers } as AppOptions;
    const stopConfigure = configureDeclarativeBoot(flag, bootOpts);
    expect(typeof stopConfigure).toBe('function');

    bootOpts.workers?.('sim', 0);
    bootOpts.workers?.('worldgen', 0);
    bootOpts.workers?.('render', 0);

    expect(messagesByKind).toHaveLength(1);
    expect(messagesByKind[0]?.kind).toBe('render');
    expect(messagesByKind[0]?.msg).toMatchObject({ __arcwardUndergroundCavesPort: true });

    // Running configure cleanup after early boot abort must not throw and drains the pending port.
    stopConfigure?.();
    stopConfigure?.();
  });

  it('drains and closes any pending configure port safely when window is unavailable', () => {
    const stopConfigure = configureDeclarativeBoot(flag, {
      workers: () => ({ postMessage() {} }) as unknown as Worker,
    } as unknown as AppOptions);
    const cleanup = flag.apply?.({ spec: sampleSpec('no-window') } as unknown as App);
    expect(cleanup).toBeUndefined();
    stopConfigure?.();
  });

  it('streams live setCaveContext across shared/copy views, ring swaps, obs events, and teardown', async () => {
    const renderMsgListeners: Array<(ev: MessageEvent) => void> = [];
    const scope = {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') renderMsgListeners.push(fn);
      },
    } as unknown as Parameters<typeof attachUndergroundCavesRenderBridge>[0];
    const hooks = attachUndergroundCavesRenderBridge(scope);

    const specA = sampleSpec('underground-stream-a');
    const specB = sampleSpec('underground-stream-b');
    const ugCalls: Array<{ readonly surfaceHeightM: number | null; readonly enclosure: number }> =
      [];
    const lightingCalls: Array<unknown> = [];
    const ugPass = {
      name: 'underground-caves',
      order: 322,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setCaveContext(surfaceHeightM: number | null, enclosure = 0) {
        ugCalls.push({ surfaceHeightM, enclosure });
      },
    };
    const lightingPass = {
      name: 'caves-lighting',
      order: 315,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setCaveContext(s: number | null, e = 0) {
        lightingCalls.push({ s, e });
      },
      setShafts() {},
    };
    hooks.onPasses?.([lightingPass, ugPass], specA);
    expect(ugCalls).toEqual([{ surfaceHeightM: null, enclosure: 0 }]);

    const bootOpts: AppOptions = {
      workers: () =>
        ({
          postMessage(msg: unknown) {
            for (const fn of renderMsgListeners) fn({ data: msg } as MessageEvent);
          },
          terminate() {},
        }) as unknown as Worker,
    } as unknown as AppOptions;
    const stopConfigure = configureDeclarativeBoot(flag, bootOpts);
    bootOpts.workers?.('render', 0);

    let liveView: ReturnType<App['readLiveView']> = {
      tick: 1,
      pos: { ts0: 0, s: 0, u: 0, h: -60 },
      look: [0, 0],
    };
    let currentView: ReturnType<NonNullable<App['readCurrentView']>> = null;
    let activeSpec = specA;
    let ringListener: ((next: AppRingUpdate) => void) | undefined;
    const fakeApp = {
      get spec() {
        return activeSpec;
      },
      readLiveView: () => liveView,
      readCurrentView: () => currentView,
      onRingChange(cb: (next: AppRingUpdate) => void) {
        ringListener = cb;
        return () => {
          ringListener = undefined;
        };
      },
    } as unknown as App;

    const events: Array<{ readonly type: string; readonly data: unknown }> = [];
    const obsSpy = vi.spyOn(obs, 'event').mockImplementation((type, data) => {
      events.push({ type, data });
    });

    vi.stubGlobal('window', {
      location: { search: '?flags=underground-caves' },
      addEventListener() {},
      removeEventListener() {},
    });

    const waitFor = async (pred: () => boolean, label: string, timeoutMs = 2000) => {
      await vi.waitFor(
        () => {
          expect(pred(), label).toBe(true);
        },
        { interval: 1, timeout: timeoutMs },
      );
    };

    let stopApply: (() => void) | undefined;
    try {
      stopApply = flag.apply?.(fakeApp);
      expect(typeof stopApply).toBe('function');

      // Wait for async dynamic module imports (@arcward/worldgen + render-bridge) and initial sync.
      await waitFor(() => ugCalls.length >= 2, 'initial deep underground sync');

      expect(lightingCalls).toEqual([]);
      const deepCall = ugCalls[ugCalls.length - 1];
      expect(deepCall).toBeDefined();
      expect(deepCall?.surfaceHeightM).toBeTypeOf('number');
      expect(deepCall?.enclosure).toBeGreaterThan(0.5);
      expect(events).toContainEqual({
        type: 'underground_caves.render_bridge',
        data: { attached: true },
      });
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'underground_caves.context',
          data: expect.objectContaining({ underground: true }),
        }),
      );

      // Copy-fallback mode (`readLiveView() === null`) still streams from `readCurrentView()` + ring swap resets.
      const beforeSwapLen = ugCalls.length;
      liveView = null;
      currentView = {
        pos: { ts0: 0, s: 0, u: 0, h: 10_000 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
      };
      activeSpec = specB;
      hooks.onRing?.(specB);
      ringListener?.({
        fromClass: 'tuned',
        toClass: 'tuned',
        spec: specB,
        address: { ring: specB.name, overrides: {}, flags: [] },
        spawn: { ts0: 0, s: 0, u: 0, h: 10_000 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        keepView: false,
      });
      await waitFor(
        () =>
          ugCalls.length > beforeSwapLen && ugCalls[ugCalls.length - 1]?.surfaceHeightM !== null,
        'ring-swap copy fallback sync',
      );

      const highAltCall = ugCalls[ugCalls.length - 1];
      expect(highAltCall?.surfaceHeightM).toBeTypeOf('number');
      expect(highAltCall?.enclosure).toBe(0);
      expect(lightingCalls).toEqual([]);

      // Teardown resets the render pass back to (null, 0) cleanly.
      const beforeStopLen = ugCalls.length;
      stopApply?.();
      stopApply = undefined;
      await waitFor(
        () =>
          ugCalls.length > beforeStopLen && ugCalls[ugCalls.length - 1]?.surfaceHeightM === null,
        'teardown reset to (null, 0)',
      );
      expect(ugCalls[ugCalls.length - 1]).toEqual({ surfaceHeightM: null, enclosure: 0 });
    } finally {
      stopApply?.();
      stopConfigure?.();
      obsSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('closes pending render port cleanly when disposed before async modules resolve', async () => {
    const bootOpts = {
      workers: () => ({ postMessage() {} }) as unknown as Worker,
    } as unknown as AppOptions;
    const stopConfigure = configureDeclarativeBoot(flag, bootOpts);
    bootOpts.workers?.('render', 0);

    vi.stubGlobal('window', {
      location: { search: '' },
      addEventListener() {},
      removeEventListener() {},
    });
    try {
      const stopImmediate = flag.apply?.({
        spec: sampleSpec('immediate-stop'),
        readLiveView: () => null,
      } as unknown as App);
      stopImmediate?.();
      stopImmediate?.();
      await import('../underground-caves/boot.ts');
      for (let i = 0; i < 6; i++) await Promise.resolve();
    } finally {
      stopConfigure?.();
      vi.unstubAllGlobals();
    }
  });
});
