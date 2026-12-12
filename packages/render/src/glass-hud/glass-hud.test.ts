import { FRAME_UNIFORM_FLOATS } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  computeAdaptiveScrimAlpha,
  GLASS_HUD_PASS_ORDER,
  GLASS_HUD_UNIFORM_BYTES,
  GLASS_HUD_UNIFORM_FLOATS,
  type GlassHudPanelInput,
  linearToSrgbChannel,
  MAX_GLASS_HUD_PANELS,
  packGlassHudPanelsInto,
  relativeLuminance,
  srgbToLinearChannel,
  wcagContrastRatio,
} from './glass-hud.ts';
import {
  createGlassHudPass,
  GLASS_HUD_SHADER_WGSL,
  type StandaloneGlassHudOptions,
} from './glass-hud-pass.ts';
import { parseGlassHudWorkbenchQuery, workbenchBackdropColor } from './workbench.ts';

function fakeTexture(
  width = 256,
  height = 96,
  format: GPUTextureFormat = 'rgba8unorm',
): GPUTexture {
  return {
    width,
    height,
    depthOrArrayLayers: 1,
    mipLevelCount: 1,
    sampleCount: 1,
    dimension: '2d',
    format,
    usage: 0x04,
    label: 'fake-html-tex',
    createView: vi.fn(() => ({ label: 'fake-view' }) as unknown as GPUTextureView),
    destroy: vi.fn(),
  } as unknown as GPUTexture;
}

describe('GlassHud pure WCAG AA & packing helpers (#5378)', () => {
  it('enforces >= 4.5:1 WCAG AA foreground contrast across the entire [0, 1] backdrop luminance range', () => {
    const backdrops = [0.0, 0.01, 0.08, 0.25, 0.5, 0.78, 0.92, 1.0];
    for (const bgLum of backdrops) {
      const normal = computeAdaptiveScrimAlpha(bgLum);
      expect(normal.contrastRatio).toBeGreaterThanOrEqual(4.5);
      expect(normal.scrimAlpha).toBeGreaterThanOrEqual(0.58);
      expect(normal.scrimAlpha).toBeLessThanOrEqual(0.95);

      const highContrast = computeAdaptiveScrimAlpha(bgLum, { highContrast: true });
      expect(highContrast.contrastRatio).toBeGreaterThanOrEqual(4.5);
      expect(highContrast.scrimAlpha).toBeGreaterThanOrEqual(0.9);
      expect(highContrast.scrimAlpha).toBeLessThanOrEqual(0.97);
    }

    // Snow/glare requires stronger dark scrim than night sky.
    const night = computeAdaptiveScrimAlpha(0.01);
    const snow = computeAdaptiveScrimAlpha(0.95);
    expect(snow.scrimAlpha).toBeGreaterThan(night.scrimAlpha);

    // Secondary muted HUD copy (0.85 sRGB) still clears 4.5:1 over peak white snow.
    const mutedSnow = computeAdaptiveScrimAlpha(1.0, { textSrgb: 0.85 });
    expect(mutedSnow.contrastRatio).toBeGreaterThanOrEqual(4.5);
  });

  it('round-trips sRGB/linear helpers and computes monotonic WCAG relative luminance', () => {
    for (const c of [0, 0.02, 0.1, 0.5, 0.85, 1]) {
      expect(linearToSrgbChannel(srgbToLinearChannel(c))).toBeCloseTo(c, 5);
    }
    expect(relativeLuminance([0, 0, 0])).toBe(0);
    expect(relativeLuminance([1, 1, 1])).toBeCloseTo(1, 5);
    expect(wcagContrastRatio(1, 0)).toBeCloseTo(21, 4);
  });

  it('packs up to 8 panels deterministically, culls invalid/offscreen/hidden slots, and zeroes motion when reducedMotion=true', () => {
    const out = new Float32Array(GLASS_HUD_UNIFORM_FLOATS);
    const indices = new Int32Array(MAX_GLASS_HUD_PANELS);
    const tex = fakeTexture(320, 96, 'bgra8unorm');
    const srgbTex = fakeTexture(320, 96, 'rgba8unorm-srgb');

    const panels: GlassHudPanelInput[] = [
      {
        id: 'hidden',
        rectPx: { x: 10, y: 10, width: 200, height: 80 },
        texture: tex,
        opacity: 0,
      },
      {
        id: 'offscreen',
        rectPx: { x: -400, y: 20, width: 200, height: 80 },
        texture: tex,
      },
      {
        id: 'nan-dims',
        rectPx: { x: 20, y: 20, width: Number.NaN, height: 80 },
        texture: tex,
      },
      {
        id: 'valid-linear',
        rectPx: { x: 24, y: 24, width: 300, height: 88 },
        texture: tex,
        visorCurvature: 0.2,
        refractionPx: 6,
      },
      {
        id: 'valid-srgb',
        rectPx: { x: 24, y: 140, width: 300, height: 88 },
        texture: srgbTex,
      },
    ];
    for (let i = 0; i < 8; i++) {
      panels.push({
        id: `extra-${i}`,
        rectPx: { x: 400, y: 20 + i * 20, width: 120, height: 40 },
        texture: tex,
      });
    }

    const count = packGlassHudPanelsInto(out, indices, panels, {
      targetWidth: 1920,
      targetHeight: 1080,
      isHdrBackdrop: true,
      reducedMotion: true,
      highContrast: false,
      sunSheenScale: 0.8,
    });

    expect(count).toBe(MAX_GLASS_HUD_PANELS);
    expect(out[0]).toBe(MAX_GLASS_HUD_PANELS);
    expect(out[1]).toBe(1920);
    expect(out[2]).toBe(1080);
    expect(out[3]).toBe(1);
    expect(out[4]).toBe(1); // reducedMotion
    expect(indices[0]).toBe(3);
    expect(indices[1]).toBe(4);

    // Slot 0 (index 3): reducedMotion zeroes refractionPx (base+6) & visorCurvature (base+11), bgra8unorm -> needsDecode=1.
    const slot0 = 8;
    expect(out[slot0]).toBe(24);
    expect(out[slot0 + 6]).toBe(0);
    expect(out[slot0 + 11]).toBe(0);
    expect(out[slot0 + 13]).toBe(1);

    // Slot 1 (index 4): rgba8unorm-srgb -> needsDecode=0.
    const slot1 = 8 + 16;
    expect(out[slot1 + 13]).toBe(0);

    expect(GLASS_HUD_PASS_ORDER).toBe(870);
    expect(GLASS_HUD_UNIFORM_BYTES).toBe(544);
    expect(FRAME_UNIFORM_FLOATS).toBeGreaterThan(0);
  });

  it('parses workbench query parameters and backdrop presets safely', () => {
    const q = parseGlassHudWorkbenchQuery(
      '?panels=12&mode=snow&reducedMotion=1&highContrast=1&visor=0.9',
    );
    expect(q.panels).toBe(8);
    expect(q.mode).toBe('snow');
    expect(q.reducedMotion).toBe(true);
    expect(q.highContrast).toBe(true);
    expect(q.visorCurvature).toBe(0.35);
    expect(workbenchBackdropColor('snow')[0]).toBeGreaterThan(4);
    expect(workbenchBackdropColor('night')[0]).toBeLessThan(0.01);
  });
});

