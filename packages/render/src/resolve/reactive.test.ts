import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildResolveComputeWgsl,
  buildResolveSeedWgsl,
  buildResolveWgsl,
  RESOLVE_COMPUTE_F16_WGSL,
  RESOLVE_COMPUTE_WGSL,
  RESOLVE_F16_WGSL,
  RESOLVE_SEED_WGSL,
  RESOLVE_WGSL,
} from './pass.ts';
import {
  computeReactiveBlend,
  createReactiveMaskTarget,
  DEFAULT_REACTIVE_ALPHA_BOOST,
  DEFAULT_REACTIVE_CLAMP_SHRINK,
} from './reactive.ts';
import {
  buildResolveComputeWgsl as buildResolveComputeWgslDirect,
  buildResolveSeedWgsl as buildResolveSeedWgslDirect,
  buildResolveWgsl as buildResolveWgslDirect,
} from './shaders.ts';

describe('TAAU reactive mask math & WGSL integration (#5376)', () => {
  it('leaves zero-reactivity blend parameters strictly unchanged and attenuates history when reactive > 0', () => {
    expect(DEFAULT_REACTIVE_ALPHA_BOOST).toBe(0.85);
    expect(DEFAULT_REACTIVE_CLAMP_SHRINK).toBe(0.65);

    const zero = computeReactiveBlend(0.05, 18, 1.5, 0);
    expect(zero).toEqual({ alpha: 0.05, weight: 18, boxWidth: 1.5 });

    const tiny = computeReactiveBlend(0.05, 18, 1.5, 0.0005);
    expect(tiny).toEqual({ alpha: 0.05, weight: 18, boxWidth: 1.5 });

    const mid = computeReactiveBlend(0.05, 20, 1.5, 0.5);
    expect(mid.alpha).toBeCloseTo(0.425, 6);
    expect(mid.weight).toBeCloseTo(20 * (1 - 0.325), 6);
    expect(mid.boxWidth).toBeCloseTo(1.5 * (1 - 0.325), 6);

    const full = computeReactiveBlend(0.05, 20, 1.5, 1.0);
    expect(full.alpha).toBeCloseTo(0.85, 6);
    expect(full.weight).toBeCloseTo(7.0, 6);
    expect(full.boxWidth).toBeCloseTo(0.525, 6);
  });

  it('wires binding(11) reactiveTex cleanly across render, compute, f16, and seed WGSL shaders', () => {
    for (const src of [
      RESOLVE_WGSL,
      RESOLVE_F16_WGSL,
      RESOLVE_COMPUTE_WGSL,
      RESOLVE_COMPUTE_F16_WGSL,
      RESOLVE_SEED_WGSL,
      buildResolveWgsl(false),
      buildResolveComputeWgsl(true),
      buildResolveSeedWgsl(true),
    ]) {
      expect(src).toContain('@group(0) @binding(11) var reactiveTex: texture_2d<f32>;');
      expect(src).toContain('reactive: f32');
    }
  });

  it('creates, resizes without thrash, and destroys r8unorm reactive mask targets', () => {
    let created = 0;
    let destroyed = 0;
    const mockDevice = {
      createTexture: (desc: GPUTextureDescriptor) => {
        created++;
        return {
          ...desc,
          createView: () => ({}) as GPUTextureView,
          destroy: () => {
            destroyed++;
          },
        } as unknown as GPUTexture;
      },
    } as unknown as GPUDevice;

    const target = createReactiveMaskTarget(mockDevice);
    expect(target.ensureSize(320, 180)).toBe(true);
    expect(target.ensureSize(320, 180)).toBe(false);
    expect(created).toBe(1);
    expect(target.width).toBe(320);
    expect(target.height).toBe(180);

    expect(target.ensureSize(640, 360)).toBe(true);
    expect(created).toBe(2);
    expect(destroyed).toBe(1);

    target.destroy();
    expect(destroyed).toBe(2);
    expect(() => target.ensureSize(10, 10)).toThrow();
  });

  it('keeps reactive.ts free of WGSL shader imports while pass.ts re-exports shaders.ts builders (#6633)', () => {
    const reactiveSource = readFileSync(resolve(import.meta.dirname, 'reactive.ts'), 'utf8');
    expect(reactiveSource).not.toMatch(/\b(?:from|import)\s+['"][^'"]+\.wgsl/);
    expect(buildResolveWgsl).toBe(buildResolveWgslDirect);
    expect(buildResolveComputeWgsl).toBe(buildResolveComputeWgslDirect);
    expect(buildResolveSeedWgsl).toBe(buildResolveSeedWgslDirect);
  });
});
