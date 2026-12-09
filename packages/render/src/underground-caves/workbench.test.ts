// Pure Node Vitest tests for UndergroundCavesPass workbench presets, lighting/vacuum overrides,
// reduced-motion pulse freeze, camera orbit, query parsing, and disposal (0 raw performance.now()).
import { LOOK_PITCH_LIMIT_RAD, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { CAVE_GLOW_HIGH_COUNT, CAVE_GLOW_LOW_COUNT } from './config.ts';
import { type UndergroundCavesDebugOverride, UndergroundCavesPass } from './pass.ts';
import {
  createUndergroundCavesWorkbenchController,
  deriveUndergroundCavesRingSpec,
  listUndergroundCavesWorkbenchPresets,
  mountUndergroundCavesWorkbench,
  parseUndergroundCavesWorkbenchQuery,
  UNDERGROUND_CAVES_WORKBENCH_PRESETS,
  type UndergroundCavesPassTarget,
  undergroundCavesWorkbenchPresetById,
} from './workbench.ts';

function makeMockCavesPass(): UndergroundCavesPassTarget & {
  rings: RingSpec[];
  contexts: Array<{ surfaceHeightM: number | null; enclosure: number | undefined }>;
  overrides: Array<UndergroundCavesDebugOverride | null>;
} {
  const rings: RingSpec[] = [];
  const contexts: Array<{ surfaceHeightM: number | null; enclosure: number | undefined }> = [];
  const overrides: Array<UndergroundCavesDebugOverride | null> = [];
  return {
    rings,
    contexts,
    overrides,
    lastInstanceCount: 0,
    lastCoalesced: false,
    setRing(ring) {
      rings.push(ring);
    },
    setCaveContext(surfaceHeightM, enclosure) {
      contexts.push({ surfaceHeightM, enclosure });
    },
    setDebugOverride(override) {
      overrides.push(override);
    },
  };
}

describe('packages/render/underground-caves/workbench', () => {
  it('exposes complete subterranean, thermal, vacuum, skip, and live presets', () => {
    const all = listUndergroundCavesWorkbenchPresets();
    expect(all).toBe(UNDERGROUND_CAVES_WORKBENCH_PRESETS);
    expect(all.map((p) => p.id)).toEqual([
      'surface-skip',
      'shallow-mouth',
      'fungal-grotto',
      'mineral-geode',
      'ember-foundry',
      'vacuum-cavern',
      'live-context',
    ]);
    expect(undergroundCavesWorkbenchPresetById('surface-skip').override).toBeNull();
    expect(undergroundCavesWorkbenchPresetById('vacuum-cavern').atmosphereDensity).toBe(0);
  });

  it('drives UndergroundCavesPass across presets, vacuum air-loss, quality tiers, and lighting schemes', () => {
    const baseRing = ringSpecFromName('emerald-vault', presets.tuned).spec;
    const pass = makeMockCavesPass();
    const events: string[] = [];
    const ctrl = createUndergroundCavesWorkbenchController(pass, {
      ring: baseRing,
      preset: 'surface-skip',
      quality: 'low',
      onChange: (snap) =>
        events.push(`${snap.preset}:${snap.quality}:${snap.expectedInstanceCount}`),
    });

    // Above ground skips at 0 instances.
    const skipSnap = ctrl.snapshot();
    expect(skipSnap.shouldDraw).toBe(false);
    expect(skipSnap.expectedInstanceCount).toBe(0);
    expect(skipSnap.glow.fungalGain).toBe(0);

    // Fungal grotto enables moist atmospheric spore haze at low quality count (160).
    const fungal = ctrl.applyPreset('fungal-grotto');
    expect(fungal.shouldDraw).toBe(true);
    expect(fungal.expectedInstanceCount).toBe(CAVE_GLOW_LOW_COUNT);
    expect(fungal.glow.fungalGain).toBeGreaterThan(0.3);

    // High quality switches expected instance count to 320.
    const hi = ctrl.setQuality('high');
    expect(hi.expectedInstanceCount).toBe(CAVE_GLOW_HIGH_COUNT);

    // Ember foundry peaks thermal gain cleanly.
    const ember = ctrl.applyPreset('ember-foundry');
    expect(ember.glow.emberGain).toBeGreaterThan(0.5);
    expect(ember.lightKind).toBe('artificial');

    // Vacuum cavern extinguishes fungal haze while mineral crystals still gleam.
    const vac = ctrl.applyPreset('vacuum-cavern');
    expect(vac.atmosphereDensity).toBe(0);
    expect(vac.glow.fungalGain).toBe(0);
    expect(vac.glow.mineralGain).toBeGreaterThan(0.4);

    // Switching lighting & condition updates ring without mutating caller's baseRing.
    const lit = ctrl.setLighting({ kind: 'artificial', condition: 0.4, timeFrac: 0.72 });
    expect(lit.lightKind).toBe('artificial');
    expect(lit.timeFrac).toBeCloseTo(0.72, 6);
    expect(baseRing.light.kind).toBe(
      ringSpecFromName('emerald-vault', presets.tuned).spec.light.kind,
    );

    expect(events.length).toBeGreaterThanOrEqual(5);
    expect(pass.overrides[pass.overrides.length - 1]).toEqual({
      depthBelowM: 48,
      enclosure: 0.95,
    });
  });

  it('computes live context depth cleanly, clamps NaN inputs, and freezes pulse under reducedMotion', () => {
    const baseRing = ringSpecFromName('obsidian-depth', presets.orbital).spec;
    const pass = makeMockCavesPass();
    const ctrl = createUndergroundCavesWorkbenchController(pass, {
      ring: baseRing,
      preset: 'live-context',
    });

    // Live camera height below surfaceHeightM sets depth dynamically without debug override.
    ctrl.setSurfaceContext({ surfaceHeightM: 25, enclosure: 0.9 });
    ctrl.setCamera({ h: -15, yaw: Math.PI * 3, pitch: 99, fovRad: -5 });
    const snap = ctrl.snapshot();
    expect(snap.override).toBeNull();
    expect(snap.resolvedDepthBelowM).toBeCloseTo(40, 6);
    expect(snap.camera.pitch).toBeCloseTo(LOOK_PITCH_LIMIT_RAD, 6);
    expect(snap.camera.fovRad).toBeGreaterThanOrEqual(0.35);
    expect(Math.abs(snap.camera.yaw)).toBeLessThanOrEqual(Math.PI + 1e-6);

    // Nudge depth & orbit camera safely.
    const nudged = ctrl.nudgeDepth(15);
    expect(nudged.resolvedDepthBelowM).toBeCloseTo(55, 6);
    ctrl.orbitCamera(0.5, Number.NaN);
    expect(Number.isFinite(ctrl.snapshot().camera.pitch)).toBe(true);

    // Reduced-motion freezes effective pulse timeS across stepView while leaving camera responsive.
    ctrl.stepView(0.5);
    const tBeforeLock = ctrl.packPreviewUniforms().uniforms[3] ?? -1;
    expect(tBeforeLock).toBeCloseTo(0.5, 6);

    ctrl.setReducedMotion(true);
    ctrl.stepView(0.75);
    ctrl.stepView(0.75);
    const tLocked = ctrl.packPreviewUniforms().uniforms[3] ?? -1;
    expect(tLocked).toBeCloseTo(0.5, 6);

    // Turning reducedMotion back off resumes without jumping across frozen gap.
    ctrl.setReducedMotion(false);
    ctrl.stepView(0.25);
    expect(ctrl.packPreviewUniforms().uniforms[3] ?? -1).toBeCloseTo(0.75, 6);

    const formatted = ctrl.formatStats({ frames: 120, gpuMs: 0.08 });
    expect(formatted).toContain('underground-caves');
    expect(formatted).toContain('frames=120');

    const realPass = new UndergroundCavesPass();
    const realCtrl = createUndergroundCavesWorkbenchController(realPass, {
      preset: 'mineral-geode',
    });
    expect(realCtrl.snapshot().shouldDraw).toBe(true);
    realCtrl.dispose();
    expect(typeof mountUndergroundCavesWorkbench).toBe('function');

    // Clean disposal clears pass debug override & context.
    ctrl.dispose();
    expect(pass.overrides[pass.overrides.length - 1]).toBeNull();
    expect(pass.contexts[pass.contexts.length - 1]).toEqual({ surfaceHeightM: null, enclosure: 0 });
  });

  it('parses workbench query params & derives non-mutating ring specs cleanly', () => {
    const parsed = parseUndergroundCavesWorkbenchQuery(
      '?preset=ember-foundry&tier=hero&depth=62&enclosure=0.85&surfaceH=14&atmos=0&light=artificial&timeFrac=1.25&reducedMotion=1&ring=bishop&hud=0',
    );
    expect(parsed).toEqual({
      preset: 'ember-foundry',
      quality: 'high',
      depthBelowM: 62,
      enclosure: 0.85,
      surfaceHeightM: 14,
      atmosphereDensity: 0,
      lightKind: 'artificial',
      timeFrac: 0.25,
      reducedMotion: true,
      ringPreset: 'bishop',
      hud: false,
    });

    const invalid = parseUndergroundCavesWorkbenchQuery('?preset=bogus&depth=-5&atmos=NaN');
    expect(invalid.preset).toBeUndefined();
    expect(invalid.depthBelowM).toBe(0);
    expect(invalid.atmosphereDensity).toBeUndefined();

    const base = ringSpecFromName('test-ring', presets.small).spec;
    const originalAtmosDensity = base.atmosphere.density;
    const derived = deriveUndergroundCavesRingSpec(base, {
      lightKind: 'orbital',
      atmosphereDensity: 0.2,
      oceanFraction: 0.9,
    });
    expect(derived.light.kind).toBe('orbital');
    expect(derived.atmosphere.density).toBeCloseTo(0.2, 6);
    expect(derived.oceanFraction).toBeCloseTo(0.9, 6);
    expect(base.atmosphere.density).toBe(originalAtmosDensity);
  });

  it('keeps packPreviewUniforms well under CPU budget', async () => {
    const pass = makeMockCavesPass();
    const ctrl = createUndergroundCavesWorkbenchController(pass, {
      preset: 'mineral-geode',
    });
    // Real controller preview packing budget < 0.05 ms/call (5 ms / 100 calls); 10x CI limit = 50 ms.
    const measurement = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) ctrl.packPreviewUniforms();
      },
      { rounds: 5, warmups: 1 },
    );
    expect(measurement.normalisedMs).toBeLessThan(50);
  });
});
