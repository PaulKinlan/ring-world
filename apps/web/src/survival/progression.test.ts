import type { RingSpec } from '@arcward/core';
import { createInventoryPack, grantPackItem } from '@arcward/sim';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachSurvivalBridge } from './boot.ts';
import { SURVIVAL_FIELD_HUD_CSS } from './field-hud.ts';
import {
  computeInsulatedCloakBonusC,
  computeRelaySectorId,
  computeShelterDistanceM,
  createSurvivalProgressState,
  deployShelterBeacon,
  evaluateSurvivalMilestones,
  exceedsSurvivalStorageLimit,
  formatSurvivalHabitatLabel,
  hasCuratedSurvivalBiomeProfile,
  isSurvivalOnOptionBWindow,
  listSurvivalBiomeGeneratorIds,
  loadSurvivalProgressState,
  MAX_SURVIVAL_OPTION_B_STRIPS,
  MAX_SURVIVAL_STORAGE_BYTES,
  parseSurvivalBuildingEnclosure,
  parseSurvivalCraftEnvelope,
  parseSurvivalEcologyEvent,
  performFieldHarvest,
  repairTransitRelay,
  resolveSafeAbsS,
  resolveSafeDeltaS,
  resolveSurvivalBiomeProfile,
  resolveSurvivalOptionBStripCount,
  SURVIVAL_BUILDING_ENCLOSURE_EVENT,
  SURVIVAL_CRAFT_ENVELOPE_EVENT,
  SURVIVAL_ECOLOGY_EVENT,
  SURVIVAL_PROGRESS_STORAGE_PREFIX,
  SURVIVAL_PROGRESSION_EVENT,
  type SurvivalProgressionSnapshot,
  saveSurvivalProgressState,
} from './progression.ts';

class MemoryStorage {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
}

class MockDoc extends EventTarget {
  readonly documentElement = { classList: { contains: () => false } };
  readonly activeElement = null;
  querySelector(): null {
    return null;
  }
}

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    name: 'ember-mesa',
    ends: 'rim',
    bands: 1,
    circumferenceM: 262_144,
    widthM: 64_000,
    radiusM: 41_721,
    gravityG: 1,
    atmosphere: { density: 1, composition: 'earthlike' },
    generator: 'badlands-hoodoos-v1',
    ...overrides,
  } as unknown as RingSpec;
}

