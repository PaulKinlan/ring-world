import { emptyViewState, type FrameContext } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { skyPresetById } from '../sky/presets.ts';
import { buildFallbackGlyphScript, GLYPH_SDF_SURFACE, rasterizeGlyphAtlasInto } from './atlas.ts';
import {
  createInscriptionFrustum,
  createInscriptionPackScratch,
  generateProceduralInscriptions,
  inscriptionOneillBandPairCount,
  isInscriptionInOneillWindow,
  packVisibleInscriptionsInto,
  safeInscriptionDeltaS,
  updateInscriptionFrustum,
  wrapInscriptionAbsS,
} from './batch.ts';
import * as localPassModule from './pass.ts';
import createInscriptionPass, {
  buildInscriptionsShaderWgsl,
  INSCRIPTIONS_HDR_CAP,
  INSCRIPTIONS_SHADER_F16_WGSL,
  INSCRIPTIONS_SHADER_WGSL,
  type InscriptionPass,
} from './pass.ts';
import {
  GLYPH_ATLAS_HEIGHT,
  GLYPH_ATLAS_WIDTH,
  INSCRIPTION_INSTANCE_FLOATS,
  INSCRIPTIONS_FLAG,
  INSCRIPTIONS_PASS_ORDER,
  LORE_CONCEPT_IDS,
  MAX_VISIBLE_INSCRIPTIONS,
} from './types.ts';

