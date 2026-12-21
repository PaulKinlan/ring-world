// Unit & performance tests for M4/M5 Web Transit Relay Bridge, Option B Land-Strip
// disembarkation safety, and zero-allocation live corridor timetable telemetry (#4669).
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachTransitBoot,
  resolveWebTransitGeneratorFlavor,
  shouldCloseTransitOnEscape,
  shouldIgnoreTransitHotkey,
  TRANSIT_FLAVOR_GENERATORS,
  TRANSIT_GENERATOR_FLAVORS,
  TRANSIT_HOTKEY_CODE,
  TRANSIT_RELAY_REPAIRED_EVENT,
  TRANSIT_V3_CSS,
  TRANSIT_V3_STYLE_ID,
} from './boot.ts';
import { hasCuratedTransitGenerator } from './flavor.ts';
import {
  applyRelaySpeedToRideS,
  createWebTransitCorridorContext,
  createWebTransitTimetableSample,
  defaultRelayStageForSpec,
  isWebTransitPosOnOptionBWindow,
  resolveWebTransitOptionBBandPairs,
  sampleWebTransitCorridorContextInto,
  sampleWebTransitTimetableInto,
  snapTransitArrivalToSafeLandStrip,
  type TransitRelayRepairedDetail,
  WEB_TRANSIT_RELAY_SPEED_BOOST,
  WEB_TRANSIT_TIMETABLE_CADENCE,
} from './relay-bridge.ts';

function makeEventTarget(): EventTarget {
  return new EventTarget();
}

function createFakeApp(initialSpec: RingSpec, timeSRef = { value: 0 }) {
  let spec = initialSpec;
  let ringListener: ((next: AppRingUpdate) => void) | undefined;
  const pos: RingPos = { ts0: 0, s: 12, u: 0, h: 12 };
  const sentSim: unknown[] = [];

  const app: Pick<
    App,
    'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange' | 'exitPointerLock'
  > &
    Partial<Pick<App, 'sim'>> = {
    get spec() {
      return spec;
    },
    readLiveView: () => ({ pos, look: [0, 0] as [number, number], tick: 0 }),
    readCurrentView: () => ({
      pos,
      look: [0, 0] as [number, number],
      mode: 'walk' as const,
      timeS: timeSRef.value,
      fov: 1.0,
      groundH: 10,
      underwater: false,
      inCave: false,
    }),
    onRingChange: (fn) => {
      ringListener = fn;
      return () => {
        ringListener = undefined;
      };
    },
    exitPointerLock: () => {},
    sim: {
      send: (msg: unknown) => {
        sentSim.push(msg);
      },
    } as unknown as App['sim'],
  };

  return {
    app,
    sentSim,
    triggerRingChange(nextSpec: RingSpec) {
      spec = nextSpec;
      ringListener?.({
        spec: nextSpec,
        address: { name: nextSpec.name } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 12 },
        look: [0, 0],
        timeS: timeSRef.value,
        mode: 'walk',
        fromClass: 'bishop',
        toClass: 'bishop',
        keepView: false,
      });
    },
  };
}