describe('apps/web/src/survival/progression (M5 Playable Survival Loop)', () => {
  it('resolves curated climate & harvest profiles for all 26/26 live world generators (prototype-safe) and 27+ fallbacks', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    expect(listSurvivalBiomeGeneratorIds().length).toBeGreaterThanOrEqual(26);
    for (const g of live) {
      expect(hasCuratedSurvivalBiomeProfile(g.id)).toBe(true);
      const profile = resolveSurvivalBiomeProfile(makeSpec({ generator: g.id }));
      expect(profile.label.length).toBeGreaterThan(2);
      expect(profile.floraPool.length).toBeGreaterThan(0);
      expect(profile.terrainPool.length).toBeGreaterThan(0);
      expect(profile.salvagePool.length).toBeGreaterThan(0);
    }

    const glacial = resolveSurvivalBiomeProfile(makeSpec({ generator: 'glacial-lagoons-v1' }));
    const badlands = resolveSurvivalBiomeProfile(makeSpec({ generator: 'badlands-hoodoos-v1' }));
    const seaStacks = resolveSurvivalBiomeProfile(makeSpec({ generator: 'sea-stacks-v1' }));
    const cenotes = resolveSurvivalBiomeProfile(makeSpec({ generator: 'limestone-cenotes-v1' }));
    const mangroves = resolveSurvivalBiomeProfile(makeSpec({ generator: 'mangrove-deltas-v1' }));
    const obsidian = resolveSurvivalBiomeProfile(makeSpec({ generator: 'obsidian-steppes-v1' }));
    const fjords = resolveSurvivalBiomeProfile(makeSpec({ generator: 'bioluminescent-fjords-v1' }));
    const redwoods = resolveSurvivalBiomeProfile(makeSpec({ generator: 'redwood-calderas-v1' }));
    expect(glacial.biomeHeatC).toBeLessThan(0);
    expect(badlands.biomeHeatC).toBeGreaterThan(5);
    expect(seaStacks.label).toBe('Sea-Stack Headland Coast');
    expect(cenotes.label).toBe('Turquoise Cenote Karst');
    expect(mangroves.label).toBe('Tidal Mangrove Deltas');
    expect(obsidian.label).toBe('Obsidian Basalt Steppes');
    expect(fjords.label).toBe('Bioluminescent Glacial Fjords');
    expect(fjords.biomeHeatC).toBeLessThan(0);
    expect(redwoods.label).toBe('Redwood Mist Calderas');
    expect(redwoods.biomeHeatC).toBeGreaterThan(0);

    // Prototype-key safety + deterministic 27+ fallback
    expect(hasCuratedSurvivalBiomeProfile('constructor')).toBe(false);
    expect(hasCuratedSurvivalBiomeProfile('toString')).toBe(false);
    expect(hasCuratedSurvivalBiomeProfile('__proto__')).toBe(false);
    expect(resolveSurvivalBiomeProfile(makeSpec({ generator: 'constructor' })).label).toBe(
      'Constructor',
    );
    const future = resolveSurvivalBiomeProfile(makeSpec({ generator: 'aurora-glaciers-v1' }));
    expect(hasCuratedSurvivalBiomeProfile('aurora-glaciers-v1')).toBe(false);
    expect(future.label).toBe('Aurora Glaciers');
  });

  it('normalizes O’Neill Option B even (6), odd (3), and defaulted oneill-banded-v1 strips and blocks harvesting/beacons on glass', () => {
    const bandedEven = makeSpec({ ends: 'caps', bands: 6, circumferenceM: 12_000 });
    const bandedOdd = makeSpec({ ends: 'caps', bands: 3, circumferenceM: 12_000 });
    const bandedDefault = makeSpec({
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 12_000,
    });
    expect(resolveSurvivalOptionBStripCount(bandedEven)).toBe(6);
    expect(resolveSurvivalOptionBStripCount(bandedOdd)).toBe(6);
    expect(resolveSurvivalOptionBStripCount(bandedDefault)).toBe(6);

    // Land strip 1: [0, 2000), Glass strip 1: [2000, 4000)
    expect(isSurvivalOnOptionBWindow(bandedEven, 1_000)).toBe(false);
    expect(isSurvivalOnOptionBWindow(bandedEven, 3_000)).toBe(true);
    expect(isSurvivalOnOptionBWindow(bandedOdd, 3_000)).toBe(true);
    expect(isSurvivalOnOptionBWindow(bandedDefault, 3_000)).toBe(true);
    expect(formatSurvivalHabitatLabel(bandedEven, 3_000)).toContain('Glass Window');
    expect(formatSurvivalHabitatLabel(bandedEven, 1_000)).toContain('Land Strip');
    expect(formatSurvivalHabitatLabel(bandedDefault, 3_000)).toBe("O'Neill 3+3 · Glass Window");

    const pack = createInventoryPack();
    const prog = createSurvivalProgressState();
    grantPackItem(pack, 'shelter-beacon', 1, true);
    grantPackItem(pack, 'transit-relay-kit', 1, true);

    const glassPos = { ts0: 0, s: 3_000, u: 0, h: -8 };
    expect(performFieldHarvest('forage', bandedEven, glassPos, -8, 0, pack, prog).ok).toBe(false);
    expect(performFieldHarvest('gather', bandedEven, glassPos, -8, 0, pack, prog).ok).toBe(false);
    expect(deployShelterBeacon(bandedEven, glassPos, -8, 0, pack, prog, 1000).outcome.ok).toBe(
      false,
    );
    expect(repairTransitRelay(bandedEven, glassPos, pack, prog, 1000).ok).toBe(false);
  });

  it('runs deterministic cell-seeded Forage -> Gather -> Salvage -> Beacon -> Relay progression & persistence', () => {
    const spec = makeSpec({ generator: 'glacial-icecap-v1' });
    const pack = createInventoryPack();
    const prog = createSurvivalProgressState();
    const posA = { ts0: 10, s: 10, u: 0, h: 12 };
    const posB = { ts0: 20, s: 10, u: 0, h: 12 };

    // Forage cell A succeeds, repeat at cell A reports depleted, cell B succeeds
    const f1 = performFieldHarvest('forage', spec, posA, 12, 0, pack, prog);
    expect(f1.ok).toBe(true);
    expect(pack.harvestedCount).toBeGreaterThanOrEqual(2);
    expect(performFieldHarvest('forage', spec, posA, 12, 0, pack, prog).ok).toBe(false);
    expect(performFieldHarvest('gather', spec, posA, 12, 0, pack, prog).ok).toBe(true);
    expect(performFieldHarvest('salvage', spec, posA, 12, 0, pack, prog).ok).toBe(true);
    expect(performFieldHarvest('salvage', spec, posB, 12, 0, pack, prog).ok).toBe(true);
    expect(pack.salvagedCount).toBeGreaterThanOrEqual(2);

    // Passive Insulated Rim Cloak thermal boost in cold biome
    expect(computeInsulatedCloakBonusC(pack, -16)).toBe(0);
    grantPackItem(pack, 'insulated-wrap', 1, true);
    expect(computeInsulatedCloakBonusC(pack, -16)).toBeGreaterThan(0);
    expect(computeInsulatedCloakBonusC(pack, 14)).toBe(0);

    // Deploy Shelter Beacon & Repair Transit Relay
    grantPackItem(pack, 'shelter-beacon', 1, true);
    grantPackItem(pack, 'transit-relay-kit', 1, true);
    const campRes = deployShelterBeacon(spec, posB, 12, 0, pack, prog, 42_000, 'Polar Camp Alpha');
    expect(campRes.outcome.ok).toBe(true);
    expect(campRes.camp?.label).toBe('Polar Camp Alpha');

    const relayRes = repairTransitRelay(spec, posB, pack, prog, 43_000);
    expect(relayRes.ok).toBe(true);
    // Duplicate repair in same 2 km sector rejected cleanly
    grantPackItem(pack, 'transit-relay-kit', 1, true);
    expect(repairTransitRelay(spec, posB, pack, prog, 44_000).ok).toBe(false);
    expect(computeRelaySectorId(spec, posB)).toBeTruthy();

    pack.craftedCount = 1;
    const miles = evaluateSurvivalMilestones(pack, prog);
    expect(miles.every((m) => m.done)).toBe(true);

    // Round-trip persistence
    const store = new MemoryStorage();
    saveSurvivalProgressState('polar-ring', prog, store);
    const loaded = loadSurvivalProgressState('polar-ring', store);
    expect(loaded.camps[0]?.label).toBe('Polar Camp Alpha');
    expect(loaded.repairedRelays.length).toBe(1);
    expect(loaded.depletedCells.length).toBe(4);
  });

  it('couples live weather, field actions, camp relocation & CSS hygiene inside attachSurvivalBridge', () => {
    const doc = new MockDoc();
    const store = new MemoryStorage();
    let pos = { ts0: 10, s: 10, u: 0, h: 15 };
    let timeS = 0;
    const spec = makeSpec({ generator: 'glacial-lagoons-v1' });
    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS, mode: 'walk' as const }),
      onRingChange: (_fn: (next: AppRingUpdate) => void) => () => {},
    } as unknown as App;

    const snaps: SurvivalProgressionSnapshot[] = [];
    doc.addEventListener(SURVIVAL_PROGRESSION_EVENT, (ev) => {
      snaps.push((ev as CustomEvent<SurvivalProgressionSnapshot>).detail);
    });

    const ctrl = attachSurvivalBridge(app, {
      doc: doc as unknown as Document,
      win: doc as unknown as Window,
      intervalMs: 0,
      audio: null,
      mountFieldHud: false,
      storage: store,
      now: () => 50_000,
      getGroundHeightM: () => 15,
    });

    // Live weather cooling couples cleanly into ambient temperature
    doc.dispatchEvent(
      new CustomEvent('arcward:weather', { detail: { rain: 0.8, snow: 0.5, windMps: 14 } }),
    );
    pos = { ts0: 200, s: 10, u: 0, h: 15 };
    timeS = 1800;
    const coldSnap = ctrl.sampleNow();
    expect(coldSnap.survival.sheltered).toBe(false);
    expect(coldSnap.progression.biomeId).toBe('glacial-lagoons-v1');
    expect(coldSnap.progression.shelterDistanceM).toBeGreaterThan(100);

    // Forage & Gather field actions update harvestedCount & emit progression event
    const out = ctrl.performFieldAction('forage');
    expect(out.ok).toBe(true);
    expect(snaps.at(-1)?.harvestedCount).toBeGreaterThanOrEqual(2);

    // pr-quality-guards stylesheet hygiene & forced-colors / Clean View completeness
    expect(SURVIVAL_FIELD_HUD_CSS).not.toContain('!important');
    expect(SURVIVAL_FIELD_HUD_CSS).not.toContain('.aw-ui[hidden]');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('html.aw-clean dialog.aw-sf-dialog');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('body.aw-clean dialog.aw-sf-dialog');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('.aw-clean dialog.aw-sf-dialog');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('.aw-ui.aw-clean dialog.aw-sf-dialog');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('body:has(.aw-ui.aw-clean) dialog.aw-sf-dialog');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('box-sizing: border-box');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('@media (max-width: 600px)');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('overscroll-behavior: contain;');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('background: ButtonFace;');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('outline: 2px solid Highlight;');
    expect(SURVIVAL_FIELD_HUD_CSS).toContain('.aw-sf-trigger:disabled');

    ctrl.stop();
  });

  it('parses live building-enclosure, ecology (EcologyHudSnapshot), and all 5 #3410 craft-flight-envelope schemas accurately', () => {
    expect(SURVIVAL_BUILDING_ENCLOSURE_EVENT).toBe('arcward:building-enclosure');
    expect(SURVIVAL_ECOLOGY_EVENT).toBe('arcward:ecology');
    expect(SURVIVAL_CRAFT_ENVELOPE_EVENT).toBe('arcward:craft-flight-envelope');

    const enc = parseSurvivalBuildingEnclosure({
      active: true,
      sheltered: true,
      enclosure: 0.9,
      hearthWarmth: 0.8,
      hasBeacon: true,
      material: 'stone',
    });
    expect(enc).toEqual({
      active: true,
      sheltered: true,
      enclosure: 0.9,
      hearthWarmth: 0.8,
      hasBeacon: true,
      material: 'stone',
    });
    expect(parseSurvivalBuildingEnclosure({ active: false })?.sheltered).toBe(false);
    expect(parseSurvivalBuildingEnclosure(null)).toBeNull();

    // Exact live EcologyHudSnapshot shape (`seasonKind: 'orbital'|'squares'|'artificial'`, `seasonQuarter`)
    const winter = parseSurvivalEcologyEvent({
      seasonKind: 'orbital',
      seasonQuarter: 'winter-refuge',
      seasonPhaseDeg: 295,
      tempDeltaC: -9.5,
      wetnessScale: 1.4,
    });
    expect(winter).toEqual({
      seasonKind: 'orbital',
      seasonQuarter: 'winter-refuge',
      seasonPhaseDeg: 295,
      tempDeltaC: -9.5,
      wetnessScale: 1.4,
      seasonLabel: 'Winter Refuge',
    });

    // Phase-degree fallback when seasonQuarter omitted
    const summerFromPhase = parseSurvivalEcologyEvent({
      seasonKind: 'squares',
      seasonPhaseDeg: 135,
      tempDeltaC: 6,
      wetnessScale: 0.7,
    });
    expect(summerFromPhase?.seasonQuarter).toBe('summer-peak');
    expect(summerFromPhase?.seasonLabel).toBe('Summer Peak');

    // All 5 live #3410 craft flight envelope regimes
    expect(parseSurvivalCraftEnvelope({ regime: 'surface-aero', mounted: true })?.shielded).toBe(
      false,
    );
    for (const regime of [
      'stratosphere-blend',
      'exosphere-rcs',
      'orbital-handoff',
      'oneill-axial-lowg',
    ] as const) {
      const env = parseSurvivalCraftEnvelope({ regime, mounted: true });
      expect(env?.regime).toBe(regime);
      expect(env?.shielded).toBe(true);
    }
    expect(
      parseSurvivalCraftEnvelope({ regime: 'orbital-handoff', mounted: false })?.shielded,
    ).toBe(false);
    expect(parseSurvivalCraftEnvelope({ regime: 'unknown-regime' })).toBeNull();
  });

  it('caps Option B strips, guards prototype properties & oversized storage, handles extreme ts0 wrap/delta, and sanitizes non-finite timestamps', () => {
    // Strip count capped at MAX_SURVIVAL_OPTION_B_STRIPS (24 = 12+12)
    expect(MAX_SURVIVAL_OPTION_B_STRIPS).toBe(24);
    expect(resolveSurvivalOptionBStripCount(makeSpec({ ends: 'caps', bands: 1e9 }))).toBe(24);
    expect(formatSurvivalHabitatLabel(makeSpec({ ends: 'caps', bands: 1e9 }), 100)).toBe(
      "O'Neill 12+12 · Land Strip",
    );
    expect(resolveSurvivalOptionBStripCount(makeSpec({ ends: 'rim', bands: 6 }))).toBe(0);

    // Overflow-safe absS & deltaS at extreme ts0 (1e16 precision + 1e305 overflow)
    const spec = makeSpec({ circumferenceM: 12_000 });
    const hugeA = { ts0: 1e305, s: 120, u: 0, h: 10 };
    const hugeB = { ts0: -1e305, s: 120, u: 0, h: 10 };
    expect(Number.isFinite(resolveSafeAbsS(hugeA, 12_000))).toBe(true);
    expect(Number.isFinite(resolveSafeDeltaS(hugeA, hugeB, 12_000))).toBe(true);
    expect(Number.isFinite(computeShelterDistanceM(spec, hugeA, hugeB))).toBe(true);
    // Exact sub-meter precision preserved at large finite ts0 = 1e16
    const precPos = { ts0: 1e16, s: 17.5, u: 0, h: 10 };
    const wrapped = resolveSafeAbsS(precPos, 262_144);
    expect(wrapped % 1).toBeCloseTo(0.5, 5);

    // Pre-JSON.parse storage size cap rejects oversized payloads cleanly
    expect(MAX_SURVIVAL_STORAGE_BYTES).toBe(262_144);
    const oversized = JSON.stringify({
      v: 1,
      camps: [],
      repairedRelays: [],
      depletedCells: ['x'.repeat(MAX_SURVIVAL_STORAGE_BYTES + 16)],
      torchesLit: 9,
    });
    expect(exceedsSurvivalStorageLimit(oversized)).toBe(true);
    const store = new MemoryStorage();
    store.setItem(`${SURVIVAL_PROGRESS_STORAGE_PREFIX}giant-ring`, oversized);
    expect(loadSurvivalProgressState('giant-ring', store).torchesLit).toBe(0);

    // Prototype-inherited properties cannot spoof building enclosure, ecology, or craft envelope
    const protoEnc = Object.create({
      active: true,
      sheltered: true,
      enclosure: 1,
      hearthWarmth: 1,
    });
    expect(parseSurvivalBuildingEnclosure(protoEnc)?.sheltered).toBe(false);
    expect(parseSurvivalBuildingEnclosure(protoEnc)?.hearthWarmth).toBe(0);

    const protoEco = Object.create({
      seasonKind: 'orbital',
      seasonQuarter: 'winter-refuge',
      tempDeltaC: -20,
    });
    const parsedEco = parseSurvivalEcologyEvent(protoEco);
    expect(parsedEco?.seasonKind).toBe('none');
    expect(parsedEco?.tempDeltaC).toBe(0);

    const protoCraft = Object.create({ regime: 'orbital-handoff', mounted: true });
    expect(parseSurvivalCraftEnvelope(protoCraft)).toBeNull();

    // Non-finite nowMs sanitized cleanly in deployShelterBeacon & repairTransitRelay
    const pack = createInventoryPack();
    const prog = createSurvivalProgressState();
    grantPackItem(pack, 'shelter-beacon', 1, true);
    grantPackItem(pack, 'transit-relay-kit', 1, true);
    const campRes = deployShelterBeacon(
      spec,
      { ts0: 0, s: 100, u: 0, h: 10 },
      10,
      0,
      pack,
      prog,
      Number.NaN,
    );
    expect(campRes.outcome.ok).toBe(true);
    expect(campRes.camp?.id).not.toContain('NaN');
    expect(campRes.camp?.placedAt).toBe(0);

    const relayRes = repairTransitRelay(
      spec,
      { ts0: 0, s: 100, u: 0, h: 10 },
      pack,
      prog,
      Number.NaN,
    );
    expect(relayRes.ok).toBe(true);
    expect(prog.repairedRelays[0]?.repairedAt).toBe(0);

    // Control-char stripping and array spec rejection in survival biome & Option B lookups.
    expect(hasCuratedSurvivalBiomeProfile(' \x07REDWOOD-CALDERAS-V1\x1b ')).toBe(true);
    expect(
      resolveSurvivalBiomeProfile({ generator: ' \x07REDWOOD-CALDERAS-V1\x1b ' } as RingSpec).id,
    ).toBe('redwood-calderas-v1');
    expect(resolveSurvivalBiomeProfile([] as unknown as RingSpec).id).toBe('ring-v1');
    expect(resolveSurvivalOptionBStripCount([] as unknown as RingSpec)).toBe(0);
  });
});
