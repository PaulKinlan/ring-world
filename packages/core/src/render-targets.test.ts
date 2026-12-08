import { describe, expect, expectTypeOf, it } from 'vitest';
import { QUALITY_LEVELS, QUALITY_TIERS } from './quality.ts';
import { type FrameContext, PASS_ORDER, type PrepassKind, type RenderPass } from './render-pass.ts';
import {
  type FrameTargets,
  RENDER_TARGET_NAMES,
  RENDER_TARGETS,
  type RenderTargetName,
  renderTargetExtent,
} from './render-targets.ts';

describe('pass order', () => {
  it('gives every pass its own order', () => {
    const values = Object.values(PASS_ORDER);
    expect(new Set(values).size).toBe(values.length);
  });

  it('runs the frame in the order of design 34', () => {
    const frame = [
      'prepare',
      'shadows',
      'sky',
      'prepass',
      'ambient',
      'terrain',
      'trees',
      'groundcover',
      'sceneCopy',
      'reflections',
      'water',
      'atmosphere',
      'clouds',
      'resolve',
      'post',
      'debug',
    ] as const;
    // The list names every pass, and the object is written in running order too.
    expect([...frame].sort()).toEqual(Object.keys(PASS_ORDER).sort());
    expect(Object.keys(PASS_ORDER)).toEqual([...frame]);
    for (let i = 1; i < frame.length; i++) {
      const before = frame[i - 1] as (typeof frame)[number];
      const after = frame[i] as (typeof frame)[number];
      expect(PASS_ORDER[after], `${before} runs before ${after}`).toBeGreaterThan(
        PASS_ORDER[before],
      );
    }
  });

  it('leaves the orders that M1 and the plant passes already use unchanged', () => {
    expect(PASS_ORDER).toMatchObject({
      sky: 100,
      terrain: 200,
      trees: 220,
      groundcover: 240,
      atmosphere: 300,
      debug: 900,
    });
  });

  it('has the orders the task lists', () => {
    expect(PASS_ORDER).toMatchObject({
      prepare: 20,
      shadows: 50,
      prepass: 150,
      ambient: 160,
      sceneCopy: 270,
      reflections: 275,
      water: 280,
      clouds: 310,
      resolve: 800,
      post: 850,
    });
  });
});

