import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { lineageKeys, listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachEcologyHud,
  ECOLOGY_HUD_CSS,
  ECOLOGY_HUD_EVENT,
  type EcologyHudSnapshot,
} from './boot.ts';
import {
  classifyEcologyOptionBStrip,
  ECOLOGY_GENERATOR_FLAVORS,
  formatMigrationBearing,
  formatMigrationHudText,
  hasCuratedEcologyGenerator,
  isOneillOptionBEcologyWindow,
  listEcologyFlavorGeneratorIds,
  optionBEcologyBandPairs,
  resolveEcologyMigrationFlavor,
  resolveEcologyOptionBPairCount,
  type WebEcologyMigrationSummary,
} from './migration-bridge.ts';
import type { EcologyPortPayload } from './render-bridge.ts';

function makeOptionBSpec(bands: number): RingSpec {
  const base = ringSpecFromName(`oneill-eco-${bands}`, cylinderPresets.islandThree).spec;
  return {
    ...base,
    ends: 'caps',
    bands,
    generator: 'oneill-banded-v1',
  };
}

function makeEcologyHarness(initialSpec: RingSpec) {
  let spec = initialSpec;
  let pos = { ts0: 0, s: 12, u: 0, h: 10 };
  let timeS = 0;
  let ringListener: ((next: AppRingUpdate) => void) | null = null;
  const dispatched: EcologyHudSnapshot[] = [];

  const win = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent(ev: Event) {
      if (ev.type === ECOLOGY_HUD_EVENT) {
        dispatched.push((ev as CustomEvent<EcologyHudSnapshot>).detail);
      }
      return true;
    },
  } as unknown as Window;

  const app = {
    get spec() {
      return spec;
    },
    flags: ['ecology'],
    readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
    readCurrentView: () => ({ pos, look: [0, 0] as const, timeS, mode: 'walk' as const }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    win,
    dispatched,
    setPos(next: { ts0: number; s: number; u: number; h: number }) {
      pos = next;
    },
    setTimeS(next: number) {
      timeS = next;
    },
    swapSpec(nextSpec: RingSpec) {
      spec = nextSpec;
      ringListener?.({
        spec: nextSpec,
        address: { ring: nextSpec.name, overrides: {}, flags: ['ecology'] } as never,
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

describe('M3 Live Seasonal Migration Corridors & Option B Ecology Bridge (apps/web/src/ecology)', () => {
  it('enforces O’Neill Option B even (6) & odd (3) glass-bay honesty (0 biomass/growth/migration over glass vs live over land)', async () => {
    const spec6 = makeOptionBSpec(6);
    const spec3 = makeOptionBSpec(3);
    const openSpec = ringSpecFromName('verdant-halo').spec;

    expect(optionBEcologyBandPairs(spec6)).toBe(3);
    expect(optionBEcologyBandPairs(spec3)).toBe(3);
    expect(optionBEcologyBandPairs(openSpec)).toBe(0);

    // Land strip 0 center = 1/12; Glass strip 0 center = 3/12 = 0.25.
    expect(isOneillOptionBEcologyWindow(spec6, 1 / 12)).toBe(false);
    expect(isOneillOptionBEcologyWindow(spec3, 1 / 12)).toBe(false);
    expect(isOneillOptionBEcologyWindow(spec6, 0.25)).toBe(true);
    expect(isOneillOptionBEcologyWindow(spec3, 0.25)).toBe(true);

    const h = makeEcologyHarness(spec6);
    const channel = new MessageChannel();
    const portPayloads: EcologyPortPayload[] = [];
    channel.port2.addEventListener('message', (ev: MessageEvent) => {
      portPayloads.push(ev.data as EcologyPortPayload);
    });
    channel.port2.start();

    const landS = (1 / 12) * spec6.circumferenceM;
    h.setPos({
      ts0: Math.floor(landS / TILE_BASE_M),
      s: landS - Math.floor(landS / TILE_BASE_M) * TILE_BASE_M,
      u: 0,
      h: 10,
    });

    const ctrl = attachEcologyHud(h.app, {
      win: h.win,
      renderPort: channel.port1,
      intervalMs: 0,
      maxCells: 128,
      warmupSteps: 2,
      colsPerPoll: 4,
    });

    const landSnap = ctrl.sampleNow();
    expect(landSnap?.onOptionBGlass).toBe(false);
    expect(landSnap?.growthScale).toBeGreaterThan(0);

    // Move camera directly over Option B Glass Bay 0 center (sNorm = 0.25).
    const glassS = 0.25 * spec6.circumferenceM;
    h.setPos({
      ts0: Math.floor(glassS / TILE_BASE_M),
      s: glassS - Math.floor(glassS / TILE_BASE_M) * TILE_BASE_M,
      u: 0,
      h: 10,
    });

    const glassSnap = ctrl.sampleNow();
    expect(glassSnap?.onOptionBGlass).toBe(true);
    expect(glassSnap?.totalProducer).toBe(0);
    expect(glassSnap?.totalConsumer).toBe(0);
    expect(glassSnap?.growthScale).toBe(0);
    expect(glassSnap?.dominantSpeciesId).toBeNull();
    expect(glassSnap?.migrationIntensity).toBe(0);
    expect(glassSnap?.migrationHeadingLabel).toBe('local');

    await vi.waitFor(() => expect(portPayloads.length).toBeGreaterThanOrEqual(2), {
      interval: 1,
      timeout: 5_000,
    });
    const latestRender = portPayloads.at(-1);
    expect(latestRender?.type).toBe('setState');
    if (latestRender?.type === 'setState') {
      expect(latestRender.state.totalProducer).toBe(0);
      expect(latestRender.state.totalConsumer).toBe(0);
      expect(latestRender.state.growthScale).toBe(0);
    }

    // Option B corridors returned by listMigrationCorridors stay strictly off glass bays.
    const corridors = ctrl.listMigrationCorridors(8);
    for (const c of corridors) {
      const cSNorm = c.sM / spec6.circumferenceM;
      expect(isOneillOptionBEcologyWindow(spec6, cSNorm)).toBe(false);
    }

    ctrl.stop();
    channel.port2.close();
  });

  it('enriches arcward:ecology snapshots with live seasonal migration flow, isolates ring swaps, supports 22+ generators, and meets CPU budget', async () => {
    expect(listWorldGenerators().length).toBeGreaterThanOrEqual(22);

    const specA = {
      ...ringSpecFromName('verdant-halo').spec,
      generator: 'sea-stacks-v1' as const,
    };
    const specB = {
      ...ringSpecFromName('amber-arc').spec,
      generator: 'limestone-cenotes-v1' as const,
    };
    const h = makeEcologyHarness(specA);
    const ctrl = attachEcologyHud(h.app, {
      win: h.win,
      intervalMs: 0,
      maxCells: 128,
      warmupSteps: 2,
      colsPerPoll: 4,
    });

    const snapA = ctrl.sampleNow();
    expect(snapA).not.toBeNull();
    expect(snapA?.onOptionBGlass).toBe(false);
    expect(snapA?.seasonQuarter).toMatch(/^(spring-bloom|summer-peak|autumn-drift|winter-refuge)$/);
    expect(Number.isFinite(snapA?.migrationHeadingRad)).toBe(true);
    expect(Number.isFinite(snapA?.migrationIntensity)).toBe(true);
    expect(Number.isFinite(snapA?.migrationForageIndex)).toBe(true);
    expect((snapA?.activeCorridorCount ?? 0) >= 0).toBe(true);
    expect(h.dispatched.at(-1)?.seasonQuarter).toBe(snapA?.seasonQuarter);
    expect(formatMigrationBearing(1, 0, 0.5)).toBe('spinward');
    expect(formatMigrationBearing(-0.8, 0.6, 0.5)).toBe('antispinward-rimward');
    expect(formatMigrationBearing(1, 0, 0.01)).toBe('local');

    // Ring hot-swap clears corridor cache and re-initializes cleanly.
    const firstKey = snapA?.ringKey;
    h.swapSpec(specB);
    const snapB = ctrl.sampleNow();
    expect(snapB?.ringKey).not.toBe(firstKey);
    expect(ctrl.listMigrationCorridors(4).length).toBeLessThanOrEqual(4);

    // Hot-path poll budget: real target < 0.50 ms/poll (10x CI cap 5.0 ms/poll).
    const m = await measureBudget(
      () => {
        ctrl.sampleNow();
      },
      { warmups: 5, rounds: 30 },
    );
    console.log(
      `[web-ecology-migration] sampleNow=${m.ms.toFixed(4)} ms (norm ${m.normalisedMs.toFixed(4)} ms, factor ${m.runnerFactor.toFixed(2)}, real budget 0.50 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(5.0);

    ctrl.stop();
    expect(ctrl.listMigrationCorridors()).toEqual([]);
  });

  it('v3: classifies multi-tile Option B 3L+3W (even 6, odd 3, defaulted oneill-banded-v1) strips and covers all 26 curated generators + future 27+ fallback', () => {
    const spec6 = makeOptionBSpec(6);
    const spec3 = makeOptionBSpec(3);
    const omittedBandsSpec: RingSpec = {
      ...spec6,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const optionASpec: RingSpec = {
      ...ringSpecFromName('island-three', cylinderPresets.islandThree).spec,
      bands: 1,
      generator: 'oneill-habitat-v1',
    };
    const openSpec = ringSpecFromName('verdant-halo').spec;

    expect(optionBEcologyBandPairs(omittedBandsSpec)).toBe(3);
    expect(optionBEcologyBandPairs(optionASpec)).toBe(0);

    // Multi-tile absS(pos) classification across even 6, odd 3, and defaulted oneill-banded-v1.
    const landS = (1 / 12) * spec6.circumferenceM;
    const glassS = 0.25 * spec6.circumferenceM;
    const land2S = (5 / 12) * spec6.circumferenceM + spec6.circumferenceM; // wraps cleanly across +1 circumference
    const toPos = (absS: number) => {
      const ts0 = Math.floor(absS / TILE_BASE_M);
      return { ts0, s: absS - ts0 * TILE_BASE_M };
    };
    for (const spec of [spec6, spec3, omittedBandsSpec]) {
      expect(classifyEcologyOptionBStrip(spec, toPos(landS))).toMatchObject({
        kind: 'land',
        index: 1,
        total: 3,
        isOptionB: true,
        onOptionBGlass: false,
        label: 'Land Strip 1/3',
      });
      expect(classifyEcologyOptionBStrip(spec, toPos(glassS))).toMatchObject({
        kind: 'window',
        index: 1,
        total: 3,
        isOptionB: true,
        onOptionBGlass: true,
        label: 'Glass Window Bay 1/3',
      });
      expect(classifyEcologyOptionBStrip(spec, toPos(land2S))).toMatchObject({
        kind: 'land',
        index: 2,
        total: 3,
        isOptionB: true,
        onOptionBGlass: false,
        label: 'Land Strip 2/3',
      });
    }
    expect(classifyEcologyOptionBStrip(optionASpec, { ts0: 0, s: 0 })).toMatchObject({
      kind: 'land',
      isOptionB: false,
      label: 'Full-Hull Cylinder',
    });
    expect(classifyEcologyOptionBStrip(openSpec, { ts0: 0, s: 0 })).toMatchObject({
      kind: 'open',
      isOptionB: false,
      label: 'Open Ring',
    });

    // All 26 curated generators + every live registered generator + synthetic future 27+ slug fallback.
    expect(listEcologyFlavorGeneratorIds().length).toBe(27);
    expect(lineageKeys(ECOLOGY_GENERATOR_FLAVORS).length).toBe(27);
    for (const g of listWorldGenerators()) {
      const fl = resolveEcologyMigrationFlavor({ ends: 'rim', bands: 0, generator: g.id });
      expect(fl.generatorId).toBe(g.id);
      expect(fl.biomeLabel.length).toBeGreaterThan(2);
      expect(fl.corridorFlavor.length).toBeGreaterThan(4);
    }
    for (const [id, expectedCorridor] of [
      ['sea-stacks-v1', 'Coastal Headland Flyway'],
      ['limestone-cenotes-v1', 'Sinkhole Canopy Trail'],
      ['mangrove-deltas-v1', 'Estuarine Tidal Drift'],
      ['obsidian-steppes-v1', 'Escarpment Ridge Trail'],
      ['bioluminescent-fjords-v1', 'Luminous Fjord Drift'],
      ['redwood-calderas-v1', 'Old-Growth Basin Circuit'],
    ] as const) {
      expect(
        resolveEcologyMigrationFlavor({ ends: 'rim', bands: 0, generator: id }).corridorFlavor,
      ).toBe(expectedCorridor);
    }
    const future = resolveEcologyMigrationFlavor({
      ends: 'rim',
      bands: 0,
      generator: 'unregistered-future-biome-v9',
    });
    expect(future.biomeLabel).toBe('Unregistered Future Biome');
    expect(future.seasonalCue).toContain('unregistered-future-biome-v9');

    // Live controller emits additive stripLabel/stripKind/biomeFlavor while keeping all existing fields intact.
    const h = makeEcologyHarness(omittedBandsSpec);
    h.setPos({ ...toPos(landS), u: 0, h: 10 });
    const ctrl = attachEcologyHud(h.app, {
      win: h.win,
      intervalMs: 0,
      maxCells: 64,
      warmupSteps: 1,
      colsPerPoll: 4,
    });
    const landSnap = ctrl.sampleNow();
    expect(landSnap?.stripLabel).toBe('Land Strip 1/3');
    expect(landSnap?.stripKind).toBe('land');
    expect(landSnap?.biomeFlavor).toBe('Land-Strip Corridor');
    expect(ctrl.getStripInfo().label).toBe('Land Strip 1/3');
    expect(ctrl.getBiomeFlavor().generatorId).toBe('oneill-banded-v1');

    h.setPos({ ...toPos(glassS), u: 0, h: 10 });
    const glassSnap = ctrl.sampleNow();
    expect(glassSnap?.stripLabel).toBe('Glass Window Bay 1/3');
    expect(glassSnap?.stripKind).toBe('window');
    expect(glassSnap?.onOptionBGlass).toBe(true);
    ctrl.stop();
  });

  it('v4: honors explicit Option A bands<=1 & open rings on oneill-banded-v1, case-insensitive/NaN bands, Object.hasOwn prototype safety & mobile/caption CSS', () => {
    const baseBanded = makeOptionBSpec(6);

    // Explicit Option A (bands: 1 or 0) on oneill-banded-v1 must return 0 (never falsely trigger Option B).
    expect(resolveEcologyOptionBPairCount({ ...baseBanded, bands: 1 })).toBe(0);
    expect(resolveEcologyOptionBPairCount({ ...baseBanded, bands: 0 })).toBe(0);
    expect(optionBEcologyBandPairs({ ...baseBanded, bands: 1 })).toBe(0);
    expect(
      classifyEcologyOptionBStrip({ ...baseBanded, bands: 1 }, { ts0: 80, s: 0 }).isOptionB,
    ).toBe(false);

    // Open ring (ends !== 'caps') with oneill-banded-v1 must return 0.
    expect(
      resolveEcologyOptionBPairCount({
        ends: 'rim',
        bands: undefined,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);

    // Non-finite bands + trimmed uppercase oneill-banded-v1 on ends === 'caps' defaults to 3 pairs (3L+3W).
    expect(
      resolveEcologyOptionBPairCount({
        ends: 'caps',
        bands: Number.NaN,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);

    // Case-insensitive curated generator lookup + Object.hasOwn prototype safety.
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedEcologyGenerator(protoKey)).toBe(false);
    }
    expect(hasCuratedEcologyGenerator(' REDWOOD-CALDERAS-V1 ')).toBe(true);
    expect(
      resolveEcologyMigrationFlavor({ ends: 'rim', bands: 0, generator: ' REDWOOD-CALDERAS-V1 ' })
        .generatorId,
    ).toBe('redwood-calderas-v1');
    expect(
      resolveEcologyMigrationFlavor({
        ends: 'rim',
        bands: 0,
        generator: 'BIOLUMINESCENT-FJORDS-V1',
      }).biomeLabel,
    ).toBe('Bioluminescent Fjords');

    // v4 CSS contracts: caption/toast standalone yields, mobile clamp, reduced-motion, zero !important.
    expect(ECOLOGY_HUD_CSS).not.toContain('!important');
    expect(ECOLOGY_HUD_CSS).toContain('box-sizing: border-box;');
    expect(ECOLOGY_HUD_CSS).toContain('.aw-p-audio-captions:not([hidden]):not(:empty)');
    expect(ECOLOGY_HUD_CSS).toContain('.aw-toast.aw-show');
    expect(ECOLOGY_HUD_CSS).toContain('@media (max-width: 600px)');
    expect(ECOLOGY_HUD_CSS).toContain('@media (prefers-reduced-motion: reduce)');

    // Hardening guards: control-char stripping, array spec rejection, and nullish HUD formatting.
    expect(
      resolveEcologyMigrationFlavor({
        ends: 'rim',
        bands: 0,
        generator: ' \x07REDWOOD-CALDERAS-V1\x1b ',
      }).generatorId,
    ).toBe('redwood-calderas-v1');
    expect(
      resolveEcologyMigrationFlavor(
        [] as unknown as Parameters<typeof resolveEcologyMigrationFlavor>[0],
      ).generatorId,
    ).toBe('ring-v1');
    expect(formatMigrationHudText(null as unknown as WebEcologyMigrationSummary)).toBe('steady');
  });
});