describe('render-inscriptions (#1347, ?flags=lore-decoder)', () => {
  it('excludes InscriptionPass without ?flags=lore-decoder and discovers at order 255', () => {
    const all = [{ id: 'inscriptions', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'inscriptions');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(INSCRIPTIONS_FLAG);

    expect(enabledPasses(all, new Set()).some((p) => p.id === 'inscriptions')).toBe(false);
    expect(
      enabledPasses(all, new Set([INSCRIPTIONS_FLAG])).some((p) => p.id === 'inscriptions'),
    ).toBe(true);
    expect(INSCRIPTIONS_PASS_ORDER).toBe(255);
  });

  it('deterministically builds 24 distinct concepts & non-empty 6x4 SDF chisel atlas', () => {
    const a = buildFallbackGlyphScript(123456n);
    const b = buildFallbackGlyphScript(123456n);
    const c = buildFallbackGlyphScript(987654n);
    expect(a.styleFamily).toBe(b.styleFamily);

    const bytesA = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    const bytesB = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    const bytesC = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    rasterizeGlyphAtlasInto(a.glyphs, bytesA);
    rasterizeGlyphAtlasInto(b.glyphs, bytesB);
    rasterizeGlyphAtlasInto(c.glyphs, bytesC);

    expect(bytesA).toEqual(bytesB);
    expect(bytesA).not.toEqual(bytesC);

    // Every concept cell (128x128 in 6x4 grid) must contain carved groove pixels (> 128).
    for (let idx = 0; idx < LORE_CONCEPT_IDS.length; idx++) {
      const col = idx % 6;
      const row = Math.floor(idx / 6);
      let groovePixels = 0;
      for (let y = 0; y < 128; y++) {
        const rowOff = (row * 128 + y) * GLYPH_ATLAS_WIDTH + col * 128;
        for (let x = 0; x < 128; x++) {
          if ((bytesA[rowOff + x] ?? 0) > GLYPH_SDF_SURFACE) groovePixels++;
        }
      }
      expect(groovePixels).toBeGreaterThan(200);
    }
  });

  it('wraps Float64 coordinates cleanly across the Great Ring s=0 seam and normalizes OBB axes', () => {
    const greatRing = { ...debugRing(), circumferenceM: 9.6e11, tileCountS: 15_000_000_000 };
    const camTs0 = 15_000_000_000 - 1;
    const cam = { ts0: camTs0, s: 58.0, u: 0, h: 2.0 };
    const decoded = new Set<string>(['station', 'depth']);
    const scratch = createInscriptionPackScratch(MAX_VISIBLE_INSCRIPTIONS);

    const visible = packVisibleInscriptionsInto(
      [
        {
          siteId: 'seam-vault-0',
          pos: { ts0: 0, s: 4.0, u: 3.0, h: 2.5 }, // exact +10 m across seam!
          concepts: ['station', 'spinward', 'depth'],
          normal: [-1, 0, 0],
          glyphSizeM: 0.8,
        },
        {
          siteId: 'too-far',
          pos: { ts0: 0, s: 600.0, u: 0, h: 2.0 },
          concepts: ['breach'],
        },
      ],
      cam,
      greatRing.circumferenceM,
      decoded,
      scratch,
      1,
    );

    expect(visible).toBe(1);
    const out = scratch.instanceData;
    expect(out[0]).toBeCloseTo(10.0, 2); // camera-relative +s = +10 m across 9.6e11 m seam!
    expect(out[1]).toBeCloseTo(3.0, 2);
    expect(out[2]).toBeCloseTo(0.5, 2);
    // halfWidth = 3 glyphs * 0.8 * 0.5 = 1.2 m
    expect(out[3]).toBeCloseTo(1.2, 2);
    // glyphCount=3, decodedMask = 1 (station=bit0) | 4 (depth=bit2) = 5
    expect(out[16]).toBe(3);
    expect(out[17]).toBe(5);
  });

  it('packs 256 inscriptions into 64 nearest OBBs within CPU budget via measureBudget', async () => {
    const ring = debugRing();
    const cam = { ts0: 0, s: 100, u: 0, h: 2.5 };
    const items = generateProceduralInscriptions(ring, cam, 256, 160);
    const scratch = createInscriptionPackScratch(MAX_VISIBLE_INSCRIPTIONS);
    const decoded = new Set(['water', 'station', 'spinward']);

    // Warm up JIT once before measuring.
    let drawn = packVisibleInscriptionsInto(items, cam, ring.circumferenceM, decoded, scratch, 1);
    expect(drawn).toBe(MAX_VISIBLE_INSCRIPTIONS);

    const m = await measureBudget(
      () => {
        drawn = packVisibleInscriptionsInto(items, cam, ring.circumferenceM, decoded, scratch, 1);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    expect(drawn).toBe(MAX_VISIBLE_INSCRIPTIONS);
    expect(scratch.instanceData.length).toBe(
      MAX_VISIBLE_INSCRIPTIONS * INSCRIPTION_INSTANCE_FLOATS,
    );
    console.info(
      `[render-inscriptions #1347] pack 256->64 OBBs: ${m.ms.toFixed(4)} ms normalised=${m.normalisedMs.toFixed(4)} ms (factor=${m.runnerFactor.toFixed(2)}, real budget=0.250 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(2.5);
  });

  it('produces an orthonormal OBB basis even when tangent is collinear with normal (#1476)', () => {
    const ring = debugRing();
    const cam = { ts0: 0, s: 0, u: 0, h: 0 };
    const scratch = createInscriptionPackScratch(4);

    const visible = packVisibleInscriptionsInto(
      [
        {
          siteId: 'collinear-y',
          pos: { ts0: 0, s: 5, u: 0, h: 0 },
          concepts: ['station'],
          normal: [0, 1, 0],
          tangent: [0, 1, 0],
        },
        {
          siteId: 'collinear-x',
          pos: { ts0: 0, s: 6, u: 0, h: 0 },
          concepts: ['depth'],
          normal: [1, 0, 0],
          tangent: [1, 0, 0],
        },
      ],
      cam,
      ring.circumferenceM,
      new Set(),
      scratch,
      1,
    );

    expect(visible).toBe(2);
    for (let k = 0; k < 2; k++) {
      const base = k * INSCRIPTION_INSTANCE_FLOATS;
      const tx = scratch.instanceData[base + 4] ?? 0;
      const ty = scratch.instanceData[base + 5] ?? 0;
      const tz = scratch.instanceData[base + 6] ?? 0;
      const bx = scratch.instanceData[base + 8] ?? 0;
      const by = scratch.instanceData[base + 9] ?? 0;
      const bz = scratch.instanceData[base + 10] ?? 0;
      const nx = scratch.instanceData[base + 12] ?? 0;
      const ny = scratch.instanceData[base + 13] ?? 0;
      const nz = scratch.instanceData[base + 14] ?? 0;

      expect(Math.hypot(tx, ty, tz)).toBeCloseTo(1, 5);
      expect(Math.hypot(bx, by, bz)).toBeCloseTo(1, 5);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 5);
      expect(Math.abs(tx * nx + ty * ny + tz * nz)).toBeLessThan(1e-5);
      expect(Math.abs(bx * nx + by * ny + bz * nz)).toBeLessThan(1e-5);
      expect(Math.abs(tx * bx + ty * by + tz * bz)).toBeLessThan(1e-5);
    }
  });

  it('guards depth/normalRough dimensions and chisel/sun normalize lengths in WGSL (#1476)', () => {
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('if (dims.x <= 0 || dims.y <= 0)');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('if (nrDims.x > 0 && nrDims.y > 0)');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('inverseSqrt(max(chiselLen2, insf16(1e-4)))');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('inverseSqrt(max(sunLen2, insf16(1e-4)))');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('chiselLen2 > insf16(1e-4)');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('sunLen2 > insf16(1e-4)');
  });

  it('supports re-init after destroy, destroys old resources on repeated init, skips stale normalRoughness when prepassRan is false, and clears colorAttachment.view on beginRenderPass throw (#1476)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', { STORAGE: 128, UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });

    try {
      let buffersCreated = 0;
      let buffersDestroyed = 0;
      let texturesCreated = 0;
      let texturesDestroyed = 0;
      let lastBindGroupEntries: readonly GPUBindGroupEntry[] = [];
      const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];
      let deferPipeline = false;

      const makeDevice = () =>
        ({
          createShaderModule: () => ({}) as GPUShaderModule,
          createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
          createPipelineLayout: () => ({}) as GPUPipelineLayout,
          createRenderPipelineAsync: () =>
            deferPipeline
              ? new Promise<GPURenderPipeline>((resolve) => {
                  pendingResolvers.push(resolve);
                })
              : Promise.resolve({} as GPURenderPipeline),
          createBuffer: () => {
            buffersCreated++;
            return {
              destroy: () => {
                buffersDestroyed++;
              },
            } as unknown as GPUBuffer;
          },
          createTexture: () => {
            texturesCreated++;
            return {
              createView: () =>
                ({ id: `tex-view-${texturesCreated}` }) as unknown as GPUTextureView,
              destroy: () => {
                texturesDestroyed++;
              },
            } as unknown as GPUTexture;
          },
          createSampler: () => ({}) as GPUSampler,
          createBindGroup: (desc: GPUBindGroupDescriptor) => {
            lastBindGroupEntries = [...desc.entries];
            return {} as GPUBindGroup;
          },
          queue: {
            writeBuffer: () => {},
            writeTexture: () => {},
          },
        }) as unknown as GPUDevice;

      const device = makeDevice();
      const ring = skyPresetById('orbital').spec;
      const pass = createInscriptionPass() as InscriptionPass;
      pass.setInscriptions([
        {
          siteId: 'test-plaque',
          pos: { ts0: 0, s: 8, u: 0, h: 2 },
          concepts: ['station', 'depth'],
          normal: [-1, 0, 0],
        },
      ]);

      // 1. Stale concurrent init cancelled by destroy() must not allocate buffers/textures.
      deferPipeline = true;
      const staleInit = pass.init(device, ring);
      pass.destroy();
      for (const resolve of pendingResolvers) resolve({} as GPURenderPipeline);
      await staleInit;
      expect(buffersCreated).toBe(0);
      expect(texturesCreated).toBe(0);

      // 2. Re-init after destroy() must succeed (previously bricked by #destroyed remaining true).
      deferPipeline = false;
      await pass.init(device, ring);
      expect(buffersCreated).toBe(2);
      expect(texturesCreated).toBe(2);

      // 3. Second init() without explicit destroy() must clean up all prior buffers/textures.
      await pass.init(device, ring);
      expect(buffersDestroyed).toBe(2);
      expect(texturesDestroyed).toBe(2);
      expect(buffersCreated).toBe(4);
      expect(texturesCreated).toBe(4);

      // 4. When hifiCtx.prepassRan === false, stale targets.views.normalRoughness must not be bound.
      const staleNrView = { id: 'stale-nr' } as unknown as GPUTextureView;
      const colorView = { id: 'scene-color' } as unknown as GPUTextureView;
      const depthView = { id: 'scene-depth' } as unknown as GPUTextureView;
      let lastPassDesc: GPURenderPassDescriptor | null = null;
      const makeCtx = (prepassRan: boolean, throwOnBegin = false): HifiFrameContext => {
        const base: FrameContext = {
          device,
          encoder: {
            beginRenderPass: (desc: GPURenderPassDescriptor) => {
              lastPassDesc = desc;
              if (throwOnBegin) throw new Error('simulated beginRenderPass failure');
              return {
                setPipeline: () => {},
                setBindGroup: () => {},
                draw: () => {},
                end: () => {},
              } as unknown as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
          colorView,
          depthView,
          frameUniforms: {} as GPUBuffer,
          view: { ...emptyViewState(), s: 0, u: 0, h: 2 },
          origin: { absS: 0, u: 0, h: 2 },
          ring,
          width: 1280,
          height: 720,
          timeS: 1,
          quality: 'high',
        };
        return {
          ...base,
          prepassRan,
          targets: {
            views: { normalRoughness: staleNrView },
          } as unknown as HifiFrameContext['targets'],
        };
      };

      pass.encode(makeCtx(false));
      expect(pass.stats.lastDrawCalls).toBe(1);
      const nrEntryWhenPrepassFalse = lastBindGroupEntries.find((e) => e.binding === 3);
      expect(nrEntryWhenPrepassFalse?.resource).not.toBe(staleNrView);

      pass.encode(makeCtx(true));
      const nrEntryWhenPrepassTrue = lastBindGroupEntries.find((e) => e.binding === 3);
      expect(nrEntryWhenPrepassTrue?.resource).toBe(staleNrView);

      // 5. beginRenderPass throw must still clear #colorAttachment.view in finally.
      expect(() => pass.encode(makeCtx(true, true))).toThrow('simulated beginRenderPass failure');
      const colorAtt = [
        ...((lastPassDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? []),
      ][0];
      expect(colorAtt?.view).toBeUndefined();

      pass.destroy();
      expect(buffersDestroyed).toBe(4);
      expect(texturesDestroyed).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards WGSL glyphCount shift & smoothstep bounds, NaN/Infinity basis & prototype keys, and throwing pass.end() view cleanup (#1806)', async () => {
    // 1. WGSL clamps glyphCount <= 4 so (cellIdx * 5u) <= 15u (< 32u) and guards smoothstep low < high.
    expect(INSCRIPTIONS_SHADER_WGSL).toContain(
      'let glyphCount = clamp(floor(d.glyphMeta.x + 0.5), 1.0, 4.0);',
    );
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('let fadeStart = max(passParams.info.z, 0.0);');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain(
      'let drawDist = max(passParams.info.w, fadeStart + 1.0);',
    );
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('smoothstep(fadeStart, drawDist, camDist)');

    // 2. Non-finite circumference/maxDistM returns 0; NaN/Infinity normal/tangent & prototype concepts stay finite orthonormal.
    const ring = debugRing();
    const cam = { ts0: 0, s: 0, u: 0, h: 0 };
    const scratch = createInscriptionPackScratch(4);
    expect(
      packVisibleInscriptionsInto(
        [{ siteId: 'a', pos: { ts0: 0, s: 5, u: 0, h: 0 }, concepts: ['station'] }],
        cam,
        Number.POSITIVE_INFINITY,
        new Set(),
        scratch,
        1,
      ),
    ).toBe(0);
    expect(
      packVisibleInscriptionsInto(
        [{ siteId: 'a', pos: { ts0: 0, s: 5, u: 0, h: 0 }, concepts: ['station'] }],
        cam,
        ring.circumferenceM,
        new Set(),
        scratch,
        1,
        Number.POSITIVE_INFINITY,
      ),
    ).toBe(0);

    const packed = packVisibleInscriptionsInto(
      [
        {
          siteId: 'bad-basis-and-proto',
          pos: { ts0: 0, s: 5, u: 0, h: 0 },
          concepts: ['toString' as unknown as 'station', 'station'],
          normal: [Number.NaN, Number.POSITIVE_INFINITY, 0],
          tangent: [Number.POSITIVE_INFINITY, Number.NaN, 0],
        },
      ],
      cam,
      ring.circumferenceM,
      new Set(),
      scratch,
      Number.NaN,
    );
    expect(packed).toBe(1);
    for (let i = 0; i < INSCRIPTION_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(scratch.instanceData[i])).toBe(true);
    }
    const tx = scratch.instanceData[4] ?? 0;
    const ty = scratch.instanceData[5] ?? 0;
    const tz = scratch.instanceData[6] ?? 0;
    const bx = scratch.instanceData[8] ?? 0;
    const by = scratch.instanceData[9] ?? 0;
    const bz = scratch.instanceData[10] ?? 0;
    const nx = scratch.instanceData[12] ?? 0;
    const ny = scratch.instanceData[13] ?? 0;
    const nz = scratch.instanceData[14] ?? 0;
    expect(Math.hypot(tx, ty, tz)).toBeCloseTo(1, 5);
    expect(Math.hypot(bx, by, bz)).toBeCloseTo(1, 5);
    expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 5);
    expect(Math.abs(tx * nx + ty * ny + tz * nz)).toBeLessThan(1e-5);
    expect(scratch.instanceData[19]).toBe(0); // NaN motionScale sanitized to 0

    // 3. Throwing pass.end() still clears #colorAttachment.view.
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', { STORAGE: 128, UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
    try {
      const device = {
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: () => Promise.resolve({}),
        createBuffer: () => ({ destroy: () => {} }),
        createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {}, writeTexture: () => {} },
      } as unknown as GPUDevice;
      const pass = createInscriptionPass() as InscriptionPass;
      await pass.init(device, ring);
      pass.setInscriptions([
        { siteId: 'p', pos: { ts0: 0, s: 5, u: 0, h: 0 }, concepts: ['station'] },
      ]);
      let capturedDesc: GPURenderPassDescriptor | null = null;
      expect(() =>
        pass.encode({
          device,
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              capturedDesc = desc;
              return {
                setPipeline: () => {},
                setBindGroup: () => {},
                draw: () => {},
                end: () => {
                  throw new Error('end failed');
                },
              } as unknown as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
          colorView: { id: 'c' } as unknown as GPUTextureView,
          depthView: { id: 'd' } as unknown as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          view: { ...emptyViewState(), s: 0, u: 0, h: 0 },
          origin: { absS: 0, u: 0, h: 0 },
          ring,
          width: 1280,
          height: 720,
          timeS: 1,
          quality: 'high',
        }),
      ).toThrow('end failed');
      const att = [
        ...((capturedDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? []),
      ][0];
      expect(att?.view).toBeUndefined();
      const dsAtt = (capturedDesc as GPURenderPassDescriptor | null)?.depthStencilAttachment;
      expect(dsAtt?.depthReadOnly).toBe(true);
      expect(dsAtt?.view).toBeUndefined();
      expect(INSCRIPTIONS_SHADER_WGSL).toContain('CUBE_CORNERS');
      expect(INSCRIPTIONS_SHADER_WGSL).toContain('slot * 43u');
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('specializes InscriptionPass asynchronously by (hasNr, hasDecoded, reducedMotion, sunLit), populates pulseTrig, and cancels stale compiles on destroy', async () => {
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('override INSC_USE_SPEC: bool = false;');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('override INSC_HAS_NR: bool = true;');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('override INSC_HAS_DECODED: bool = true;');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('override INSC_REDUCED_MOTION: bool = false;');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('override INSC_SUN_LIT: bool = true;');
    expect(INSCRIPTIONS_SHADER_WGSL).toContain('pulseTrig: vec4<f32>,');

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', { STORAGE: 128, UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });

    try {
      const pipelineCalls: Array<{
        label?: string;
        constants?: Record<string, number>;
        resolve: (p: GPURenderPipeline) => void;
        reject: (e: Error) => void;
      }> = [];
      const setPipelines: GPURenderPipeline[] = [];
      const paramsWrites: number[][] = [];
      let paramsBufferRef: GPUBuffer | null = null;
      const basePipe = { id: 'base' } as unknown as GPURenderPipeline;
      const specNoNr = { id: 'spec-nonr-night' } as unknown as GPURenderPipeline;
      const specDay = { id: 'spec-nr-day' } as unknown as GPURenderPipeline;

      const device = {
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: (desc: GPURenderPipelineDescriptor) =>
          new Promise<GPURenderPipeline>((resolve, reject) => {
            pipelineCalls.push({
              label: desc.label,
              constants: desc.fragment?.constants,
              resolve,
              reject,
            });
          }),
        createBuffer: (desc: GPUBufferDescriptor) => {
          const buf = { destroy: () => {} } as unknown as GPUBuffer;
          if (desc.label === 'inscriptions-params') paramsBufferRef = buf;
          return buf;
        },
        createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        queue: {
          writeBuffer: (buf: GPUBuffer, _off: number, data: ArrayBufferView | ArrayBuffer) => {
            if (buf === paramsBufferRef && data instanceof Float32Array) {
              paramsWrites.push([...data]);
            }
          },
          writeTexture: () => {},
        },
      } as unknown as GPUDevice;

      const ring = skyPresetById('orbital').spec;
      const pass = createInscriptionPass() as InscriptionPass;
      pass.setRing(ring);
      pass.setInscriptions([
        { siteId: 'p', pos: { ts0: 0, s: 5, u: 0, h: 0 }, concepts: ['station'] },
      ]);

      const initPromise = pass.init(device, ring);
      expect(pipelineCalls).toHaveLength(1);
      expect(pipelineCalls[0]?.constants).toEqual({ INSC_USE_SPEC: 0 });
      pipelineCalls[0]?.resolve(basePipe);
      await initPromise;

      const makeCtx = (prepassRan: boolean, timeS: number): HifiFrameContext =>
        ({
          device,
          encoder: {
            beginRenderPass: () => ({
              setPipeline: (p: GPURenderPipeline) => setPipelines.push(p),
              setBindGroup: () => {},
              draw: () => {},
              end: () => {},
            }),
          } as unknown as GPUCommandEncoder,
          colorView: { id: 'c' } as unknown as GPUTextureView,
          depthView: { id: 'd' } as unknown as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          view: { ...emptyViewState(), s: 0, u: 0, h: 0 },
          origin: { absS: 0, u: 0, h: 0 },
          ring,
          width: 1280,
          height: 720,
          timeS,
          quality: 'high',
          prepassRan,
          targets: prepassRan
            ? ({
                views: { normalRoughness: { id: 'nr' } },
              } as unknown as HifiFrameContext['targets'])
            : undefined,
        }) as unknown as HifiFrameContext;

      const nightTimeS = timeForDayFraction(ring, 0, 0);
      const dayTimeS = timeForDayFraction(ring, 0, 0.5);
      // Frame 1 at night without normalRoughness/decoded: falls back to base, kicks off 1 async spec compile.
      pass.encode(makeCtx(false, nightTimeS));
      pass.encode(makeCtx(false, nightTimeS));
      expect(pipelineCalls).toHaveLength(2);
      expect(pipelineCalls[1]?.constants).toEqual({
        INSC_USE_SPEC: 1,
        INSC_HAS_NR: 0,
        INSC_HAS_DECODED: 0,
        INSC_REDUCED_MOTION: 0,
        INSC_SUN_LIT: 0,
      });
      expect(setPipelines).toEqual([basePipe, basePipe]);

      pipelineCalls[1]?.resolve(specNoNr);
      await Promise.resolve();
      pass.encode(makeCtx(false, nightTimeS));
      expect(setPipelines[2]).toBe(specNoNr);

      // Rejection on a secondary combo recovers cleanly and retries later.
      pass.setDecodedConcepts(['station']);
      pass.encode(makeCtx(true, dayTimeS));
      expect(pipelineCalls).toHaveLength(3);
      expect(pipelineCalls[2]?.constants).toEqual({
        INSC_USE_SPEC: 1,
        INSC_HAS_NR: 1,
        INSC_HAS_DECODED: 1,
        INSC_REDUCED_MOTION: 0,
        INSC_SUN_LIT: 1,
      });
      const lastParams = paramsWrites[paramsWrites.length - 1] ?? [];
      expect(lastParams).toHaveLength(8);
      expect(lastParams[0]).toBe(1);
      expect(lastParams[4]).toBeCloseTo(Math.sin(dayTimeS * 1.256637), 5);
      expect(lastParams[7]).toBeCloseTo(Math.sin(dayTimeS * 1.256637 + 2.1), 5);

      pipelineCalls[2]?.reject(new Error('transient compile fail'));
      await Promise.resolve();
      await Promise.resolve();
      pass.encode(makeCtx(true, dayTimeS));
      expect(pipelineCalls).toHaveLength(4);

      // Destroy cancels stale resolve so a subsequent init doesn't leak old pipeline.
      pass.destroy();
      pipelineCalls[3]?.resolve(specDay);
      await Promise.resolve();

      const reinit = pass.init(device, ring);
      expect(pipelineCalls).toHaveLength(5);
      pipelineCalls[4]?.resolve(basePipe);
      await reinit;
      pass.encode(makeCtx(true, dayTimeS));
      expect(setPipelines[setPipelines.length - 1]).toBe(basePipe);
      expect(pipelineCalls).toHaveLength(6);
      pipelineCalls[5]?.resolve(specDay);
      await Promise.resolve();
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('gates shader-f16 with pure-f32 fallback, drops TBDR-blocking discards, guards missing frameUniforms, and applies dynres viewport + throw cleanup', async () => {
    const f32Wgsl = buildInscriptionsShaderWgsl(false);
    const f16Wgsl = buildInscriptionsShaderWgsl(true);
    expect(INSCRIPTIONS_SHADER_WGSL).toBe(f32Wgsl);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias insf16 = f32;');
    expect(f32Wgsl).not.toContain('discard;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias insf16 = f16;');
    expect(f16Wgsl).toContain('alias insvec3 = vec3<f16>;');
    expect(f16Wgsl).not.toContain('discard;');

    const prevUsage = (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage;
    const prevBufUsage = (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage;
    const prevStage = (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage;
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
    vi.stubGlobal('GPUBufferUsage', { STORAGE: 128, UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });

    try {
      const shaderCodes: string[] = [];
      const mkDevice = (hasF16: boolean) =>
        ({
          features: new Set(hasF16 ? ['shader-f16'] : []),
          createShaderModule: (d: GPUShaderModuleDescriptor) => {
            shaderCodes.push(d.code);
            return {};
          },
          createBindGroupLayout: () => ({}),
          createPipelineLayout: () => ({}),
          createRenderPipelineAsync: async () => ({}),
          createBuffer: () => ({ destroy: () => {} }),
          createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
          createSampler: () => ({}),
          createBindGroup: () => ({}),
          queue: { writeBuffer: () => {}, writeTexture: () => {} },
        }) as unknown as GPUDevice;

      const ring = skyPresetById('orbital').spec;
      const pNoF16 = createInscriptionPass() as InscriptionPass;
      await pNoF16.init(mkDevice(false), ring);
      expect(shaderCodes[0]).not.toContain('enable f16;');
      pNoF16.destroy();

      const pWithF16 = createInscriptionPass() as InscriptionPass;
      await pWithF16.init(mkDevice(true), ring);
      expect(shaderCodes[1]).toContain('enable f16;');

      pWithF16.setInscriptions([
        { siteId: 'vp', pos: { ts0: 0, s: 6, u: 0, h: 0 }, concepts: ['station'] },
      ]);

      const viewports: number[][] = [];
      const scissors: number[][] = [];
      let lastDesc: GPURenderPassDescriptor | null = null;
      let throwOnEnd = false;
      const makeCtx = (withTargets: boolean, withFrameUniforms = true): HifiFrameContext =>
        ({
          device: mkDevice(true),
          encoder: {
            beginRenderPass: (desc: GPURenderPassDescriptor) => {
              lastDesc = desc;
              return {
                setViewport: (...args: number[]) => viewports.push(args),
                setScissorRect: (...args: number[]) => scissors.push(args),
                setPipeline: () => {},
                setBindGroup: () => {},
                draw: () => {},
                end: () => {
                  if (throwOnEnd) throw new Error('end fail');
                },
              } as unknown as GPURenderPassEncoder;
            },
          } as unknown as GPUCommandEncoder,
          colorView: { id: 'c' } as unknown as GPUTextureView,
          depthView: { id: 'd' } as unknown as GPUTextureView,
          frameUniforms: withFrameUniforms ? ({} as GPUBuffer) : undefined,
          view: { ...emptyViewState(), s: 0, u: 0, h: 0 },
          origin: { absS: 0, u: 0, h: 0 },
          ring,
          width: 1280,
          height: 720,
          timeS: 1,
          quality: 'high',
          ...(withTargets
            ? { targets: { internalWidth: 960, internalHeight: 540, views: {} } }
            : {}),
        }) as unknown as HifiFrameContext;

      // Skips cleanly when frameUniforms is missing.
      pWithF16.encode(makeCtx(true, false));
      expect(pWithF16.stats.lastDrawCalls).toBe(0);

      // Uses internal dynres target when present, fallback ctx.width/height when absent.
      pWithF16.encode(makeCtx(true, true));
      pWithF16.encode(makeCtx(false, true));
      expect(viewports).toEqual([
        [0, 0, 960, 540, 0, 1],
        [0, 0, 1280, 720, 0, 1],
      ]);
      expect(scissors).toEqual([
        [0, 0, 960, 540],
        [0, 0, 1280, 720],
      ]);

      // Resets BOTH colorAttachment.view and depthStencilAttachment.view if end() throws.
      throwOnEnd = true;
      expect(() => pWithF16.encode(makeCtx(true, true))).toThrow('end fail');
      const colorAtt = [
        ...((lastDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? []),
      ][0];
      const depthAtt = (lastDesc as GPURenderPassDescriptor | null)?.depthStencilAttachment;
      expect(colorAtt?.view).toBeUndefined();
      expect(depthAtt?.view).toBeUndefined();

      pWithF16.destroy();
    } finally {
      vi.unstubAllGlobals();
      void prevUsage;
      void prevBufUsage;
      void prevStage;
    }
  });

  it('excludes O’Neill Option B glass strips (even 6 & odd 3 bands), enforces WGSL hygiene, exposes usingF16, and settles waitForPendingPipelines()', async () => {
    expect(INSCRIPTIONS_HDR_CAP).toBeLessThanOrEqual(1.65);
    expect(INSCRIPTIONS_SHADER_F16_WGSL).toContain('enable f16;');
    for (const wgsl of [INSCRIPTIONS_SHADER_WGSL, INSCRIPTIONS_SHADER_F16_WGSL]) {
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(fwidth|dpdx|dpdy)\s*\(/);
      for (const m of wgsl.matchAll(
        /\bsmoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    // O'Neill Option B glass window exclusion for BOTH even (6) and odd (3) bands.
    for (const bands of [6, 3]) {
      const cyl = {
        ...debugRing(),
        radiusM: 3200,
        circumferenceM: 20_480,
        widthM: 24_000,
        ends: 'caps' as const,
        bands,
      };
      const landPos = { ts0: 0, s: cyl.circumferenceM * (1 / 12), u: 0, h: 4 };
      const winPos = { ts0: 0, s: cyl.circumferenceM * (3 / 12), u: 0, h: 4 };
      expect(isInscriptionInOneillWindow(cyl, landPos, 2)).toBe(false);
      expect(isInscriptionInOneillWindow(cyl, winPos, 2)).toBe(true);

      const scratch = createInscriptionPackScratch(16);
      const count = packVisibleInscriptionsInto(
        [
          { siteId: 'land', pos: landPos, concepts: ['station', 'rim'] },
          { siteId: 'glass', pos: winPos, concepts: ['gate', 'sun'] },
        ],
        landPos,
        cyl.circumferenceM,
        new Set(['station']),
        scratch,
        1,
        10_000,
        cyl,
      );
      expect(count).toBe(1);

      const generated = generateProceduralInscriptions(cyl, landPos, 8, 2500);
      for (const item of generated) {
        expect(isInscriptionInOneillWindow(cyl, item.pos, 0)).toBe(false);
      }
    }

    // waitForPendingPipelines() settles normal async compilation and unblocks cleanly on destroy().
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
    vi.stubGlobal('GPUBufferUsage', { STORAGE: 128, UNIFORM: 64, COPY_DST: 8 });
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    try {
      let resolveSpec!: (pipe: unknown) => void;
      let calls = 0;
      const device = {
        features: new Set(['shader-f16']),
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: () => {
          calls++;
          if (calls === 1) return Promise.resolve({ id: 'base' });
          return new Promise((resolve) => {
            resolveSpec = resolve;
          });
        },
        createBuffer: () => ({ destroy: () => {} }),
        createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {}, writeTexture: () => {} },
      } as unknown as GPUDevice;

      const pass = createInscriptionPass() as InscriptionPass;
      const ring = skyPresetById('orbital').spec;
      await pass.init(device, ring);
      expect(pass.usingF16).toBe(true);
      pass.setInscriptions([
        { siteId: 's1', pos: { ts0: 0, s: 6, u: 0, h: 0 }, concepts: ['station'] },
      ]);
      const ctx = {
        device,
        encoder: {
          beginRenderPass: () => ({
            setViewport: () => {},
            setScissorRect: () => {},
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {},
            end: () => {},
          }),
        } as unknown as GPUCommandEncoder,
        colorView: { id: 'c' } as unknown as GPUTextureView,
        depthView: { id: 'd' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), s: 0, u: 0, h: 0 },
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        width: 1280,
        height: 720,
        timeS: 1,
        quality: 'high',
      } as unknown as HifiFrameContext;

      pass.encode(ctx);
      expect(pass.pendingSpecializedPipelineCount).toBe(1);
      const waitP = pass.waitForPendingPipelines();
      resolveSpec({ id: 'spec' });
      await waitP;
      expect(pass.pendingSpecializedPipelineCount).toBe(0);

      // Destroying while a new specialization is pending resolves waitForPendingPipelines() immediately.
      pass.setDecodedConcepts(['station']);
      pass.encode(ctx);
      expect(pass.pendingSpecializedPipelineCount).toBe(1);
      const waitDestroyP = pass.waitForPendingPipelines();
      pass.destroy();
      await waitDestroyP;
      expect(pass.usingF16).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('runs headless without WebGPU globals, falls back from f16 compile error, wraps extreme ts0, handles defaulted Option B & deduplicates static uploads to 0 bytes', async () => {
    for (const src of [INSCRIPTIONS_SHADER_WGSL, INSCRIPTIONS_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\b([a-zA-Z_]\w*(?:\.\w+)?)\s*([=!]=)\s*\1\b/);
      expect(src).not.toMatch(/\bdiscard\s*;/);
      expect(src).toContain('clampInscriptionsHdr(');
    }

    const ring = debugRing();
    const circ = ring.circumferenceM;
    const hugeTs0 = 5 * 2 ** 1018;
    const wrapped = wrapInscriptionAbsS({ ts0: hugeTs0, s: 18 }, circ);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(circ);
    expect(
      safeInscriptionDeltaS({ ts0: hugeTs0, s: 10 }, { ts0: hugeTs0, s: 22 }, circ),
    ).toBeCloseTo(12, 6);

    const cylDefault = {
      ...ring,
      ends: 'caps' as const,
      generator: '  ONEILL-BANDED-V1  ',
      bands: undefined,
    };
    expect(inscriptionOneillBandPairCount(cylDefault)).toBe(3);
    expect(
      isInscriptionInOneillWindow(cylDefault, { ts0: 0, s: circ * (3 / 12), u: 0, h: 4 }),
    ).toBe(true);
    expect(inscriptionOneillBandPairCount({ ...cylDefault, bands: 0 })).toBe(0);
    expect(inscriptionOneillBandPairCount({ ...cylDefault, ends: 'rim' })).toBe(0);

    // Headless init (no GPUShaderStage/GPUBufferUsage/GPUTextureUsage) + f16 compile failure -> f32 fallback.
    vi.unstubAllGlobals();
    let moduleAttempts = 0;
    const writeBuffer = vi.fn();
    const device = {
      features: new Set(['shader-f16']),
      createShaderModule: vi.fn((desc: { code: string }) => {
        moduleAttempts++;
        return { isF16: desc.code.includes('enable f16;') };
      }),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipelineAsync: vi.fn(
        async (desc: { vertex?: { module?: { isF16?: boolean } } }) => {
          if (desc.vertex?.module?.isF16) {
            throw new Error('simulated f16 compile error');
          }
          return { label: 'f32-fallback' };
        },
      ),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createTexture: vi.fn(() => ({ createView: vi.fn(() => ({})), destroy: vi.fn() })),
      createSampler: vi.fn(() => ({})),
      createBindGroup: vi.fn(() => ({})),
      queue: { writeBuffer, writeTexture: vi.fn() },
    } as unknown as GPUDevice;

    const pass = createInscriptionPass() as InscriptionPass;
    await pass.init(device, ring);
    expect(moduleAttempts).toBe(2);
    expect(pass.usingF16).toBe(false);

    pass.setInscriptions([
      { siteId: 's1', pos: { ts0: hugeTs0, s: 18, u: 0, h: 0 }, concepts: ['station'] },
    ]);
    pass.setReducedMotion(true);

    // Missing encoder.beginRenderPass skips strictly before any writeBuffer.
    pass.encode({
      device,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: { id: 'c' } as unknown as GPUTextureView,
      depthView: { id: 'd' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), ts0: hugeTs0, s: 10, u: 0, h: 0 },
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      width: 1280,
      height: 720,
      timeS: 1,
      quality: 'high',
    } as unknown as HifiFrameContext);
    expect(writeBuffer).not.toHaveBeenCalled();

    const validCtx = {
      device,
      encoder: {
        beginRenderPass: () => ({
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {},
        }),
      } as unknown as GPUCommandEncoder,
      colorView: { id: 'c' } as unknown as GPUTextureView,
      depthView: { id: 'd' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), ts0: hugeTs0, s: 10, u: 0, h: 0 },
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      width: 1280,
      height: 720,
      timeS: 1,
      quality: 'high',
    } as unknown as HifiFrameContext;

    pass.encode(validCtx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    const writesAfterFirst = writeBuffer.mock.calls.length;

    // Steady-state second frame uploads 0 bytes (both decal buffer & params buffer deduped).
    pass.encode(validCtx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeBuffer.mock.calls.length).toBe(writesAfterFirst);
    pass.destroy();
  });

  it('keeps glyph SDF mask/bevel/weathering in insf16 with vectorized ordered HDR guards and IEEE binary16/FTZ parity (#736)', () => {
    for (const src of [INSCRIPTIONS_SHADER_WGSL, INSCRIPTIONS_SHADER_F16_WGSL]) {
      expect(src).toContain('let sdf16 = insf16(clamp(sdf, 0.0, 1.0));');
      expect(src).toContain('let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));');
      expect(src).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }

    const quantF16 = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      const ax = Math.abs(x);
      if (ax < 6.103515625e-5) return 0;
      if (ax > 65504) return Math.sign(x) * Number.POSITIVE_INFINITY;
      const exp = Math.floor(Math.log2(ax));
      const scale = 2 ** (10 - exp);
      return Math.round(x * scale) / scale;
    };
    const ss = (e0: number, e1: number, x: number): number => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };

    let maxAlphaDiff = 0;
    for (let i = 0; i <= 60; i++) {
      const sdf = 0.32 + (i / 60) * 0.68;
      const g32 = ss(0.46, 0.56, sdf);
      const b32 = ss(0.32, 0.5, sdf) * (1 - g32 * 0.65);
      const a32 = Math.min(1, Math.max(0, b32 * 0.68 + g32 * 0.94));

      const s16 = quantF16(sdf);
      const g16 = quantF16(ss(quantF16(0.46), quantF16(0.56), s16));
      const b16 = quantF16(
        quantF16(ss(quantF16(0.32), quantF16(0.5), s16)) *
          quantF16(1 - quantF16(g16 * quantF16(0.65))),
      );
      const a16 = Math.min(
        1,
        quantF16(quantF16(b16 * quantF16(0.68)) + quantF16(g16 * quantF16(0.94))),
      );
      expect(Number.isFinite(a16)).toBe(true);
      maxAlphaDiff = Math.max(maxAlphaDiff, Math.abs(a16 - a32));
    }
    expect(maxAlphaDiff).toBeLessThan(0.005);
  });

  it('coalesces into read-only-depth sharedColorPass, rejects writable/depthless shared passes, and frustum-culls off-screen OBBs (#6014)', async () => {
    const ring = skyPresetById('orbital').spec;
    const frustum = createInscriptionFrustum();
    const scratch = createInscriptionPackScratch(MAX_VISIBLE_INSCRIPTIONS);
    const cam = { ts0: 0, s: 100, u: 0, h: 2 };
    updateInscriptionFrustum(0, 0, 1.1, 16 / 9, frustum);

    const items = [
      { siteId: 'ahead', pos: { ts0: 0, s: 112, u: 0, h: 2 }, concepts: ['station'] as const },
      { siteId: 'behind', pos: { ts0: 0, s: 88, u: 0, h: 2 }, concepts: ['depth'] as const },
      { siteId: 'far-right', pos: { ts0: 0, s: 105, u: 45, h: 2 }, concepts: ['water'] as const },
      { siteId: 'far-up', pos: { ts0: 0, s: 105, u: 0, h: 45 }, concepts: ['sun'] as const },
      {
        siteId: 'straddle-near',
        pos: { ts0: 0, s: 99.6, u: 0, h: 2 },
        concepts: ['rim', 'gate'] as const,
        glyphSizeM: 1.4,
      },
    ];
    const culledCount = packVisibleInscriptionsInto(
      items,
      cam,
      ring.circumferenceM,
      new Set<string>(),
      scratch,
      1,
      180,
      ring,
      frustum,
    );
    // Keeps ahead + near-plane straddling OBB; drops behind, far-right, and far-up.
    expect(culledCount).toBe(2);
    expect(scratch.instanceData[0]).toBeCloseTo(12, 4);
    expect(scratch.instanceData[INSCRIPTION_INSTANCE_FLOATS]).toBeCloseTo(-0.4, 4);

    // Turning 180 deg switches visibility to 'behind' (plus straddling OBB).
    updateInscriptionFrustum(Math.PI, 0, 1.1, 16 / 9, frustum);
    const turnedCount = packVisibleInscriptionsInto(
      items,
      cam,
      ring.circumferenceM,
      new Set<string>(),
      scratch,
      1,
      180,
      ring,
      frustum,
    );
    expect(turnedCount).toBe(2);
    expect(scratch.instanceData[0]).toBeCloseTo(-12, 4);

    const sharedCalls: string[] = [];
    const writeBuffer = vi.fn();
    let beginPassCount = 0;
    const device = {
      features: { has: () => true },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
      createSampler: () => ({}),
      createBindGroup: () => ({}),
      queue: { writeBuffer, writeTexture: () => {} },
    } as unknown as GPUDevice;

    const pass = createInscriptionPass() as InscriptionPass;
    await pass.init(device, ring);
    pass.setInscriptions([
      { siteId: 'in-view', pos: { ts0: 0, s: 112, u: 0, h: 2 }, concepts: ['station'] },
    ]);

    const sharedEncoder = {
      setViewport: (...a: number[]) => sharedCalls.push(`vp:${a.join(',')}`),
      setScissorRect: (...a: number[]) => sharedCalls.push(`sc:${a.join(',')}`),
      setPipeline: () => sharedCalls.push('pipe'),
      setBindGroup: () => sharedCalls.push('bg'),
      draw: (v: number, i: number) => sharedCalls.push(`draw:${v}x${i}`),
    } as unknown as GPURenderPassEncoder;

    // 1. Coalesces into read-only-depth sharedColorPass even with standalone encoder/colorView omitted.
    pass.encode({
      device,
      encoder: undefined as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: { id: 'd' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), s: 100, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1.1 },
      origin: { absS: 0, u: 0, h: 2 },
      ring,
      width: 1280,
      height: 720,
      timeS: 1,
      quality: 'high',
      targets: { internalWidth: 960, internalHeight: 540, views: {} },
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(sharedCalls).toEqual([
      'vp:0,0,960,540,0,1',
      'sc:0,0,960,540',
      'pipe',
      'bg',
      'draw:36x1',
    ]);

    // 2. Rejects writable-depth (hasReadOnlyDepth false/omitted) & depthless sharedColorPass, falling back to standalone pass.
    const standaloneEncoder = {
      beginRenderPass: () => {
        beginPassCount++;
        return {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {},
        } as unknown as GPURenderPassEncoder;
      },
    } as unknown as GPUCommandEncoder;
    for (const badShared of [
      { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: false },
      { encoder: sharedEncoder, hasDepth: false, hasReadOnlyDepth: true },
    ]) {
      pass.encode({
        device,
        encoder: standaloneEncoder,
        colorView: { id: 'c' } as unknown as GPUTextureView,
        depthView: { id: 'd' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), s: 100, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1.1 },
        origin: { absS: 0, u: 0, h: 2 },
        ring,
        width: 1280,
        height: 720,
        timeS: 1,
        quality: 'high',
        sharedColorPass: badShared,
      } as unknown as HifiFrameContext);
      expect(pass.lastCoalesced).toBe(false);
    }
    expect(beginPassCount).toBe(2);

    // 3. When all plaques are outside view frustum, encode skips writeBuffer and draws cleanly.
    const writesBeforeCull = writeBuffer.mock.calls.length;
    pass.encode({
      device,
      encoder: standaloneEncoder,
      colorView: { id: 'c' } as unknown as GPUTextureView,
      depthView: { id: 'd' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), s: 100, u: 0, h: 2, yaw: Math.PI, pitch: 0, fovRad: 1.1 },
      origin: { absS: 0, u: 0, h: 2 },
      ring,
      width: 1280,
      height: 720,
      timeS: 1,
      quality: 'high',
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastVisibleCount).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.lastCoalesced).toBe(false);
    expect(writeBuffer.mock.calls.length).toBe(writesBeforeCull);
    pass.destroy();
  });
});
