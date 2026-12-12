// Unit tests for Low-quality scenery pass gating at boot (`?q=low` / `?quality=low` /
// `opts.quality === 'low'`) and at runtime (`app.setQuality('low')` -> Render Worker) (#5008).
import {
  type FrameContext,
  parseFlags,
  type RenderInit,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { linkWorldgen } from '../integration/worldgen-link.ts';
import {
  createLowQualitySceneryGate,
  isLowQualitySceneryFrame,
  resolveSceneryLowQualityGateFlags,
  SCENERY_DEFAULT_FLAGS,
  SCENERY_EXPLICIT_FLAG_PREFIX,
  SCENERY_HIGH_ONLY_FLAG,
} from './scenery-defaults.ts';
import { resolveBrowserDefaultFlags, resolveSkeletonDefaultFlags } from './wire.ts';

function makePass(name: string): { pass: RenderPass; encodeSpy: ReturnType<typeof vi.fn> } {
  const encodeSpy = vi.fn();
  const pass: RenderPass = {
    name,
    order: 302,
    async init() {},
    setRing() {},
    encode(ctx: FrameContext) {
      encodeSpy(ctx);
    },
    destroy() {},
  };
  return { pass, encodeSpy };
}

function makeCtx(
  quality: 'low' | 'high',
  preset?: 'low' | 'medium' | 'high' | 'ultra',
): FrameContext {
  return {
    quality,
    ...(preset !== undefined ? { preset } : {}),
  } as unknown as FrameContext;
}

describe('Low-quality scenery pass gating (#5008)', () => {
  it('omits all SCENERY_DEFAULT_FLAGS at boot for ?q=low, ?quality=low, and programmatic low overrides', () => {
    for (const [search, opts] of [
      ['?q=low', undefined],
      ['?quality=low', undefined],
      ['', { quality: 'low' as const }],
      ['', { preset: 'low' as const }],
    ] as const) {
      const defaults = resolveBrowserDefaultFlags(parseFlags(search), search, opts);
      for (const flag of SCENERY_DEFAULT_FLAGS) {
        expect(defaults, `${search} ${JSON.stringify(opts)} must omit ${flag}`).not.toContain(flag);
      }
      expect(defaults).toContain('render-terrain');
      expect(defaults).toContain('render-hifi');
      expect(resolveSceneryLowQualityGateFlags(parseFlags(search), defaults)).toEqual([]);
    }
  });

  it('emits scenery-high-only and preserves explicit ?flags=<scenery> markers when default scenery is mounted', () => {
    const bareReq = parseFlags('');
    const bareDefaults = resolveSkeletonDefaultFlags(bareReq);
    expect(resolveSceneryLowQualityGateFlags(bareReq, bareDefaults)).toEqual([
      SCENERY_HIGH_ONLY_FLAG,
    ]);

    const explicitReq = parseFlags('?flags=arch-optics');
    const explicitDefaults = resolveSkeletonDefaultFlags(explicitReq);
    expect(resolveSceneryLowQualityGateFlags(explicitReq, explicitDefaults)).toEqual([
      SCENERY_HIGH_ONLY_FLAG,
      `${SCENERY_EXPLICIT_FLAG_PREFIX}arch-optics`,
    ]);

    const optInReq = parseFlags('?flags=valley-mist,lenticular-caps');
    const optInDefaults = resolveSkeletonDefaultFlags(optInReq);
    expect(resolveSceneryLowQualityGateFlags(optInReq, optInDefaults)).toEqual([
      SCENERY_HIGH_ONLY_FLAG,
    ]);

    const noSceneryReq = parseFlags('?flags=no-scenery');
    const noSceneryDefaults = resolveSkeletonDefaultFlags(noSceneryReq);
    expect(resolveSceneryLowQualityGateFlags(noSceneryReq, noSceneryDefaults)).toEqual([]);
  });

  it('skips all default scenery passes when quality switches to low at runtime, keeps explicit overrides and core passes, and resumes on high', () => {
    const gate = createLowQualitySceneryGate();
    gate.onInit({
      flags: [SCENERY_HIGH_ONLY_FLAG, `${SCENERY_EXPLICIT_FLAG_PREFIX}valley-mist`],
    });

    const sceneryPasses = SCENERY_DEFAULT_FLAGS.map((name) => makePass(name));
    const terrain = makePass('terrain');
    const water = makePass('water');
    const atmoApply = makePass('atmo-hifi-apply');
    const all = [...sceneryPasses.map((s) => s.pass), terrain.pass, water.pass, atmoApply.pass];

    // Calling onPasses multiple times (e.g. ring swap / device recovery) must be idempotent.
    gate.onPasses(all);
    gate.onPasses(all);

    // 1. High frame: all default scenery passes + core passes execute.
    const highCtx = makeCtx('high', 'high');
    for (const p of all) p.encode(highCtx);
    for (const s of sceneryPasses) expect(s.encodeSpy).toHaveBeenCalledTimes(1);
    expect(terrain.encodeSpy).toHaveBeenCalledTimes(1);
    expect(water.encodeSpy).toHaveBeenCalledTimes(1);
    expect(atmoApply.encodeSpy).toHaveBeenCalledTimes(1);

    // 2. Runtime app.setQuality('low') (`quality: 'low', preset: 'low'`):
    //    51 default scenery passes skip cleanly; explicit `valley-mist` and core passes still run.
    const lowCtx = makeCtx('low', 'low');
    for (const p of all) p.encode(lowCtx);
    for (const s of sceneryPasses) {
      if (s.pass.name === 'valley-mist') {
        expect(s.encodeSpy).toHaveBeenCalledTimes(2);
      } else {
        expect(s.encodeSpy, `${s.pass.name} must skip on low`).toHaveBeenCalledTimes(1);
      }
    }
    expect(terrain.encodeSpy).toHaveBeenCalledTimes(2);
    expect(water.encodeSpy).toHaveBeenCalledTimes(2);
    expect(atmoApply.encodeSpy).toHaveBeenCalledTimes(2);

    // 3. Legacy FrameContext without preset (`quality: 'low'`): also skips default scenery.
    const legacyLowCtx = makeCtx('low');
    for (const p of all) p.encode(legacyLowCtx);
    for (const s of sceneryPasses) {
      if (s.pass.name === 'valley-mist') {
        expect(s.encodeSpy).toHaveBeenCalledTimes(3);
      } else {
        expect(s.encodeSpy).toHaveBeenCalledTimes(1);
      }
    }

    // 4. Medium preset (`quality: 'low', preset: 'medium'`) and High/Ultra resume scenery passes.
    expect(isLowQualitySceneryFrame(makeCtx('low', 'low'))).toBe(true);
    expect(isLowQualitySceneryFrame(makeCtx('low'))).toBe(true);
    expect(isLowQualitySceneryFrame(makeCtx('low', 'medium'))).toBe(false);
    expect(isLowQualitySceneryFrame(makeCtx('high', 'high'))).toBe(false);
    expect(isLowQualitySceneryFrame(makeCtx('high', 'ultra'))).toBe(false);

    for (const p of all) p.encode(highCtx);
    for (const s of sceneryPasses) {
      if (s.pass.name === 'valley-mist') {
        expect(s.encodeSpy).toHaveBeenCalledTimes(4);
      } else {
        expect(s.encodeSpy, `${s.pass.name} must resume on high`).toHaveBeenCalledTimes(2);
      }
    }
  });

  it('wires runtime Low-quality scenery gating through linkWorldgen() for both production and bench render workers', () => {
    const link = linkWorldgen({ opfsCache: null });
    link.onInit?.({
      v: 1,
      type: 'init',
      flags: ['render-hifi', 'arch-optics', 'valley-mist', SCENERY_HIGH_ONLY_FLAG],
      quality: 'high',
      worldgen: [],
    } as unknown as RenderInit);

    const archOptics = makePass('arch-optics');
    const valleyMist = makePass('valley-mist');
    const terrain = makePass('terrain');
    link.onPasses?.([archOptics.pass, valleyMist.pass, terrain.pass], {} as RingSpec);

    archOptics.pass.encode(makeCtx('low', 'low'));
    valleyMist.pass.encode(makeCtx('low', 'low'));
    terrain.pass.encode(makeCtx('low', 'low'));
    expect(archOptics.encodeSpy).not.toHaveBeenCalled();
    expect(valleyMist.encodeSpy).toHaveBeenCalledTimes(1);
    expect(terrain.encodeSpy).toHaveBeenCalledTimes(1);

    archOptics.pass.encode(makeCtx('high', 'high'));
    valleyMist.pass.encode(makeCtx('high', 'high'));
    expect(archOptics.encodeSpy).toHaveBeenCalledTimes(1);
    expect(valleyMist.encodeSpy).toHaveBeenCalledTimes(2);
  });

  it('leaves standalone scenery passes untouched when scenery-high-only sentinel is absent', () => {
    const gate = createLowQualitySceneryGate();
    gate.onInit({ flags: ['valley-mist'] });
    const valleyMist = makePass('valley-mist');
    gate.onPasses([valleyMist.pass]);
    valleyMist.pass.encode(makeCtx('low', 'low'));
    expect(valleyMist.encodeSpy).toHaveBeenCalledTimes(1);
  });
});
