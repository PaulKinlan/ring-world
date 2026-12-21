import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type ActiveRenderBackend,
  isActiveRenderBackend,
  isRenderBackendPreference,
  isRenderFallbackReason,
  parseRendererOverride,
  type RenderBackendPreference,
  type RenderFallbackReason,
  WebGl2Budgets,
} from './index.ts';

describe('render-backend contracts', () => {
  it('exposes the WebGL2 mobile-tier budget constants from design 78 §3.7', () => {
    expect(WebGl2Budgets).toEqual({
      targetFps: 30,
      maxDpr: 1.25,
      maxPixels: 518_400,
      maxDrawCalls: 80,
      maxVramMb: 32,
      maxTileSlots: 64,
      maxPropInstances: 1024,
      nearM: 0.25,
      farM: 65_536,
    });
  });

  it('validates RenderBackendPreference values and rejects invalid inputs', () => {
    const valid = ['auto', 'webgpu', 'webgl2'] as const;
    expectTypeOf<(typeof valid)[number]>().toEqualTypeOf<RenderBackendPreference>();
    for (const v of valid) {
      expect(isRenderBackendPreference(v)).toBe(true);
    }
    for (const invalid of [
      '',
      'none',
      'webgl',
      'WebGPU',
      'canvas2d',
      'toString',
      '__proto__',
      null,
      undefined,
      0,
      {},
      [],
    ]) {
      expect(isRenderBackendPreference(invalid)).toBe(false);
    }
  });

  it('validates ActiveRenderBackend values and rejects invalid inputs', () => {
    const valid = ['webgpu', 'webgl2', 'none'] as const;
    expectTypeOf<(typeof valid)[number]>().toEqualTypeOf<ActiveRenderBackend>();
    for (const v of valid) {
      expect(isActiveRenderBackend(v)).toBe(true);
    }
    for (const invalid of [
      '',
      'auto',
      'webgl',
      'WebGL2',
      'constructor',
      null,
      undefined,
      1,
      false,
    ]) {
      expect(isActiveRenderBackend(invalid)).toBe(false);
    }
  });

  it('validates every RenderFallbackReason and rejects unknown strings', () => {
    const valid = [
      'forced',
      'no-webgpu',
      'worker-unavailable',
      'no-adapter',
      'adapter-request',
      'device-create',
      'canvas-context',
      'device-lost',
      'webgl2-unavailable',
    ] as const;
    expectTypeOf<(typeof valid)[number]>().toEqualTypeOf<RenderFallbackReason>();
    for (const reason of valid) {
      expect(isRenderFallbackReason(reason)).toBe(true);
    }
    for (const invalid of [
      '',
      'unknown',
      'no_adapter',
      'FORCED',
      'webgl-unavailable',
      'valueOf',
      null,
      undefined,
      42,
      {},
    ]) {
      expect(isRenderFallbackReason(invalid)).toBe(false);
    }
  });

  it('parses ?renderer=webgl2|webgpu overrides and rejects invalid or absent values', () => {
    expect(parseRendererOverride('?renderer=webgl2')).toBe('webgl2');
    expect(parseRendererOverride('?renderer=webgpu')).toBe('webgpu');
    expect(parseRendererOverride('renderer=webgl2')).toBe('webgl2');
    expect(parseRendererOverride('?flags=webgl2-fallback&renderer=WebGL2')).toBe('webgl2');
    expect(parseRendererOverride('?renderer=%20WebGPU%20&other=1')).toBe('webgpu');
    expect(parseRendererOverride('?renderer=webgpu&renderer=webgl2')).toBe('webgl2');

    for (const search of [
      '',
      '?',
      '?flags=webgl2-fallback',
      '?renderer=',
      '?renderer=auto',
      '?renderer=none',
      '?renderer=webgl',
      '?renderer=canvas2d',
      '?renderer=webgl2,webgpu',
      '?renderer=webgl2&renderer=invalid',
      '?renderer=__proto__',
    ]) {
      expect(parseRendererOverride(search), `search: ${search}`).toBeNull();
    }
  });
});
