// Node unit tests for Wave 40 Pillar 4B `WorldExperienceController`, harmonic resonance,
// persistence byte-budget safety, 2 Hz proximity cadence, wrap-safe distances, and zero-HUD-spam
// CustomEvent emission (#5678).
import { type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import {
  createHorizonCuesPass,
  createHorizonCuesScratch,
  packHorizonCuesInto,
} from '@arcward/render';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { generateWorldExperienceDeck, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import {
  FIELD_GUIDE_EXPERIENCE_EVENT,
  parseFieldGuideLiveDiscovery,
} from '../field-guide/live-discoveries.ts';
import { createWorldExperienceController } from './controller.ts';
import {
  buildWorldExperienceSharePath,
  normalizePersistedExperiences,
  readDiscoveredExperiences,
  writeDiscoveredExperiences,
} from './field-guide-bridge.ts';
import { evaluateHarmonicResonance, SILENT_HARMONIC_CUE } from './harmonic-cue.ts';
import {
  EXPERIENCE_HARMONIC_EVENT,
  EXPERIENCE_PROXIMITY_INTERVAL_MS,
  EXPERIENCES_STORAGE_KEY,
  type HorizonCueSiteInput,
  MAX_EXPERIENCES_STORAGE_BYTES,
  RING_SPECIMEN_EVENT,
  type StorageLike,
  WORLD_EXPERIENCE_EVENT,
  type WorldExperienceDeck,
  type WorldExperienceSite,
} from './types.ts';

function makeMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
  };
}

function makeEventRecorder() {
  const events: Array<{ type: string; detail: unknown }> = [];
  return {
    events,
    target: {
      dispatchEvent(ev: Event) {
        events.push({ type: ev.type, detail: (ev as CustomEvent).detail });
        return true;
      },
    },
  };
}

function makeTestDeck(circumferenceM = 262_144): WorldExperienceDeck {
  const sites: WorldExperienceSite[] = [
    {
      id: 'site-sanctuary',
      kind: 'monolith-sanctuary',
      ringKey: 'v1:0123456789abcdef:0000',
      pos: { ts0: Math.floor(3_000 / TILE_BASE_M), s: 3_000 % TILE_BASE_M, u: 120, h: 85 },
      provinceStyleId: 'stillwater-pans',
      nameSeed: 41,
      radiusM: 80,
      cueRangeM: 12_000,
      cueKind: 'light-shaft',
      peakWindow: 'any',
      discoveryRadiusM: 180,
      updraftMps: 0,
      builderStyleFamily: 'lattice',
      inscriptionConcepts: ['signal', 'water', 'origin'],
      cueRgb: [0.92, 0.84, 0.6],
      harmonicHz: 112.4,
      duskResponse: 'gradual',
    },
    {
      id: 'site-spire',
      kind: 'geothermal-updraft-spire',
      ringKey: 'v1:0123456789abcdef:0000',
      pos: { ts0: Math.floor(7_500 / TILE_BASE_M), s: 7_500 % TILE_BASE_M, u: -400, h: 210 },
      provinceStyleId: 'needle-sea',
      nameSeed: 99,
      radiusM: 95,
      cueRangeM: 14_000,
      cueKind: 'thermal-flock',
      peakWindow: 'any',
      discoveryRadiusM: 220,
      updraftMps: 12.5,
      builderStyleFamily: 'monolith',
      cueRgb: [0.94, 0.72, 0.46],
      harmonicHz: 148.2,
      duskResponse: 'gradual',
    },
    {
      id: 'site-wrap-seam',
      kind: 'biolum-bloom-valley',
      ringKey: 'v1:0123456789abcdef:0000',
      pos: {
        ts0: Math.floor((circumferenceM - 80) / TILE_BASE_M),
        s: (circumferenceM - 80) % TILE_BASE_M,
        u: 0,
        h: 32,
      },
      provinceStyleId: 'redwold',
      nameSeed: 123,
      radiusM: 120,
      cueRangeM: 9_000,
      cueKind: 'dusk-glow',
      peakWindow: 'dusk-night',
      discoveryRadiusM: 200,
      updraftMps: 0,
      builderStyleFamily: 'terraced',
      cueRgb: [0.34, 0.92, 0.78],
      harmonicHz: null,
      duskResponse: 'gradual',
    },
  ];
  return {
    ringKey: 'v1:0123456789abcdef:0000',
    anchorPos: { ts0: 0, s: 0, u: 0, h: 40 },
    sites,
    digest: '0123456789abcdef',
  };
}

