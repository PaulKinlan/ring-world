import { describe, expect, it, vi } from 'vitest';
import { WebGl2Budgets } from './contract-mirror.ts';
import { clampBackingResolution, classifyGlVendorGroup, classifyGlVendorString } from './limits.ts';
import { compileProgram } from './program.ts';

describe('clampBackingResolution', () => {
  it('enforces maxDpr <= 1.25 and maxPixels <= 518_400 while preserving aspect ratio', () => {
    const mobileHighDpr = clampBackingResolution(412, 915, 3.0);
    expect(mobileHighDpr.effectiveDpr).toBeLessThanOrEqual(WebGl2Budgets.maxDpr);
    expect(mobileHighDpr.pixels).toBeLessThanOrEqual(WebGl2Budgets.maxPixels);
    expect(mobileHighDpr.width).toBeGreaterThan(0);
    expect(mobileHighDpr.height).toBeGreaterThan(0);
    expect(Math.abs(mobileHighDpr.width / mobileHighDpr.height - 412 / 915)).toBeLessThan(0.02);

    const desktop4k = clampBackingResolution(2560, 1440, 2.0);
    expect(desktop4k.pixels).toBeLessThanOrEqual(WebGl2Budgets.maxPixels);
    expect(desktop4k.width).toBeLessThanOrEqual(960);
    expect(desktop4k.height).toBeLessThanOrEqual(540);
  });

  it('respects maxTextureSize and sanitizes invalid dimensions', () => {
    const tinyTex = clampBackingResolution(1000, 500, 1, 256);
    expect(tinyTex.width).toBeLessThanOrEqual(256);
    expect(tinyTex.height).toBeLessThanOrEqual(256);

    const invalid = clampBackingResolution(Number.NaN, -10, Number.POSITIVE_INFINITY);
    expect(invalid.width).toBe(1);
    expect(invalid.height).toBe(1);
    expect(invalid.pixels).toBe(1);
  });
});

describe('classifyGlVendorGroup privacy bucketing', () => {
  it('maps known vendor/renderer strings to the coarse allow-list', () => {
    expect(classifyGlVendorString('Samsung', 'ANGLE (Samsung Xclipse 940)')).toBe('samsung');
    expect(classifyGlVendorString('Qualcomm', 'Adreno (TM) 740')).toBe('qualcomm');
    expect(classifyGlVendorString('ARM', 'Mali-G715')).toBe('arm');
    expect(classifyGlVendorString('ARM', 'Immortalis-G720')).toBe('arm');
    expect(classifyGlVendorString('Apple Inc.', 'Apple GPU')).toBe('apple');
    expect(classifyGlVendorString('Google Inc.', 'ANGLE (Google, Vulkan 1.3 (SwiftShader))')).toBe(
      'software',
    );
    expect(classifyGlVendorString('Intel', 'Intel(R) Iris(R) Xe Graphics')).toBe('intel');
    expect(classifyGlVendorString('AMD', 'Radeon RX 7900')).toBe('amd');
    expect(classifyGlVendorString('NVIDIA', 'GeForce RTX 4070')).toBe('nvidia');
    expect(classifyGlVendorString('MysteryVendor', 'CustomChip 9000')).toBe('other');
  });

  it('reads WEBGL_debug_renderer_info only for bucketing and never exposes raw strings', () => {
    const sensitiveRenderer = 'ANGLE (Samsung, Xclipse 940 Driver 24.1.0-secret-serial-98765)';
    const gl = {
      VENDOR: 0x1f00,
      RENDERER: 0x1f01,
      getExtension: vi.fn(() => ({
        UNMASKED_VENDOR_WEBGL: 0x9245,
        UNMASKED_RENDERER_WEBGL: 0x9246,
      })),
      getParameter: vi.fn((param: number) => {
        if (param === 0x9245) return 'Samsung Electronics Co., Ltd.';
        if (param === 0x9246) return sensitiveRenderer;
        return 'WebKit';
      }),
    } as unknown as WebGL2RenderingContext;

    const group = classifyGlVendorGroup(gl);
    expect(group).toBe('samsung');
    expect(group).not.toContain('940');
    expect(group).not.toContain('secret-serial');
  });
});

describe('compileProgram error handling and cleanup', () => {
  it('deletes temporary shaders on both success and link failure', () => {
    const deletedShaders: unknown[] = [];
    const deletedPrograms: unknown[] = [];
    let shaderId = 1;
    const makeMockGl = (linkOk: boolean) =>
      ({
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        isContextLost: () => false,
        createShader: vi.fn(() => ({ id: shaderId++ })),
        shaderSource: vi.fn(),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        getShaderInfoLog: vi.fn(() => ''),
        createProgram: vi.fn(() => ({ id: 'prog' })),
        attachShader: vi.fn(),
        detachShader: vi.fn(),
        linkProgram: vi.fn(),
        getProgramParameter: vi.fn(() => linkOk),
        getProgramInfoLog: vi.fn(() => (linkOk ? '' : 'varying mismatch')),
        deleteShader: vi.fn((s: unknown) => deletedShaders.push(s)),
        deleteProgram: vi.fn((p: unknown) => deletedPrograms.push(p)),
      }) as unknown as WebGL2RenderingContext;

    const okGl = makeMockGl(true);
    const prog = compileProgram(okGl, 'vert', 'frag');
    expect(prog).toBeTruthy();
    expect(deletedShaders).toHaveLength(2);
    expect(deletedPrograms).toHaveLength(0);

    deletedShaders.length = 0;
    const failGl = makeMockGl(false);
    expect(() => compileProgram(failGl, 'vert', 'frag')).toThrow(/varying mismatch/);
    expect(deletedShaders).toHaveLength(2);
    expect(deletedPrograms).toHaveLength(1);
  });
});
