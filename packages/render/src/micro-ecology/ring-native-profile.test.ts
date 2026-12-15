// Unit tests for `deriveRingMicroEcologyProfile` and `applySerenityPassGate` (#5676, Design 72 §5.3).
import type { RenderPass, RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { CanyonSwiftsPass } from '../canyon-swifts/pass.ts';
import { debugRing } from '../debug/ring.ts';
import {
  MANAGED_MICRO_ECOLOGY_IDS,
  type MicroEcologyPassControl,
  VistaEcology,
} from '../frame/micro-ecology-director.ts';
import { KelpForestPass } from '../kelp-forest/pass.ts';
import { MeadowButterfliesPass } from '../meadow-butterflies/pass.ts';
import { MeadowFirefliesPass } from '../meadow-fireflies/pass.ts';
import { MicroLifePass } from '../micro-life/pass.ts';
import { ReefShoalsPass } from '../reef-shoals/pass.ts';
import { RiverDragonfliesPass } from '../river-dragonflies/pass.ts';
import { SkyFlocksPass } from '../sky-flocks/pass.ts';
import { ThermalEaglesPass } from '../thermal-eagles/pass.ts';
import {
  applySerenityPassGate,
  type BiosphereHint,
  clearRingMicroEcologyProfileCache,
  createSerenityPassState,
  type DeriveMicroEcologyOptions,
  deriveRingMicroEcologyProfile,
  MICRO_ECOLOGY_NICHE_IDS,
  type MicroEcologyNicheId,
  SERENITY_SKIP_GAIN,
  type SerenityPassGate,
  updateSerenityPassState,
} from './ring-native-profile.ts';

function makeRing(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...debugRing(),
    ...overrides,
  };
}