describe('WorldExperienceController & discovery bridge (#5678)', () => {
  it('throttles proximity evaluation to 2 Hz (500 ms), forwards sites to HorizonCuesSink, and discovers across the s = 0 / C wrap seam idempotently', () => {
    const C = 262_144;
    const storage = makeMemoryStorage();
    const rec = makeEventRecorder();
    let forwardedSites: readonly HorizonCueSiteInput[] = [];
    const ctrl = createWorldExperienceController({
      ringName: 'Aurelia Prime',
      circumferenceM: C,
      sink: {
        setSites(s) {
          forwardedSites = s;
        },
      },
      storage,
      target: rec.target,
    });

    const deck = makeTestDeck(C);
    ctrl.setDeck(deck);
    expect(forwardedSites.length).toBe(3);

    // Player at s = +60 m is 140 m across the wrap seam from site at C - 80 m (inside 200 m radius!).
    const posNearWrap: RingPos = { ts0: 0, s: 60, u: 0, h: 35 };
    const r1 = ctrl.step(posNearWrap, 1_000);
    expect(r1.evaluated).toBe(true);
    expect(r1.newlyDiscovered.length).toBe(1);
    expect(r1.newlyDiscovered[0]?.siteId).toBe('site-wrap-seam');
    expect(r1.newlyDiscovered[0]?.sharePath).toBe('/r/aurelia-prime?s=262064&u=0');
    expect(ctrl.isDiscovered(deck.ringKey, 'site-wrap-seam')).toBe(true);
    expect(rec.events.some((e) => e.type === WORLD_EXPERIENCE_EVENT)).toBe(true);

    // Within 500 ms cadence window => throttled cleanly (zero extra work).
    const r2 = ctrl.step(posNearWrap, 1_000 + EXPERIENCE_PROXIMITY_INTERVAL_MS - 100);
    expect(r2.evaluated).toBe(false);
    expect(r2.newlyDiscovered.length).toBe(0);

    // After 500 ms at same position => evaluated, but already-discovered site does NOT double-fire.
    const countBefore = rec.events.length;
    const r3 = ctrl.step(posNearWrap, 1_600);
    expect(r3.evaluated).toBe(true);
    expect(r3.newlyDiscovered.length).toBe(0);
    expect(rec.events.length).toBe(countBefore);

    // Reloading a new controller from the same storage preserves discovered state idempotently.
    const ctrl2 = createWorldExperienceController({
      ringName: 'Aurelia Prime',
      circumferenceM: C,
      storage,
      target: rec.target,
    });
    expect(ctrl2.isDiscovered(deck.ringKey, 'site-wrap-seam')).toBe(true);
    expect(ctrl2.discoveredCount).toBe(1);
  });

  it('emits spatial harmonic resonance within 1,200 m of monolith sanctuaries & geothermal spires and silences cleanly on departure/stop', () => {
    const C = 262_144;
    const deck = makeTestDeck(C);
    const rec = makeEventRecorder();
    const ctrl = createWorldExperienceController({
      ringName: 'Aurelia',
      circumferenceM: C,
      target: rec.target,
    });
    ctrl.setDeck(deck);

    // Far from all resonant sites => silent.
    const far = evaluateHarmonicResonance({ ts0: 0, s: 0, u: 0, h: 50 }, C, deck.sites);
    expect(far).toEqual(SILENT_HARMONIC_CUE);

    // 400 m away from monolith sanctuary => active lattice resonance.
    const nearPos: RingPos = {
      ts0: Math.floor(2_600 / TILE_BASE_M),
      s: 2_600 % TILE_BASE_M,
      u: 120,
      h: 85,
    };
    const r1 = ctrl.step(nearPos, 1_000);
    expect(r1.harmonic.active).toBe(true);
    expect(r1.harmonic.kind).toBe('monolith-sanctuary');
    expect(r1.harmonic.siteId).toBe('site-sanctuary');
    expect(r1.harmonic.gain).toBeGreaterThan(0.4);
    expect(r1.harmonic.fundamentalHz).toBeGreaterThan(55);
    expect(rec.events.some((e) => e.type === EXPERIENCE_HARMONIC_EVENT)).toBe(true);

    // Moving near geothermal spire switches harmonic source.
    const spirePos: RingPos = {
      ts0: Math.floor(7_200 / TILE_BASE_M),
      s: 7_200 % TILE_BASE_M,
      u: -400,
      h: 210,
    };
    const r2 = ctrl.step(spirePos, 2_000);
    expect(r2.harmonic.active).toBe(true);
    expect(r2.harmonic.kind).toBe('geothermal-updraft-spire');
    expect(r2.harmonic.siteId).toBe('site-spire');

    // stop() clears cues and emits silent harmonic update.
    ctrl.stop();
    expect(ctrl.lastHarmonic.active).toBe(false);
    const lastEv = rec.events[rec.events.length - 1];
    expect(lastEv?.type).toBe(EXPERIENCE_HARMONIC_EVENT);
    expect((lastEv?.detail as { active?: boolean } | undefined)?.active).toBe(false);
  });

  it('records ring-unique fauna morphology and alien flora lineage sightings once per specimen', () => {
    const rec = makeEventRecorder();
    const ctrl = createWorldExperienceController({
      ringName: 'Vesper',
      circumferenceM: 262_144,
      target: rec.target,
    });

    const first = ctrl.recordSpecimenSighting({
      category: 'fauna-morphology',
      ringKey: 'v1:abc:0',
      specimenId: 'sp-4',
      name: 'Crested Strider',
      archetype: 'grazer',
      traitsSummary: 'Six-limbed low-gravity strider with bioluminescent dorsal plates',
      gravityG: 0.42,
      starClass: 'orange',
    });
    const dup = ctrl.recordSpecimenSighting({
      category: 'fauna-morphology',
      ringKey: 'v1:abc:0',
      specimenId: 'sp-4',
      name: 'Crested Strider',
      archetype: 'grazer',
      traitsSummary: 'duplicate',
    });
    expect(first).toBe(true);
    expect(dup).toBe(false);
    expect(rec.events.filter((e) => e.type === RING_SPECIMEN_EVENT).length).toBe(1);
  });

  it('enforces 16 KB storage cap, rejects corrupt/prototype-polluted records, and sanitizes share paths', () => {
    const storage = makeMemoryStorage();
    // Corrupt JSON & oversized payload both return empty list safely.
    storage.store.set(EXPERIENCES_STORAGE_KEY, '{not-json');
    expect(readDiscoveredExperiences(storage)).toEqual([]);
    storage.store.set(EXPERIENCES_STORAGE_KEY, 'x'.repeat(MAX_EXPERIENCES_STORAGE_BYTES + 10));
    expect(readDiscoveredExperiences(storage)).toEqual([]);

    // Prototype-inherited objects cannot spoof persisted entries.
    const protoItem = Object.create({
      ringKey: 'v1:spoof',
      siteId: 's1',
      kind: 'monolith-sanctuary',
    });
    expect(normalizePersistedExperiences([protoItem])).toEqual([]);

    // Oversized write trims oldest records cleanly within MAX_EXPERIENCES_STORAGE_BYTES.
    const many = Array.from({ length: 160 }, (_, i) => ({
      ringKey: `v1:ring-${i}`,
      siteId: `site-${i}-${'a'.repeat(40)}`,
      kind: 'monolith-sanctuary' as const,
      provinceStyleId: 'redwold',
      discoveredAtMs: i * 1000,
      sharePath: `/r/ring-${i}?s=${i * 100}&u=0`,
    }));
    expect(writeDiscoveredExperiences(storage, many)).toBe(true);
    const written = storage.store.get(EXPERIENCES_STORAGE_KEY) ?? '';
    expect(written.length).toBeLessThanOrEqual(MAX_EXPERIENCES_STORAGE_BYTES);
    expect(readDiscoveredExperiences(storage).length).toBeGreaterThan(20);

    // Share path sanitization.
    expect(
      buildWorldExperienceSharePath('  Redwold!! Alpha  ', { ts0: 10, s: 12.6, u: -42.2, h: 5 }),
    ).toBe('/r/redwold-alpha?s=653&u=-42');
  });

  it('meets Rule 9 CPU proximity budget (<= 0.05 ms real budget, 10x test guard)', async () => {
    const C = 262_144;
    const deck = makeTestDeck(C);
    const ctrl = createWorldExperienceController({
      ringName: 'BenchRing',
      circumferenceM: C,
      minStepIntervalMs: 0,
    });
    ctrl.setDeck(deck);
    const farPos: RingPos = { ts0: 20, s: 0, u: 500, h: 60 };
    let tick = 1;
    const batch = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < batch; i++) {
        ctrl.step(farPos, tick++);
      }
    });
    const perCallMs = m.normalisedMs / batch;
    // Real budget: 0.05 ms; Rule 9 fails only at 10x (0.50 ms) in shared CI.
    expect(perCallMs).toBeLessThan(0.05 * 10);
  });

  it('integrates live @arcward/worldgen WorldExperienceDeck (#5674) with HorizonCuesPass, LifeDensityMode (#5672), and Field Guide', () => {
    const spec = ringSpecFromName('amber-tuned', presets.tuned).spec;
    const deck = generateWorldExperienceDeck(ringContext(spec));
    expect(deck.sites.length).toBeGreaterThanOrEqual(3);

    const pass = createHorizonCuesPass();
    const scratch = createHorizonCuesScratch();
    const packedCount = packHorizonCuesInto(spec, 0, 0, 1, 0.04, 1, 0.75, deck.sites, scratch);
    expect(packedCount).toBeGreaterThan(0);

    const storage = makeMemoryStorage();
    const rec = makeEventRecorder();
    const ctrl = createWorldExperienceController({
      ringName: spec.name,
      circumferenceM: spec.circumferenceM,
      sink: pass,
      storage,
      target: rec.target,
      lifeDensity: 'serene',
    });
    ctrl.setDeck(deck);
    expect(pass.siteCount).toBe(deck.sites.length);

    // Arrival at the first generated site dispatches an experience event accepted by Field Guide.
    const targetSite = deck.sites[0];
    expect(targetSite).toBeDefined();
    if (!targetSite) return;
    const arrived = ctrl.step(targetSite.pos, 1_000);
    expect(arrived.evaluated).toBe(true);
    expect(arrived.newlyDiscovered.map((d) => d.siteId)).toContain(targetSite.id);

    const expEvent = rec.events.find((e) => e.type === FIELD_GUIDE_EXPERIENCE_EVENT);
    expect(expEvent).toBeDefined();
    const guideUpdate = parseFieldGuideLiveDiscovery(
      FIELD_GUIDE_EXPERIENCE_EVENT,
      expEvent?.detail,
    );
    expect(guideUpdate?.action).toBe('set');
    if (guideUpdate?.action === 'set') {
      expect(guideUpdate.highlight.kind).toBe('experience');
      expect(guideUpdate.highlight.tier).toBe('M4');
      expect(guideUpdate.highlight.summary).toContain('/r/amber-tuned');
    }

    // Switching LifeDensityMode to 'minimal' silences harmonic cues and forwards (0, 0) to pass.
    const resonantSite = deck.sites.find(
      (s) => s.kind === 'monolith-sanctuary' || s.kind === 'geothermal-updraft-spire',
    );
    if (resonantSite) {
      const withResonance = ctrl.step(resonantSite.pos, 2_000);
      expect(withResonance.harmonic.active).toBe(true);
      if (resonantSite.harmonicHz) {
        expect(withResonance.harmonic.fundamentalHz).toBeCloseTo(resonantSite.harmonicHz, 2);
      }
      ctrl.setLifeDensity('minimal');
      expect(ctrl.lifeDensity).toBe('minimal');
      expect(ctrl.lastHarmonic.active).toBe(false);
      ctrl.setLifeDensity('rich');
      const restored = ctrl.step(resonantSite.pos, 3_000);
      expect(restored.harmonic.active).toBe(true);
    }
  });
});
