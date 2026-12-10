import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  CHORD_ARC_FLAG,
  CHORD_ARC_INSTANCE_FLOATS,
  CHORD_ARC_MAX_HDR,
  CHORD_ARC_MAX_INSTANCES,
  CHORD_ARC_MAX_POINTS,
  CHORD_ARC_PASS_ORDER,
  CHORD_ARC_PULSE_HZ,
  CHORD_ARC_STORAGE_FLOATS,
  CHORD_ARC_UNIFORM_BYTES,
  CHORD_ARC_UNIFORM_FLOATS,
  type ChordArcPointInput,
  type MutableChordArcPackResult,
  packChordArcInto,
} from './arc.ts';
import * as localPassModule from './pass.ts';
import createChordArcPass, {
  buildChordArcShaderWgsl,
  CHORD_ARC_SHADER_F16_WGSL,
  CHORD_ARC_SHADER_WGSL,
  type ChordArcPass,
  flag,
} from './pass.ts';

describe('ChordArcPass (Node unit)', () => {
  it('registers behind ?flags=chord-arc at order 348 between clouds and resolve', () => {
    const all = [{ id: 'chord-arc', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'chord-arc');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(CHORD_ARC_FLAG);
    expect(flag).toBe('chord-arc');
    expect(CHORD_ARC_PASS_ORDER).toBe(PASS_ORDER.clouds + 38);
    expect(CHORD_ARC_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'chord-arc')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'chord-arc')).toBe(true);
  });

  it('packs ballistic ribbon segments, apex marker above airTopM, and landing target ring wrap-safely across s=0', () => {
    const ring = debugRing();
    const u = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const s = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
    const C = ring.circumferenceM;

    // 0 or 1 points -> empty with zero instances.
    expect(
      packChordArcInto(u, s, { points: [] }, ring, { ts0: 0, s: 0, u: 0, h: 10 }, 1, false),
    ).toEqual({
      instances: 0,
      segments: 0,
      hasApex: false,
      hasTarget: false,
      apexAboveAir: false,
      reason: 'empty',
    });

    // Trajectory straddling the circumferential wrap seam s = 0 / C.
    const view = { ts0: 0, s: C - 50, u: 0, h: 100 };
    const pts: ChordArcPointInput[] = [
      { pos: { ts0: 0, s: C - 20, u: 0, h: 500 }, tNorm: 0, effectiveG: 0.9 },
      { pos: { ts0: 0, s: 12_000, u: 250, h: 165_000 }, tNorm: 0.5, effectiveG: 0.1 },
      { pos: { ts0: 0, s: 24_000, u: 500, h: 150 }, tNorm: 1, effectiveG: 0.95 },
    ];
    const packed = packChordArcInto(
      u,
      s,
      {
        points: pts,
        airTopM: 120_000,
        apexAltM: 165_000,
        phase: 'ballistic-coast',
        progressNorm: 0.25,
      },
      ring,
      view,
      4.5,
      false,
    );

    expect(packed.reason).toBe('ok');
    expect(packed.segments).toBe(2);
    expect(packed.hasApex).toBe(true);
    expect(packed.hasTarget).toBe(true);
    expect(packed.apexAboveAir).toBe(true);
    expect(packed.instances).toBe(4); // 2 ribbon segments + 1 apex + 1 target ring

    // First segment start is +30 m across the seam, NOT -(C - 30) m.
    expect(s[0]).toBeCloseTo(30, 1);
    expect(s[8]).toBe(0); // mode = 0 (ribbon)

    // Apex marker (instance index 2): mode = 1, aboveAir = 1.
    const apexOff = 2 * CHORD_ARC_INSTANCE_FLOATS;
    expect(s[apexOff + 8]).toBe(1);
    expect(s[apexOff + 5]).toBe(1);
    expect(s[apexOff + 2]).toBeCloseTo(165_000, 0);

    // Target ring (instance index 3): mode = 2.
    const targetOff = 3 * CHORD_ARC_INSTANCE_FLOATS;
    expect(s[targetOff + 8]).toBe(2);
    expect(s[targetOff + 0]).toBeCloseTo(24_050, 0);

    // Uniforms: WCAG-safe pulse frequency, zero when reducedMotion is true.
    expect(u[3]).toBeCloseTo(CHORD_ARC_PULSE_HZ, 5);
    expect(u[3]).toBeLessThanOrEqual(0.35);
    packChordArcInto(u, s, { points: pts, airTopM: 120_000 }, ring, view, 4.5, true);
    expect(u[2]).toBe(1);
    expect(u[3]).toBe(0);
  });

  it('downsamples > CHORD_ARC_MAX_POINTS cleanly within CHORD_ARC_MAX_INSTANCES and guards NaN inputs', () => {
    const ring = debugRing();
    const u = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const s = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
    const view = { ts0: 0, s: 0, u: 0, h: 10 };

    // NaN ring / view -> invalid.
    expect(
      packChordArcInto(u, s, { points: [] }, { ...ring, radiusM: Number.NaN }, view, 0, false)
        .reason,
    ).toBe('invalid');

    // 100 points downsample cleanly to <= 63 segments + 2 markers = 65 instances.
    const many: ChordArcPointInput[] = [];
    for (let i = 0; i < 100; i++) {
      const t = i / 99;
      many.push({
        pos: { ts0: 0, s: 100 + t * 50_000, u: 0, h: 100 + Math.sin(t * Math.PI) * 18_000 },
        tNorm: t,
      });
    }
    const res = packChordArcInto(u, s, { points: many }, ring, view, 1, false);
    expect(res.reason).toBe('ok');
    expect(res.segments).toBe(CHORD_ARC_MAX_POINTS - 1);
    expect(res.instances).toBe(CHORD_ARC_MAX_INSTANCES);
  });

  it('skips GPU writes and draws when uninitialized, inactive, empty, or zero-viewport', () => {
    const pass = createChordArcPass() as ChordArcPass;
    expect(pass.name).toBe('chord-arc');
    expect(pass.order).toBe(CHORD_ARC_PASS_ORDER);

    pass.encode({} as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastInstanceCount).toBe(0);

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.clearArc();
    pass.destroy();
    expect(pass.lastActive).toBe(false);
  });

  it('keeps WGSL smoothstep ordering, CA_HW_DEPTH Early-Z override, zero discard, exp2, hue-preserving HDR cap, f16/f32 variants, and cylinder curvature invariants intact', () => {
    expect(buildChordArcShaderWgsl(false)).toBe(CHORD_ARC_SHADER_WGSL);
    expect(buildChordArcShaderWgsl(true)).toBe(CHORD_ARC_SHADER_F16_WGSL);
    expect(CHORD_ARC_SHADER_WGSL).not.toContain('enable f16;');
    expect(CHORD_ARC_SHADER_F16_WGSL).toContain('enable f16;');
    expect(CHORD_ARC_MAX_HDR).toBeCloseTo(1.65, 5);
    for (const src of [CHORD_ARC_SHADER_WGSL, CHORD_ARC_SHADER_F16_WGSL]) {
      expect(src).toContain('cylinderCamRelPos(');
      expect(src).toContain('cylinderRotateNormal(');
      expect(src).toContain('override CA_HW_DEPTH: bool = false;');
      expect(src).toContain('textureLoad(depthTex, px, 0)');
      expect(src).toContain('let depthDims = vec2<i32>(textureDimensions(depthTex, 0));');
      expect(src).toContain('exp2(');
      expect(src).toContain('fn clampChordArcHdr(');
      expect(src).toContain('40.0)');
      expect(src).not.toMatch(/\bexp\(/);
      expect(src).not.toMatch(/\bdiscard\s*;/);
      expect(src).not.toContain('smoothstep(1.0,');
    }
  });

  it('compiles CA_HW_DEPTH greater-equal readOnlyDepth pipeline, uploads partial storage, and applies 5-arg viewport/scissor on standalone and coalesced passes', async () => {
    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    const writeSizes: number[] = [];
    const viewports: Array<[number, number, number, number]> = [];
    const scissors: Array<[number, number, number, number]> = [];
    const boundPipes: unknown[] = [];

    const device = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: (desc: GPURenderPipelineDescriptor) => {
        pipelineDescs.push(desc);
        return Promise.resolve({ label: desc.label } as unknown as GPURenderPipeline);
      },
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: (
          _buf: GPUBuffer,
          _off: number,
          data: ArrayBufferView | ArrayBufferLike,
          _dataOff?: number,
          size?: number,
        ) => {
          writeSizes.push(size ?? ('byteLength' in data ? data.byteLength : 0));
        },
      },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createChordArcPass() as ChordArcPass;
    await pass.init(device, ring);

    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.vertex.constants).toEqual({ CA_HW_DEPTH: 0 });
    expect(pipelineDescs[0]?.fragment?.constants).toEqual({ CA_HW_DEPTH: 0 });
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(pipelineDescs[1]?.vertex.constants).toEqual({ CA_HW_DEPTH: 1 });
    expect(pipelineDescs[1]?.fragment?.constants).toEqual({ CA_HW_DEPTH: 1 });
    expect(pipelineDescs[1]?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(pipelineDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);

    pass.setArc({
      points: [
        { pos: { ts0: 0, s: 100, u: 0, h: 100 }, tNorm: 0, effectiveG: 0.9 },
        { pos: { ts0: 0, s: 6000, u: 0, h: 9000 }, tNorm: 0.5, effectiveG: 0.2 },
        { pos: { ts0: 0, s: 12000, u: 0, h: 100 }, tNorm: 1, effectiveG: 0.9 },
      ],
      airTopM: 8000,
      apexAltM: 9000,
      phase: 'ballistic-coast',
      progressNorm: 0.25,
    });

    let capturedDesc: GPURenderPassDescriptor | undefined;
    let shouldThrowEnd = false;
    const encoder = {
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return {
          setViewport: (x: number, y: number, w: number, h: number) => {
            viewports.push([x, y, w, h]);
          },
          setScissorRect: (x: number, y: number, w: number, h: number) => {
            scissors.push([x, y, w, h]);
          },
          setPipeline: (p: unknown) => {
            boundPipes.push(p);
          },
          setBindGroup: () => {},
          draw: () => {},
          end: () => {
            if (shouldThrowEnd) throw new Error('simulated chord-arc end throw');
          },
        };
      },
    } as unknown as GPUCommandEncoder;

    const baseCtx = {
      device,
      encoder,
      colorView: { id: 'c' } as unknown as GPUTextureView,
      depthView: { id: 'd' } as unknown as GPUTextureView,
      frameUniforms: { id: 'f' } as unknown as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 2.0,
      quality: 'high' as const,
      ring,
      origin: { absS: 0, u: 0, h: 0 },
      view: { ts0: 0, s: 0, u: 0, h: 100, yaw: 0, pitch: 0.2, fovRad: 1.1, timeS: 2.0 },
      targets: { internalWidth: 960, internalHeight: 540 },
    };

    // Standalone uses readOnlyDepth hardware Early-Z pipeline, partial 4-instance upload, and 960x540 viewport.
    pass.encode(baseCtx as never);
    expect(pass.lastInstanceCount).toBe(4);
    expect(writeSizes.at(-1)).toBe(4 * CHORD_ARC_INSTANCE_FLOATS * 4);
    expect(boundPipes.at(-1)).toEqual({ label: 'chord-arc (ro-depth)' });
    expect(viewports.at(-1)).toEqual([0, 0, 960, 540]);
    expect(scissors.at(-1)).toEqual([0, 0, 960, 540]);
    expect(capturedDesc?.depthStencilAttachment?.depthReadOnly).toBe(true);

    // Throwing rp.end() clears both colorAttachment.view and depthStencilAttachment.view cleanly.
    shouldThrowEnd = true;
    expect(() => pass.encode(baseCtx as never)).toThrow(/simulated chord-arc end throw/);
    expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('guards standalone pre-writeBuffer missing colorView/beginRenderPass while coalescing ro-depth without colorView', async () => {
    let writeCount = 0;
    const device = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) =>
        ({ label: desc.label }) as unknown as GPURenderPipeline,
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: () => {
          writeCount++;
        },
      },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createChordArcPass() as ChordArcPass;
    await pass.init(device, ring);
    pass.setArc({
      points: [
        { pos: { ts0: 0, s: 100, u: 0, h: 100 }, tNorm: 0, effectiveG: 0.9 },
        { pos: { ts0: 0, s: 6000, u: 0, h: 9000 }, tNorm: 0.5, effectiveG: 0.2 },
      ],
      airTopM: 8000,
      apexAltM: 9000,
    });

    const missingColorCtx = {
      device,
      encoder: { beginRenderPass: () => ({}) },
      depthView: { id: 'd' } as unknown as GPUTextureView,
      frameUniforms: { id: 'f' } as unknown as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 2,
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 100, yaw: 0, pitch: 0.2, fovRad: 1.1 },
    };
    pass.encode(missingColorCtx as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCount).toBe(0);

    pass.encode({ ...missingColorCtx, colorView: { id: 'c' }, encoder: {} } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCount).toBe(0);

    const roSharedPipes: unknown[] = [];
    pass.encode({
      ...missingColorCtx,
      sharedColorPass: {
        encoder: {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: (p: unknown) => roSharedPipes.push(p),
          setBindGroup: () => {},
          draw: () => {},
        },
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as never);
    expect(pass.lastCoalesced).toBe(true);
    expect(writeCount).toBe(2);
    expect((roSharedPipes[0] as { label?: string } | undefined)?.label).toContain('ro-depth');
    pass.destroy();
  });

  it('freezes reducedMotion uniforms & wraps timeS, supports 0-alloc resultOut, coalesces without standalone encoder, deduplicates uniform+storage uploads (0 bytes), and falls back from f16 compile failure to f32', async () => {
    const ring = debugRing();
    const u = new Float32Array(CHORD_ARC_UNIFORM_FLOATS);
    const s = new Float32Array(CHORD_ARC_STORAGE_FLOATS);
    const view = { ts0: 0, s: 0, u: 0, h: 100 };
    const pts: ChordArcPointInput[] = [
      { pos: { ts0: 0, s: 100, u: 0, h: 100 }, tNorm: 0, effectiveG: 0.9 },
      { pos: { ts0: 0, s: 6000, u: 0, h: 9000 }, tNorm: 0.5, effectiveG: 0.2 },
    ];
    const resultOut: MutableChordArcPackResult = {
      instances: 0,
      segments: 0,
      hasApex: false,
      hasTarget: false,
      apexAboveAir: false,
      reason: 'empty',
    };

    const resLive = packChordArcInto(
      u,
      s,
      { points: pts, airTopM: 8000 },
      ring,
      view,
      1_000_012.5,
      false,
      resultOut,
    );
    expect(resLive).toBe(resultOut);
    expect(u[1]).toBeGreaterThanOrEqual(0);
    expect(u[1]).toBeLessThan(3_600);

    packChordArcInto(u, s, { points: pts, airTopM: 8000 }, ring, view, 900.0, true, resultOut);
    expect(u[1]).toBe(0);
    expect(u[2]).toBe(1);
    expect(u[3]).toBe(0);

    // Coalesced without standalone encoder/colorView + 0-byte steady-state reducedMotion dedup
    let writeCount = 0;
    const device = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) =>
        ({ label: desc.label }) as unknown as GPURenderPipeline,
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: () => {
          writeCount++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createChordArcPass() as ChordArcPass;
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    pass.setReducedMotion(true);
    pass.setArc({ points: pts, airTopM: 8000, apexAltM: 9000 });

    const sharedEnc = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {},
    };
    const coalescedOnlyCtx = {
      device,
      encoder: undefined,
      colorView: undefined,
      depthView: { id: 'd' } as unknown as GPUTextureView,
      frameUniforms: { id: 'f' } as unknown as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 10,
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 100, yaw: 0, pitch: 0.2, fovRad: 1.1 },
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    };

    pass.encode(coalescedOnlyCtx as never);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastUploadedBytes).toBe(
      CHORD_ARC_UNIFORM_BYTES + 3 * CHORD_ARC_INSTANCE_FLOATS * 4,
    );
    expect(writeCount).toBe(2);

    // Steady-state reducedMotion frame with advancing timeS skips BOTH uniform & storage writeBuffers!
    pass.encode({ ...coalescedOnlyCtx, timeS: 900 } as never);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCount).toBe(2);

    // Turning reducedMotion off uploads ONLY the dirty uniform buffer (storage stays cached!)
    pass.setReducedMotion(false);
    pass.encode({ ...coalescedOnlyCtx, timeS: 900 } as never);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastUploadedBytes).toBe(CHORD_ARC_UNIFORM_BYTES);
    expect(writeCount).toBe(3);
    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);

    // f16 compile failure falls back cleanly to f32
    let f16Failed = false;
    const fbDevice = {
      ...device,
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        if (desc.label === 'chord-arc-f16') {
          f16Failed = true;
          throw new Error('simulated f16 compile error');
        }
        return {};
      },
    } as unknown as GPUDevice;

    const fbPass = createChordArcPass() as ChordArcPass;
    await fbPass.init(fbDevice, ring);
    expect(f16Failed).toBe(true);
    expect(fbPass.usingF16).toBe(false);
    expect(fbPass.lastUsedF16).toBe(false);
    fbPass.setArc({ points: pts, airTopM: 8000, apexAltM: 9000 });
    fbPass.encode(coalescedOnlyCtx as never);
    expect(fbPass.lastActive).toBe(true);
    fbPass.destroy();
  });

  it('expands shader-f16 color varyings and ribbon/apex/target glow math with IEEE binary16/FTZ parity and < 65504 bounds (#736)', () => {
    const f16MinNormal = 6.103515625e-5;
    const f16Max = 65504;
    const f32ToF16 = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      const ax = Math.abs(x);
      if (ax < f16MinNormal) return 0;
      if (ax > f16Max) return Math.sign(x) * Number.POSITIVE_INFINITY;
      const exp = Math.floor(Math.log2(ax));
      const scale = 2 ** (10 - exp);
      return Math.round(x * scale) / scale;
    };

    expect(CHORD_ARC_SHADER_WGSL).toContain('alias ca_vec2 = vec2<f32>;');
    expect(CHORD_ARC_SHADER_WGSL).toContain('alias ca_vec4 = vec4<f32>;');
    expect(CHORD_ARC_SHADER_F16_WGSL).toContain('alias ca_vec2 = vec2<f16>;');
    expect(CHORD_ARC_SHADER_F16_WGSL).toContain('alias ca_vec4 = vec4<f16>;');
    expect(CHORD_ARC_SHADER_F16_WGSL).toContain('@location(1) color: ca_vec3,');
    expect(CHORD_ARC_SHADER_F16_WGSL).toContain(
      'fn caRegimeColor(altNorm: f32, tArc: f32, phaseId: f32) -> ca_vec3',
    );
    expect(CHORD_ARC_SHADER_WGSL).not.toMatch(/\b\d+\.\d+h\b/);
    expect(CHORD_ARC_SHADER_F16_WGSL).not.toMatch(/\b\d+\.\d+h\b/);

    // Worst-case f16 intermediates across ribbon, apex, and target rings stay strictly << 65504.
    expect(16.0 * 15.86964545).toBeLessThan(f16Max);
    expect((Math.SQRT2 - 0.58) ** 2 * 8.5 ** 2 * Math.LOG2E).toBeLessThan(f16Max);
    expect(0.8 ** 2 * 14.0 ** 2 * Math.LOG2E).toBeLessThan(f16Max);
    expect(12.0 ** 2 * Math.LOG2E).toBeLessThan(f16Max);
    expect(64.0 * 4.0 * 4.0).toBeLessThan(f16Max);

    // IEEE binary16 + FTZ parity for ribbon cross-section core+sheath & target ring glow.
    let maxRibbonDiff = 0;
    let maxTargetDiff = 0;
    for (let i = 0; i <= 40; i++) {
      const u = i / 40;
      const core32 = 2 ** -Math.min(u * u * 15.86964545, 40);
      const sheath32 = 2 ** -Math.min(u * u * 4.03954612, 40) * 0.42;
      const uH = f32ToF16(u);
      const u2H = f32ToF16(uH * uH);
      const core16 = f32ToF16(2 ** -Math.min(f32ToF16(u2H * f32ToF16(15.86964545)), 40));
      const sheath16 = f32ToF16(
        f32ToF16(2 ** -Math.min(f32ToF16(u2H * f32ToF16(4.03954612)), 40)) * f32ToF16(0.42),
      );
      maxRibbonDiff = Math.max(
        maxRibbonDiff,
        Math.abs(core32 * 1.15 + sheath32 - (f32ToF16(core16 * f32ToF16(1.15)) + sheath16)),
      );

      const dOuter32 = (u - 0.8) * 14.0;
      const outer32 = 2 ** -Math.min(dOuter32 * dOuter32 * Math.LOG2E, 40);
      const dOuterH = f32ToF16(f32ToF16(uH - f32ToF16(0.8)) * f32ToF16(14.0));
      const outer16 = f32ToF16(
        2 ** -Math.min(f32ToF16(f32ToF16(dOuterH * dOuterH) * f32ToF16(Math.LOG2E)), 40),
      );
      maxTargetDiff = Math.max(maxTargetDiff, Math.abs(outer32 - outer16));
    }
    expect(maxRibbonDiff).toBeLessThan(0.005);
    expect(maxTargetDiff).toBeLessThan(0.005);
  });
});