describe('render targets', () => {
  it('names each target once, with one format', () => {
    expect(new Set(RENDER_TARGET_NAMES).size).toBe(RENDER_TARGET_NAMES.length);
    expect([...RENDER_TARGET_NAMES].sort()).toEqual(
      [
        'ambient',
        'history',
        'motion',
        'normalRoughness',
        'reflection',
        'sceneCopy',
        'waterDepth',
        'waterSurface',
      ].sort(),
    );
    expectTypeOf(RENDER_TARGETS).toEqualTypeOf<
      Readonly<Record<RenderTargetName, (typeof RENDER_TARGETS)[RenderTargetName]>>
    >();
    for (const name of RENDER_TARGET_NAMES) {
      expectTypeOf(RENDER_TARGETS[name].format).toEqualTypeOf<GPUTextureFormat>();
      expect(typeof RENDER_TARGETS[name].format, name).toBe('string');
    }
  });

  it('has the formats of design 34', () => {
    const formats = Object.fromEntries(
      RENDER_TARGET_NAMES.map((n) => [n, RENDER_TARGETS[n].format]),
    );
    expect(formats).toEqual({
      normalRoughness: 'rgba8unorm',
      motion: 'rg16float',
      ambient: 'r8unorm',
      waterDepth: 'r32float',
      waterSurface: 'rgba8unorm',
      sceneCopy: 'rgba16float',
      reflection: 'rgba16float',
      history: 'rgba16float',
    });
  });

  it('is written by a pass that exists, and only history outlives the frame', () => {
    const orders = new Set<number>(Object.values(PASS_ORDER));
    for (const name of RENDER_TARGET_NAMES) {
      const t = RENDER_TARGETS[name];
      expect(orders.has(t.writtenAt), name).toBe(true);
      expect(t.lifetime, name).toBe(name === 'history' ? 'history' : 'frame');
      expect(t.count, name).toBe(name === 'history' ? 2 : 1);
      expect(t.basis, name).toBe(name === 'history' ? 'output' : 'internal');
    }
    expect(RENDER_TARGETS.normalRoughness.writtenAt).toBe(PASS_ORDER.prepass);
    expect(RENDER_TARGETS.motion.writtenAt).toBe(PASS_ORDER.prepass);
    expect(RENDER_TARGETS.waterDepth.writtenAt).toBe(PASS_ORDER.prepass);
    expect(RENDER_TARGETS.waterSurface.writtenAt).toBe(PASS_ORDER.prepass);
    expect(RENDER_TARGETS.ambient.writtenAt).toBe(PASS_ORDER.ambient);
    expect(RENDER_TARGETS.sceneCopy.writtenAt).toBe(PASS_ORDER.sceneCopy);
    expect(RENDER_TARGETS.reflection.writtenAt).toBe(PASS_ORDER.reflections);
    expect(RENDER_TARGETS.history.writtenAt).toBe(PASS_ORDER.resolve);
  });

  it('is written before the passes that read it', () => {
    // Lit passes read ambient; water reads sceneCopy and reflection; reflections read sceneCopy.
    expect(RENDER_TARGETS.ambient.writtenAt).toBeLessThan(PASS_ORDER.terrain);
    expect(RENDER_TARGETS.normalRoughness.writtenAt).toBeLessThan(PASS_ORDER.ambient);
    expect(RENDER_TARGETS.sceneCopy.writtenAt).toBeLessThan(PASS_ORDER.reflections);
    expect(RENDER_TARGETS.reflection.writtenAt).toBeLessThan(PASS_ORDER.water);
    expect(RENDER_TARGETS.waterDepth.writtenAt).toBeLessThan(PASS_ORDER.reflections);
    expect(RENDER_TARGETS.waterSurface.writtenAt).toBeLessThan(PASS_ORDER.reflections);
    expect(RENDER_TARGETS.sceneCopy.writtenAt).toBeGreaterThan(PASS_ORDER.groundcover);
  });

  it('has a scale for every tier that agrees with the quality table', () => {
    for (const name of RENDER_TARGET_NAMES) {
      const scale = RENDER_TARGETS[name].scale;
      expect(Object.keys(scale).sort(), name).toEqual([...QUALITY_LEVELS].sort());
      for (const level of QUALITY_LEVELS) {
        expect(scale[level], `${name} ${level}`).toBeGreaterThanOrEqual(0);
        expect(scale[level], `${name} ${level}`).toBeLessThanOrEqual(1);
      }
    }
    for (const level of QUALITY_LEVELS) {
      // The ambient target exists exactly where GTAO runs; reflections trace at the tier's scale.
      expect(RENDER_TARGETS.ambient.scale[level] > 0, level).toBe(QUALITY_TIERS[level].gtao);
      expect(RENDER_TARGETS.reflection.scale[level], level).toBe(
        QUALITY_TIERS[level].reflectionScale,
      );
    }
    expect(RENDER_TARGETS.ambient.scale.hero).toBe(0.5);
    expect(RENDER_TARGETS.waterDepth.scale).toEqual({ laptop: 1, hero: 1 });
    expect(RENDER_TARGETS.waterSurface.scale).toEqual({ laptop: 1, hero: 1 });
  });

  it('rounds a scaled size up and never to zero', () => {
    expect(renderTargetExtent(1920, 1)).toBe(1920);
    expect(renderTargetExtent(1920, 0.5)).toBe(960);
    expect(renderTargetExtent(1081, 0.5)).toBe(541);
    expect(renderTargetExtent(1, 0.5)).toBe(1);
    expect(renderTargetExtent(0, 1)).toBe(1);
    expect(renderTargetExtent(Number.NaN, 1)).toBe(1);
    expect(renderTargetExtent(1920, Number.POSITIVE_INFINITY)).toBe(1);
    expect(renderTargetExtent(1e308, 10)).toBe(1);
  });
});

describe('additions to the pass interface', () => {
  it('are optional, so M1 passes and frame contexts still type-check', () => {
    // A pass exactly as M1 wrote them: no prepass, no prepassKind.
    const m1Pass = {
      name: 'm1',
      order: PASS_ORDER.terrain,
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      destroy: () => {},
    };
    expectTypeOf(m1Pass).toMatchTypeOf<RenderPass>();
    expectTypeOf<RenderPass['prepass']>().toEqualTypeOf<
      ((ctx: FrameContext, pass: GPURenderPassEncoder) => void) | undefined
    >();
    expectTypeOf<RenderPass['prepassKind']>().toEqualTypeOf<PrepassKind | undefined>();
    expectTypeOf<FrameContext['targets']>().toEqualTypeOf<FrameTargets | undefined>();
    expectTypeOf<FrameTargets['views']>().toEqualTypeOf<
      Partial<Record<RenderTargetName, GPUTextureView>>
    >();
    expect(m1Pass.order).toBe(200);
  });
});