function rgbDist(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

describe('deriveRingMicroEcologyProfile (#5676)', () => {
  it('is deterministic per RingSpec and caches by ringKey', () => {
    clearRingMicroEcologyProfileCache();
    const ring = makeRing({ seed: 0x1a2b3c4d5e6fn });
    const a = deriveRingMicroEcologyProfile(ring);
    const b = deriveRingMicroEcologyProfile(ring);
    expect(b).toBe(a); // exact cached reference (0 extra allocations)

    clearRingMicroEcologyProfileCache();
    const c = deriveRingMicroEcologyProfile(ring);
    expect(c).toEqual(a);
  });

  it('bounds all 8 niche palettes within [0.02, 0.72] and produces distinct palettes across ring seeds', () => {
    const ringA = makeRing({
      seed: 0x111122223333n,
      star: {
        ...debugRing().star,
        colorRGB: [1.0, 0.92, 0.84],
        luminositySun: 1.0,
      },
    });
    const ringB = makeRing({
      seed: 0x999988887777n,
      star: {
        ...debugRing().star,
        colorRGB: [1.0, 0.42, 0.22],
        luminositySun: 0.25,
      },
    });

    const profA = deriveRingMicroEcologyProfile(ringA);
    const profB = deriveRingMicroEcologyProfile(ringB);

    let totalDiff = 0;
    for (const niche of MICRO_ECOLOGY_NICHE_IDS as readonly MicroEcologyNicheId[]) {
      for (const prof of [profA, profB]) {
        const pal = prof.palettes[niche];
        for (const rgb of [pal.primaryRgb, pal.secondaryRgb, pal.accentRgb]) {
          for (const ch of rgb) {
            expect(Number.isFinite(ch)).toBe(true);
            expect(ch).toBeGreaterThanOrEqual(0.02);
            expect(ch).toBeLessThanOrEqual(0.72);
          }
        }
      }
      totalDiff += rgbDist(profA.palettes[niche].primaryRgb, profB.palettes[niche].primaryRgb);
    }
    expect(totalDiff).toBeGreaterThan(0.5);
  });

  it('scales silhouette morph factors smoothly across strangeness 0.1 vs 0.9', () => {
    const ring = makeRing({ seed: 0x42424242n });
    const familiar = deriveRingMicroEcologyProfile(ring, { strangenessOverride: 0.1 });
    const bioHint: BiosphereHint = {
      strangeness: 0.9,
      duskResponse: 'sharp',
      primaryLeafRgb: [0.12, 0.45, 0.28],
    };
    const alienOpts: DeriveMicroEcologyOptions = { biosphere: bioHint, strangenessOverride: 0.9 };
    const alien = deriveRingMicroEcologyProfile(ring, alienOpts);

    expect(familiar.strangeness).toBeCloseTo(0.1, 6);
    expect(alien.strangeness).toBeCloseTo(0.9, 6);
    expect(alien.splitWingFactor).toBeGreaterThan(familiar.splitWingFactor + 0.35);
    expect(alien.tailForkFactor).toBeGreaterThan(familiar.tailForkFactor + 0.35);
    expect(alien.wingAspectMul).toBeGreaterThan(familiar.wingAspectMul);
    expect(alien.frondWidthMul).toBeGreaterThan(familiar.frondWidthMul);
    expect(alien.biolumGain).toBeGreaterThan(familiar.biolumGain);
  });

  it('enforces physical monotonicity for flapRateMul, soarSpanMul, and kelpSwayStiffness across gravity & air density', () => {
    const base = debugRing();
    const lowG = deriveRingMicroEcologyProfile(
      makeRing({ gravityG: 0.3, atmosphere: { ...base.atmosphere, density: 1.0 } }),
      { strangenessOverride: 0.5 },
    );
    const highG = deriveRingMicroEcologyProfile(
      makeRing({ gravityG: 1.6, atmosphere: { ...base.atmosphere, density: 1.0 } }),
      { strangenessOverride: 0.5 },
    );
    expect(highG.flapRateMul).toBeGreaterThan(lowG.flapRateMul);
    expect(highG.soarSpanMul).toBeGreaterThan(lowG.soarSpanMul);
    expect(lowG.soarSpanMul).toBeGreaterThanOrEqual(0.7);
    expect(highG.soarSpanMul).toBeLessThanOrEqual(1.8);
    expect(lowG.kelpSwayStiffness).toBeGreaterThan(highG.kelpSwayStiffness);

    const thinAir = deriveRingMicroEcologyProfile(
      makeRing({ gravityG: 1.0, atmosphere: { ...base.atmosphere, density: 0.4 } }),
      { strangenessOverride: 0.5 },
    );
    const denseAir = deriveRingMicroEcologyProfile(
      makeRing({ gravityG: 1.0, atmosphere: { ...base.atmosphere, density: 2.0 } }),
      { strangenessOverride: 0.5 },
    );
    expect(thinAir.flapRateMul).toBeGreaterThan(denseAir.flapRateMul);
    expect(thinAir.soarSpanMul).toBeGreaterThan(denseAir.soarSpanMul);
    expect(thinAir.soarRadiusMul).toBeGreaterThan(denseAir.soarRadiusMul);
  });

  it('boosts dusk bioluminescence when duskResponse is sharp (shadow-plate squares light)', () => {
    const base = debugRing();
    const sharpRing = makeRing({
      seed: 0x7777n,
      light: {
        kind: 'squares',
        plates: { count: 20, plateRadiusM: 5e10, angularLength: 0.15, periodS: 86_400, phase: 0 },
      },
    });
    const gradualRing = makeRing({
      seed: 0x7777n,
      light: { kind: 'orbital', orbit: { tiltRad: 0.1, dayLengthS: 86_400, phase: 0 } },
    });
    const sharp = deriveRingMicroEcologyProfile(sharpRing, { strangenessOverride: 0.5 });
    const gradual = deriveRingMicroEcologyProfile(gradualRing, { strangenessOverride: 0.5 });

    expect(sharp.duskResponse).toBe('sharp');
    expect(gradual.duskResponse).toBe('gradual');
    expect(sharp.biolumGain).toBeGreaterThan(gradual.biolumGain);
    expect(sharp.biolumPulseHz).toBeGreaterThan(gradual.biolumPulseHz);
    expect(base).toBeDefined();
  });

  it('applySerenityPassGate returns 0 draws at gain <= 0.005 and scales cleanly across minimal/serene/rich', () => {
    expect(applySerenityPassGate(0, 0, 144)).toEqual({
      active: false,
      maxInstances: 0,
      alpha: 0,
    });
    expect(applySerenityPassGate(SERENITY_SKIP_GAIN, 1.0, 144)).toEqual({
      active: false,
      maxInstances: 0,
      alpha: 0,
    });
    expect(applySerenityPassGate(Number.NaN, 1.0, 144)).toEqual({
      active: false,
      maxInstances: 0,
      alpha: 0,
    });

    const serene: SerenityPassGate = applySerenityPassGate(1.0, 0.75, 144);
    expect(serene).toEqual({ active: true, maxInstances: 108, alpha: 1.0 });

    const rich = applySerenityPassGate(0.6, 1.0, 144);
    expect(rich.active).toBe(true);
    expect(rich.maxInstances).toBe(144);
    expect(rich.alpha).toBeCloseTo(0.6, 6);

    const state = createSerenityPassState(128);
    expect(state.active).toBe(true);
    expect(state.effectiveMax).toBe(128);
    updateSerenityPassState(state, 0, 0, 128);
    expect(state.active).toBe(false);
    expect(state.effectiveMax).toBe(0);
    expect(state.alpha).toBe(0);
    updateSerenityPassState(state, 0.8, 0.75, 128);
    expect(state.active).toBe(true);
    expect(state.effectiveMax).toBe(96);
    expect(state.alpha).toBeCloseTo(0.8, 6);
  });

  it('wires all 9 managed micro-ecology passes cleanly to MicroEcologySerenityDirector (#5672 + #5676 + #6553)', () => {
    const passes: Array<RenderPass & MicroEcologyPassControl> = [
      new KelpForestPass(),
      new ReefShoalsPass(),
      new MeadowFirefliesPass(),
      new MeadowButterfliesPass(),
      new RiverDragonfliesPass(),
      new CanyonSwiftsPass(),
      new SkyFlocksPass(),
      new ThermalEaglesPass(),
      new MicroLifePass(),
    ];
    expect(passes.map((p) => p.name)).toEqual([...MANAGED_MICRO_ECOLOGY_IDS]);
    for (const p of passes) {
      expect(typeof p.setSerenityGain).toBe('function');
    }

    const minimal = new VistaEcology('minimal', new Set());
    minimal.evaluate(
      {
        agl: 20,
        ground: 0,
        relief: 0.1,
        cover: 0.9,
        sunDirZ: 0.5,
        duskResponse: 'gradual',
        window: false,
        airless: false,
        wrecked: false,
      },
      0.5,
    );
    expect(passes.filter((p) => minimal.allow(p))).toHaveLength(0);

    const serene = new VistaEcology('serene', new Set());
    serene.evaluate(
      {
        agl: 24,
        ground: 0,
        relief: 0.05,
        cover: 0.95,
        sunDirZ: 0.6,
        duskResponse: 'gradual',
        window: false,
        airless: false,
        wrecked: false,
      },
      1.0,
    );
    const activeSerene = passes.filter((p) => serene.allow(p));
    expect(activeSerene.length).toBeGreaterThanOrEqual(1);
    expect(activeSerene.length).toBeLessThanOrEqual(2);
  });
});
