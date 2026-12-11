// Pure Node Vitest tests for EcologyPass interactive workbench presets, overrides, camera orbit,
// reduced-motion behavior, and disposal (0 raw performance.now() calls).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyViewState, LOOK_PITCH_LIMIT_RAD } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { EcologySkipReason } from './pass.ts';
import {
  ECOLOGY_ALTITUDE_FADE_END_M,
  type EcologyDebugOverride,
  type EcologyFieldState,
} from './types.ts';
import {
  createEcologyWorkbenchController,
  ECOLOGY_WORKBENCH_PRESETS,
  type EcologyPassTarget,
  ecologyWorkbenchPresetById,
  listEcologyWorkbenchPresets,
  resolveMountedEcologyAltitudeM,
} from './workbench.ts';

function makeMockEcologyPass(): EcologyPassTarget & {
  activeCalls: boolean[];
  reducedCalls: boolean[];
  states: Array<EcologyFieldState | null>;
  overrides: Array<EcologyDebugOverride | null>;
} {
  const activeCalls: boolean[] = [];
  const reducedCalls: boolean[] = [];
  const states: Array<EcologyFieldState | null> = [];
  const overrides: Array<EcologyDebugOverride | null> = [];
  return {
    activeCalls,
    reducedCalls,
    states,
    overrides,
    lastInstanceCount: 72,
    lastCoalesced: true,
    lastActive: true,
    lastSkipReason: 'ok' as EcologySkipReason,
    setActive(active) {
      this.lastActive = active;
      activeCalls.push(active);
    },
    setReducedMotion(reduced) {
      reducedCalls.push(reduced);
    },
    setEcologyState(state) {
      states.push(state);
    },
    setDebugOverride(override) {
      overrides.push(override);
    },
  };
}