describe('web-transit M4/M5 Relay Bridge, Option B Disembarkation & Live Timetable (#4669)', () => {
  it("keeps O'Neill Option B transit disembarkation strictly off glass strips for even bands=6 and odd bands=3", () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillEven: RingSpec = {
      ...base,
      ends: 'caps',
      bands: 6,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };
    const oneillOdd: RingSpec = { ...oneillEven, bands: 3 };
    const oneillOptionA: RingSpec = { ...oneillEven, bands: 1, generator: 'oneill-habitat-v1' };

    expect(resolveWebTransitOptionBBandPairs(base)).toBe(0);
    expect(resolveWebTransitOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveWebTransitOptionBBandPairs(oneillEven)).toBe(3);
    expect(resolveWebTransitOptionBBandPairs(oneillOdd)).toBe(3);

    const glassAbsS = oneillEven.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 250,
      h: 22,
    };
    const out: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

    for (const cyl of [oneillEven, oneillOdd]) {
      expect(isWebTransitPosOnOptionBWindow(cyl, glassPos)).toBe(true);
      expect(snapTransitArrivalToSafeLandStrip(cyl, glassPos, out)).toBe(true);
      expect(isWebTransitPosOnOptionBWindow(cyl, out)).toBe(false);
      const phase = ((absS(out) / cyl.circumferenceM) * 3) % 1;
      expect(phase).toBeCloseTo(0.25, 2);
      const out2: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
      expect(snapTransitArrivalToSafeLandStrip(cyl, out, out2)).toBe(false);
    }

    // Open ring is untouched
    expect(snapTransitArrivalToSafeLandStrip(base, glassPos, out)).toBe(false);
    expect(out.ts0).toBe(glassPos.ts0);
  });

  it('matches unrepaired sim relay stages and the wrecked-ring tube headway', () => {
    expect(defaultRelayStageForSpec(undefined)).toBe('damaged');
    expect(defaultRelayStageForSpec(null)).toBe('damaged');
    expect(defaultRelayStageForSpec({ condition: 'pristine' })).toBe('online');
    expect(defaultRelayStageForSpec({ condition: 'weathered' })).toBe('salvaged');
    expect(defaultRelayStageForSpec({ condition: 'failing' })).toBe('damaged');
    const spec: RingSpec = { ...ringSpecFromName('amber-hollow').spec, condition: 'wrecked' };
    const stage = defaultRelayStageForSpec(spec);
    expect(stage).toBe('damaged');

    const sample = createWebTransitTimetableSample();
    const station = {
      id: 'st:4:0',
      kind: 'surface-hub' as const,
      surfacePos: { ts0: 20, s: 0, u: 0, h: 15 },
    };
    sampleWebTransitTimetableInto(spec, station, stage, 'tube', 0, sample);
    expect(sample.headwayS).toBe(90);
  });

  it('restores M5 transit relays via DOM event & handle, boosts ride duration/headway, and resets on ring swap', () => {
    const failingSpec: RingSpec = {
      ...ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec,
      condition: 'failing',
    };
    expect(defaultRelayStageForSpec(failingSpec)).toBe('damaged');

    const timeSRef = { value: 10 };
    const { app, triggerRingChange } = createFakeApp(failingSpec, timeSRef);
    const doc = makeEventTarget() as unknown as Document;
    const win = makeEventTarget() as unknown as Window;

    const handle = attachTransitBoot(app, {
      doc,
      win,
      intervalMs: 0,
      enableAudio: false,
    });

    const initialSnap = handle.getSnapshot();
    const originId = initialSnap.currentStationId;
    expect(originId).toBeTruthy();
    if (!originId) throw new Error('expected origin station');

    expect(handle.getRelayStage(originId)).toBe('damaged');
    const initialTimetable = handle.getTimetable();
    expect(initialTimetable).not.toBeNull();
    expect(initialTimetable?.relayStage).toBe('damaged');
    const baseHeadway = initialTimetable?.headwayS ?? 0;
    expect(baseHeadway).toBeGreaterThanOrEqual(WEB_TRANSIT_TIMETABLE_CADENCE.tube.baseHeadwayS);

    // Step 1 via DOM CustomEvent from ?flags=survival -> damaged -> salvaged
    doc.dispatchEvent(
      new CustomEvent<TransitRelayRepairedDetail>(TRANSIT_RELAY_REPAIRED_EVENT, {
        detail: { stationId: originId },
      }),
    );
    expect(handle.getRelayStage(originId)).toBe('salvaged');
    expect(handle.getSnapshot().statusMessage).toContain('salvaged');
    expect(handle.getTimetable()?.relayStage).toBe('salvaged');
    expect(handle.getTimetable()?.headwayS).toBeLessThan(baseHeadway);

    // Step 2 via controller hook -> salvaged -> online
    const resOnline = handle.restoreRelay(originId);
    expect(resOnline.ok).toBe(true);
    expect(resOnline.changed).toBe(true);
    expect(resOnline.stage).toBe('online');
    expect(resOnline.speedBoostFactor).toBe(WEB_TRANSIT_RELAY_SPEED_BOOST.online);
    expect(handle.getTimetable()?.headwayS).toBeCloseTo(baseHeadway / 2, 4);

    // Monotonic guard: requesting 'damaged' cannot regress an 'online' relay
    const noRegress = handle.restoreRelay(originId, 'damaged');
    expect(noRegress.changed).toBe(false);
    expect(noRegress.stage).toBe('online');

    // Speed boost shortens compressed ride duration cleanly while respecting 5.5 s floor
    expect(applyRelaySpeedToRideS(16, 'online', 'online')).toBeCloseTo(16 / 1.45, 4);
    expect(applyRelaySpeedToRideS(6, 'online', 'online')).toBe(5.5);

    // Ring swap resets relay state cleanly
    triggerRingChange({
      ...ringSpecFromName('birch-hollow', { ringClass: 'bishop' }).spec,
      condition: 'failing',
    });
    expect(handle.getRelayStage(originId)).toBe('damaged');

    handle.stop();
    expect(handle.getTimetable()).toBeNull();
  });

  it('samples all 5 live boarding phases across tube & rim-wall cadence within < 0.05 ms budget', async () => {
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const station = {
      id: 'st:4:0',
      kind: 'surface-hub' as const,
      surfacePos: { ts0: 20, s: 0, u: 0, h: 15 },
    };
    const sample = createWebTransitTimetableSample();

    const phases = new Set<string>();
    let sawDoorsOpen = false;
    for (let t = 0; t < 100; t += 2) {
      sampleWebTransitTimetableInto(spec, station, 'damaged', 'tube', t, sample);
      phases.add(sample.boardingPhase);
      if (sample.doorsOpen) sawDoorsOpen = true;
    }
    expect(sawDoorsOpen).toBe(true);
    expect(phases.has('approaching')).toBe(true);
    expect(phases.has('alighting')).toBe(true);
    expect(phases.has('boarding')).toBe(true);
    expect(phases.has('departing')).toBe(true);
    expect(phases.has('in-transit')).toBe(true);

    sampleWebTransitTimetableInto(spec, station, 'damaged', 'rim-wall', 0, sample);
    expect(sample.headwayS).toBe(WEB_TRANSIT_TIMETABLE_CADENCE['rim-wall'].baseHeadwayS);

    const n = 2_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          sampleWebTransitTimetableInto(spec, station, 'online', 'tube', i * 0.5, sample);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = budget.normalisedMs / n;
    console.log(
      `[web-transit-timetable] sampleWebTransitTimetableInto=${(perCallMs * 1000).toFixed(3)}us/call (factor=${budget.runnerFactor.toFixed(2)}, budget=50us)`,
    );
    // Real budget < 0.05 ms/call; Rule-9 10x CI threshold = 0.50 ms/call
    expect(perCallMs).toBeLessThan(0.5);
  });

  it('covers all >= 24 live worldgen generators plus graceful future-slug fallback (#5124)', () => {
    const liveGenerators = listWorldGenerators();
    expect(liveGenerators.length).toBeGreaterThanOrEqual(24);
    expect(TRANSIT_FLAVOR_GENERATORS.length).toBeGreaterThanOrEqual(24);

    for (const gen of liveGenerators) {
      const slug = gen.id;
      const flavor = resolveWebTransitGeneratorFlavor({ generator: slug });
      expect(flavor.generator).toBe(slug);
      expect(flavor.corridorTitle.length).toBeGreaterThan(4);
      expect(flavor.tubeProfile.length).toBeGreaterThan(8);
      expect(flavor.stationPrefix.length).toBeGreaterThan(1);
    }

    // Spot-check the newest generators + O'Neill banded
    for (const slug of [
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
      'bioluminescent-fjords-v1',
      'redwood-calderas-v1',
      'oneill-banded-v1',
    ]) {
      expect(TRANSIT_GENERATOR_FLAVORS[slug]).toBeDefined();
    }

    // Spot-check the 4 newest generators + O'Neill banded
    expect(resolveWebTransitGeneratorFlavor({ generator: 'sea-stacks-v1' }).corridorTitle).toBe(
      'Sea-Stack Causeway',
    );
    expect(
      resolveWebTransitGeneratorFlavor({ generator: 'limestone-cenotes-v1' }).corridorTitle,
    ).toBe('Cenote Aqueduct Vault');
    expect(
      resolveWebTransitGeneratorFlavor({ generator: 'mangrove-deltas-v1' }).corridorTitle,
    ).toBe('Mangrove Piling Viaduct');
    expect(
      resolveWebTransitGeneratorFlavor({ generator: 'obsidian-steppes-v1' }).corridorTitle,
    ).toBe('Obsidian Glass Tunnel');
    expect(resolveWebTransitGeneratorFlavor({ generator: 'oneill-banded-v1' }).corridorTitle).toBe(
      'Banded Cylinder Spine',
    );

    // Graceful 25+ future-slug fallback
    const future = resolveWebTransitGeneratorFlavor({ generator: 'crystal-caverns-v9' });
    expect(future.generator).toBe('crystal-caverns-v9');
    expect(future.corridorTitle).toBe('Crystal Caverns Corridor');
  });

  it('handles defaulted oneill-banded-v1 (omitted bands), multi-tile absS(pos), and glass-bay crossing context (#5124)', () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const { bands: _omit, ...withoutBands } = base;
    const oneillDefaulted: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };
    const oneillOptionA: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      bands: 1,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-habitat-v1',
    };

    expect(resolveWebTransitOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveWebTransitOptionBBandPairs(oneillOptionA)).toBe(0);

    // Multi-tile ts0 > 0 glass window position on Land-Strip pair #2
    const glassAbsS = oneillDefaulted.circumferenceM * (1.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 400,
      h: 18,
    };
    expect(glassPos.ts0).toBeGreaterThan(100);
    expect(isWebTransitPosOnOptionBWindow(oneillDefaulted, glassPos)).toBe(true);

    const outPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(snapTransitArrivalToSafeLandStrip(oneillDefaulted, glassPos, outPos)).toBe(true);
    expect(isWebTransitPosOnOptionBWindow(oneillDefaulted, outPos)).toBe(false);

    // Active ride over glass bay reports Pressure Shielded Under-Floor Glass-Bay Crossing
    const ctx = createWebTransitCorridorContext();
    sampleWebTransitCorridorContextInto(oneillDefaulted, glassPos, true, 'online', ctx);
    expect(ctx.optionBPairs).toBe(3);
    expect(ctx.crossingGlassBay).toBe(true);
    expect(ctx.anchorSummary).toContain('Under-Floor Glass-Bay Crossing');
    expect(ctx.corridorSpeedFactor).toBe(WEB_TRANSIT_RELAY_SPEED_BOOST.online);

    // Safe land strip reports anchored Land Strip N/3
    sampleWebTransitCorridorContextInto(oneillDefaulted, outPos, false, 'salvaged', ctx);
    expect(ctx.crossingGlassBay).toBe(false);
    expect(ctx.landStripIndex).toBeGreaterThanOrEqual(1);
    expect(ctx.landStripIndex).toBeLessThanOrEqual(3);
    expect(ctx.anchorSummary).toContain(`Land Strip ${ctx.landStripIndex}/3 Anchored`);

    // Option A reports Full-Hull Spine
    sampleWebTransitCorridorContextInto(oneillOptionA, glassPos, false, 'online', ctx);
    expect(ctx.optionBPairs).toBe(0);
    expect(ctx.crossingGlassBay).toBe(false);
    expect(ctx.anchorSummary).toContain('Option A');
  });

  it('guards Clean View (body.aw-clean), IME 229, noActiveDoc Escape, and forced-colors CSS hygiene (#5124)', () => {
    const cleanBodyDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;

    const normalDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;

    const zEv = {
      code: TRANSIT_HOTKEY_CODE,
      key: 'z',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 90,
      target: null,
    } as unknown as KeyboardEvent;

    const escEv = {
      code: 'Escape',
      key: 'Escape',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 27,
      target: null,
    } as unknown as KeyboardEvent;

    // body.aw-clean blocks both KeyZ and Escape
    expect(shouldIgnoreTransitHotkey(zEv, cleanBodyDoc)).toBe(true);
    expect(shouldCloseTransitOnEscape(escEv, cleanBodyDoc, true)).toBe(false);

    // Normal open dialog closes on unmodified Escape, ignored when closed or IME/modifiers/editable
    expect(shouldCloseTransitOnEscape(escEv, normalDoc, false)).toBe(false);
    expect(shouldCloseTransitOnEscape(escEv, normalDoc, true)).toBe(true);
    expect(
      shouldCloseTransitOnEscape(
        { ...escEv, keyCode: 229 } as unknown as KeyboardEvent,
        normalDoc,
        true,
      ),
    ).toBe(false);
    expect(
      shouldCloseTransitOnEscape(
        { ...escEv, isComposing: true } as unknown as KeyboardEvent,
        normalDoc,
        true,
      ),
    ).toBe(false);
    expect(
      shouldCloseTransitOnEscape(
        { ...escEv, target: { tagName: 'INPUT', type: 'text' } } as unknown as KeyboardEvent,
        normalDoc,
        true,
      ),
    ).toBe(false);

    // Higher stacked modal <dialog open> blocks Escape from closing transit underneath
    const ownDlg = { tagName: 'DIALOG' } as unknown as Element;
    const foreignDlg = { tagName: 'DIALOG' } as unknown as Element;
    const stackedDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === 'dialog.aw-transit-dialog[open]' ? ownDlg : null),
      querySelectorAll: (sel: string) => (sel === 'dialog[open]' ? [ownDlg, foreignDlg] : []),
    } as unknown as Document;
    expect(shouldCloseTransitOnEscape(escEv, stackedDoc, true)).toBe(false);

    // CSS hygiene: zero !important, 5-selector Clean View, mobile 600px clamp, tool-dock/live-presence yields, forced-colors
    expect(TRANSIT_V3_STYLE_ID).toBe('aw-transit-v3-styles');
    expect(TRANSIT_V3_CSS).not.toContain('!important');
    expect(TRANSIT_V3_CSS).toContain('html.aw-clean');
    expect(TRANSIT_V3_CSS).toContain('body.aw-clean');
    expect(TRANSIT_V3_CSS).toContain('.aw-clean .aw-tr-v3-strip');
    expect(TRANSIT_V3_CSS).toContain('body.aw-clean dialog.aw-transit-dialog');
    expect(TRANSIT_V3_CSS).toContain('.aw-ui.aw-clean dialog.aw-transit-dialog');
    expect(TRANSIT_V3_CSS).toContain('@media (max-width: 600px)');
    expect(TRANSIT_V3_CSS).toContain(
      ':where(body:has(.aw-p-tool-dock:not([hidden]))) dialog.aw-transit-dialog',
    );
    expect(TRANSIT_V3_CSS).toContain(
      ':where(body:has(.aw-live-presence:not([hidden]))) dialog.aw-transit-dialog',
    );
    expect(TRANSIT_V3_CSS).toContain('@media (forced-colors: active)');
    expect(TRANSIT_V3_CSS).toContain('CanvasText');
    expect(TRANSIT_V3_CSS).toContain('Highlight');

    // v4: prototype-key safety + case-insensitive generator lookup + NaN bands + huge ts0 overflow wrap
    expect(hasCuratedTransitGenerator('redwood-calderas-v1')).toBe(true);
    expect(hasCuratedTransitGenerator('  Redwood-Calderas-V1  ')).toBe(true);
    expect(hasCuratedTransitGenerator('toString')).toBe(false);
    expect(hasCuratedTransitGenerator('constructor')).toBe(false);
    expect(hasCuratedTransitGenerator('__proto__')).toBe(false);
    expect(resolveWebTransitGeneratorFlavor({ generator: 'toString' }).corridorTitle).toBe(
      'Tostring Corridor',
    );
    expect(
      resolveWebTransitGeneratorFlavor({ generator: '  Redwood-Calderas-V1  ' }).corridorTitle,
    ).toBe('Redwood Caldera Spine');
    expect(
      resolveWebTransitOptionBBandPairs({
        ends: 'caps',
        bands: Number.NaN,
        generator: '  ONeill-Banded-V1  ',
      }),
    ).toBe(3);
    expect(
      resolveWebTransitOptionBBandPairs({
        ends: 'caps',
        bands: 1,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);
    const hugeTs0Spec = {
      ends: 'caps' as const,
      bands: undefined as unknown as number,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
    };
    const hugeGlassPos: RingPos = {
      ts0: 1e305,
      s: 20_480 * (1.72 / 3),
      u: 0,
      h: 10,
    };
    const snappedHuge: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(isWebTransitPosOnOptionBWindow(hugeTs0Spec, hugeGlassPos)).toBe(true);
    expect(snapTransitArrivalToSafeLandStrip(hugeTs0Spec, hugeGlassPos, snappedHuge)).toBe(true);
    expect(isWebTransitPosOnOptionBWindow(hugeTs0Spec, snappedHuge)).toBe(false);
  });
});