describe('GlassHudPass WGSL & lifecycle safety (#5378)', () => {
  it('keeps SDF, corner radius, and screen UV strictly in f32 with zero pipeline constants', () => {
    expect(GLASS_HUD_SHADER_WGSL).toContain('struct FrameUniforms');
    expect(GLASS_HUD_SHADER_WGSL).not.toMatch(/^\s*override\s+/m);
    expect(GLASS_HUD_SHADER_WGSL).toContain('fn ghSdRoundedBox(p: vec2<f32>');
    expect(GLASS_HUD_SHADER_WGSL).toContain('textureSampleLevel(');
    expect(GLASS_HUD_SHADER_WGSL).toContain('fn fsLinearTarget(');
    expect(GLASS_HUD_SHADER_WGSL).toContain('fn fsSrgbEncode(');
  });

  it('short-circuits with 0 GPU draws when empty or inactive and clears transient attachment view on throw', async () => {
    const writeBuffer = vi.fn();
    const beginRenderPass = vi.fn();
    const mockDevice = {
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createShaderModule: vi.fn(() => ({})),
      createSampler: vi.fn(() => ({})),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createTexture: vi.fn(() => ({
        createView: vi.fn(() => ({})),
        destroy: vi.fn(),
      })),
      createRenderPipelineAsync: vi.fn(async () => ({})),
      createRenderPipeline: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      queue: { writeBuffer, writeTexture: vi.fn() },
    } as unknown as GPUDevice;

    const pass = createGlassHudPass();
    await pass.init(mockDevice, debugRing());

    const mockEncoder = { beginRenderPass } as unknown as GPUCommandEncoder;
    const baseOpts: StandaloneGlassHudOptions = {
      encoder: mockEncoder,
      frameUniforms: {} as GPUBuffer,
      outputView: {} as GPUTextureView,
      outputFormat: 'bgra8unorm',
      width: 1280,
      height: 720,
    };

    // Idle (0 panels): 0 GPU draws, 0 uniform buffer writes.
    expect(pass.encodeInto(baseOpts)).toBe(false);
    expect(pass.stats.skipReason).toBe('empty');
    expect(pass.stats.drawCalls).toBe(0);
    expect(beginRenderPass).not.toHaveBeenCalled();
    expect(writeBuffer).not.toHaveBeenCalled();

    // Inactive: 0 GPU draws even with valid panels.
    const tex = fakeTexture(240, 80);
    pass.setPanels([{ id: 'p1', rectPx: { x: 12, y: 12, width: 240, height: 80 }, texture: tex }]);
    pass.setActive(false);
    expect(pass.encodeInto(baseOpts)).toBe(false);
    expect(pass.stats.skipReason).toBe('inactive');
    expect(beginRenderPass).not.toHaveBeenCalled();

    // Active with throwing beginRenderPass throws cleanly & still supports destroy().
    pass.setActive(true);
    beginRenderPass.mockImplementationOnce(() => {
      throw new Error('simulated pass start failure');
    });
    expect(() => pass.encodeInto(baseOpts)).toThrow('simulated pass start failure');
    pass.destroy();
    expect(pass.stats.skipReason).toBe('uninitialized');
  });
});