describe('packages/render/ecology/workbench', () => {
  it('exposes complete biome vitality, damage, pollen, alpine, and baseline presets', () => {
    const all = listEcologyWorkbenchPresets();
    expect(all).toBe(ECOLOGY_WORKBENCH_PRESETS);
    expect(all.map((p) => p.id)).toEqual([
      'lush-bloom',
      'pollen-surge',
      'twilight-spores',
      'blight-stress',
      'alpine-dormant',
      'live-baseline',
    ]);
    expect(ecologyWorkbenchPresetById('blight-stress').override?.stress).toBeGreaterThan(0.8);
    expect(ecologyWorkbenchPresetById('live-baseline').override).toBeNull();
  });

  it('drives EcologyPass across presets, telemetry sanitization, quality tiers, and reducedMotion', () => {
    const ring = ringSpecFromName('amber-hollow', presets.tuned).spec;
    const pass = makeMockEcologyPass();
    const seenSnaps: string[] = [];
    const ctrl = createEcologyWorkbenchController(pass, {
      ring,
      preset: 'lush-bloom',
      onChange: (snap) => seenSnaps.push(`${snap.preset}:${snap.quality}`),
    });

    const lush = ctrl.snapshot();
    expect(lush.blend.bloomGain).toBeGreaterThan(0.2);
    expect(lush.blend.pulseHz).toBeCloseTo(0.25, 6);
    expect(lush.instanceBudget).toBe(72);

    // Pollen surge & blight stress transition cleanly.
    const blight = ctrl.applyPreset('blight-stress');
    expect(blight.blend.stressMix).toBeCloseTo(0.92, 6);
    expect(blight.blend.bloomGain).toBeLessThan(lush.blend.bloomGain);

    // Twilight spores activates damp mist & nocturnal scatter.
    const twilight = ctrl.applyPreset('twilight-spores');
    expect(twilight.blend.mistGain).toBeGreaterThan(blight.blend.mistGain);

    // Alpine dormant (> 140 m) zeroes ecological particle gains.
    const alpine = ctrl.applyPreset('alpine-dormant');
    expect(alpine.blend.bloomGain).toBe(0);
    expect(alpine.blend.sporeGain).toBe(0);
    expect(alpine.blend.mistGain).toBe(0);

    // Live baseline clears debug override and field state back to null.
    const baseline = ctrl.applyPreset('live-baseline');
    expect(baseline.override).toBeNull();
    expect(baseline.fieldState).toBeNull();
    expect(pass.overrides.at(-1)).toBeNull();
    expect(pass.states.at(-1)).toBeNull();

    // Sanitizes NaN/out-of-range manual patches without breaking gains.
    ctrl.setOverride({ biomass: 2.5, stress: -1, bloom: Number.NaN, altitudeM: -50 });
    ctrl.setFieldState({ totalProducer: 0.7, wetnessScale: Number.POSITIVE_INFINITY });
    const tuned = ctrl.snapshot();
    expect(tuned.override?.biomass).toBe(1);
    expect(tuned.override?.stress).toBe(0);
    expect(tuned.override?.bloom).toBeUndefined();
    expect(tuned.override?.altitudeM).toBe(0);

    // Quality tier toggles budget 72 <-> 128; reducedMotion zeroes pulseHz & slows drift.
    expect(ctrl.setQuality('high').instanceBudget).toBe(128);
    const reduced = ctrl.setReducedMotion(true);
    expect(reduced.blend.pulseHz).toBe(0);
    expect(reduced.blend.driftScale).toBeCloseTo(0.15, 6);

    // setActive(false) mutes pass cleanly.
    expect(ctrl.setActive(false).active).toBe(false);
    expect(pass.lastActive).toBe(false);
    expect(seenSnaps.length).toBeGreaterThan(4);

    // Format stats & dispose cleanly.
    expect(ctrl.formatStats()).toContain('ecology · live-baseline · high');
    const spyDispose = vi.spyOn(pass, 'setDebugOverride');
    ctrl.dispose();
    expect(spyDispose).toHaveBeenCalledWith(null);
    expect(pass.activeCalls.at(-1)).toBe(false);
  });

  it('clamps camera orbit within LOOK_PITCH_LIMIT_RAD and steps ViewState monotonically', () => {
    const ring = ringSpecFromName('amber-hollow', presets.small).spec;
    const pass = makeMockEcologyPass();
    const ctrl = createEcologyWorkbenchController(pass, { ring });

    const orbited = ctrl.orbitCamera(-0.5, 10);
    expect(orbited.pitch).toBeCloseTo(LOOK_PITCH_LIMIT_RAD, 6);
    expect(orbited.yaw).toBeGreaterThanOrEqual(0);
    expect(orbited.yaw).toBeLessThan(Math.PI * 2);

    const viewOut = emptyViewState();
    ctrl.setCamera({ s: 100, u: -8, h: 16 });
    const v1 = ctrl.stepView(0.5, viewOut);
    const t1 = v1.timeS;
    const v2 = ctrl.stepView(1.0, viewOut);
    expect(v2.s).toBe(100);
    expect(v2.u).toBe(-8);
    expect(v2.h).toBe(16);
    expect(v2.timeS - t1).toBeCloseTo(1.0, 6);

    // NaN/negative dtS never goes backward.
    const v3 = ctrl.stepView(Number.NaN, viewOut);
    expect(v3.timeS).toBeCloseTo(t1 + 1.0, 6);
  });

  it('defaults mounted altitude overrides to meadow height (< ECOLOGY_ALTITUDE_FADE_END_M) while preserving alpine-dormant (#5104)', () => {
    for (const preset of ECOLOGY_WORKBENCH_PRESETS) {
      const alt = resolveMountedEcologyAltitudeM(preset);
      if (preset.id === 'alpine-dormant') {
        expect(alt).toBeGreaterThanOrEqual(ECOLOGY_ALTITUDE_FADE_END_M);
      } else {
        expect(alt).toBeGreaterThanOrEqual(0);
        expect(alt).toBeLessThan(ECOLOGY_ALTITUDE_FADE_END_M);
      }
    }
    expect(resolveMountedEcologyAltitudeM(ecologyWorkbenchPresetById('lush-bloom'), 55)).toBe(55);
    expect(resolveMountedEcologyAltitudeM(ecologyWorkbenchPresetById('lush-bloom'), -12)).toBe(0);
  });

  it('preloads synthetic terrain strictly after await renderer.start() in every mounted render workbench (#5104)', () => {
    const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
    const checked: string[] = [];
    for (const entry of readdirSync(srcRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const wbPath = join(srcRoot, entry.name, 'workbench.ts');
      let source: string;
      try {
        source = readFileSync(wbPath, 'utf8');
      } catch {
        continue;
      }
      const mountIdx = source.search(
        /export\s+async\s+function\s+mount[A-Za-z0-9_]*Workbench\s*\(/,
      );
      if (mountIdx < 0) continue;
      const mountBody = source.slice(mountIdx);
      const startIdx = mountBody.indexOf('await renderer.start()');
      if (startIdx < 0) continue;
      const hasPreload = /\b(?:terrainPass\.preloadTile|preloadSynthetic[A-Za-z0-9_]*)\s*\(/.test(
        mountBody,
      );
      if (!hasPreload) continue;
      checked.push(entry.name);
      const beforeStart = mountBody.slice(0, startIdx);
      const afterStart = mountBody.slice(startIdx);
      expect(
        /\b(?:terrainPass\.preloadTile|preloadSynthetic[A-Za-z0-9_]*|preloadVisibleTiles)\s*\(/.test(
          afterStart,
        ),
        `${entry.name}/workbench.ts must preload terrain after await renderer.start()`,
      ).toBe(true);
      expect(
        /\bpreloadSynthetic[A-Za-z0-9_]*\s*\(/.test(beforeStart),
        `${entry.name}/workbench.ts must not call preloadSynthetic* before await renderer.start()`,
      ).toBe(false);
    }
    expect(checked).toEqual(
      expect.arrayContaining([
        'ecology',
        'inscriptions',
        'survey-lens',
        'transit-ride',
        'underground-caves',
      ]),
    );
  });
});
