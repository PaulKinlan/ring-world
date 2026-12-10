import { emptyViewState, type FrameContext } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { DEFAULT_TERRAIN_MATERIALS } from '../terrain/materials.ts';
import groundcoverWgsl from './groundcover.wgsl?raw';
import {
  buildGroundCoverPrepassShaderWgsl,
  buildGroundCoverRockPrepassShaderWgsl,
  buildGroundCoverRockShaderWgsl,
  buildGroundCoverScatterShaderWgsl,
  buildGroundCoverShaderWgsl,
  GROUNDCOVER_HDR_CAP,
  GROUNDCOVER_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_PREPASS_SHADER_WGSL,
  GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL,
  GROUNDCOVER_ROCK_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_SHADER_WGSL,
  GROUNDCOVER_SCATTER_SHADER_F16_WGSL,
  GROUNDCOVER_SCATTER_SHADER_WGSL,
  GROUNDCOVER_SHADER_F16_WGSL,
  GROUNDCOVER_SHADER_WGSL,
  GroundCoverPass,
} from './pass.ts';
import rockWgsl from './rock.wgsl?raw';
import scatterWgsl from './scatter.wgsl?raw';
import type { GroundCoverTerrainSource } from './terrain-source.ts';

describe('GroundCoverPass non-finite timeS, view, and viewport guards (#977)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('guards non-finite timeS against poisoning wind uniforms and skips non-finite cam.h cleanly', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      COPY_DST: 8,
      COPY_SRC: 4,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 4,
      COPY_DST: 2,
    });

    const writtenParams: Float32Array[] = [];
    let computeDispatches = 0;
    let renderDraws = 0;
    const paramsBufTag = { destroy() {}, tag: 'params' };

    const device = {
      features: new Set<string>(),
      limits: { maxTextureArrayLayers: 64 },
      createBuffer(desc: GPUBufferDescriptor) {
        if (desc.label === 'groundcover params') return paramsBufTag;
        return { destroy() {} };
      },
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipelineAsync: async () => ({}),
      createRenderPipelineAsync: async () => ({}),
      queue: {
        writeBuffer(buf: unknown, _offset: number, data: ArrayBufferLike | ArrayBufferView) {
          if (buf === paramsBufTag) {
            const bytes = ArrayBuffer.isView(data)
              ? new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
              : new Float32Array(data);
            writtenParams.push(new Float32Array(bytes));
          }
        },
        writeTexture() {},
      },
    } as unknown as GPUDevice;

    const fakeSource: GroundCoverTerrainSource = {
      ringKey: 'test',
      heightView: {} as GPUTextureView,
      slopeView: {} as GPUTextureView,
      materialView: {} as GPUTextureView,
      generation: 1,
      lookupSlot: () =>
        ({
          layer: 0,
          minH: -2,
          maxH: 20,
          centerH: 0,
          occupied: true,
        }) as unknown as ReturnType<GroundCoverTerrainSource['lookupSlot']>,
    };

    const ring = debugRing();
    const pass = new GroundCoverPass({ terrainSource: fakeSource });
    await pass.init(device, ring);

    const makeCtx = (overrides: Partial<FrameContext> = {}): FrameContext =>
      ({
        device,
        encoder: {
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {
              computeDispatches++;
            },
            end() {},
          }),
          beginRenderPass: () => ({
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            setIndexBuffer() {},
            drawIndexedIndirect() {
              renderDraws++;
            },
            end() {},
          }),
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), h: 2 },
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 10,
        quality: 'low',
        width: 640,
        height: 360,
        ...overrides,
      }) as FrameContext;

    // 1. Frame with non-finite cam.h skips compute and render passes cleanly.
    pass.encode(makeCtx({ view: { ...emptyViewState(), h: Number.NaN } }));
    expect(computeDispatches).toBe(0);
    expect(renderDraws).toBe(0);

    // 2. Valid frame followed by non-finite timeS + non-finite yaw/width/height uploads strictly finite uniforms.
    pass.encode(makeCtx({ timeS: 12.5 }));
    pass.encode(
      makeCtx({
        timeS: Number.NaN,
        width: Number.NaN,
        height: Number.POSITIVE_INFINITY,
        view: { ...emptyViewState(), h: 2, yaw: Number.NaN },
      }),
    );
    pass.encode(makeCtx({ timeS: 13.0 }));
    expect(computeDispatches).toBe(3);
    expect(renderDraws).toBe(6); // 3 frames x (grass clumps + procedural rocks)
    expect(writtenParams).toHaveLength(3);
    for (const buf of writtenParams) {
      // Check worldParams (12..15), camFwd (16..19), wind (316..319), prevWind (320..323), windOrigin (324..327).
      for (const idx of [
        12, 13, 14, 15, 16, 17, 18, 19, 316, 317, 318, 319, 320, 321, 322, 323, 324, 325,
      ]) {
        expect(Number.isFinite(buf[idx]), `params[${idx}] must be finite`).toBe(true);
      }
    }

    pass.destroy();
  });

  it('coalesces into sharedColorPass when prepassRan reused and falls back cleanly otherwise (#1202)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      COPY_DST: 8,
      COPY_SRC: 4,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 4,
      COPY_DST: 2,
    });

    const device = {
      features: new Set<string>(),
      limits: { maxTextureArrayLayers: 64 },
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipelineAsync: async () => ({}),
      createRenderPipelineAsync: async () => ({}),
      queue: { writeBuffer() {}, writeTexture() {} },
    } as unknown as GPUDevice;

    const fakeSource: GroundCoverTerrainSource = {
      ringKey: 'test',
      heightView: {} as GPUTextureView,
      slopeView: {} as GPUTextureView,
      materialView: {} as GPUTextureView,
      generation: 1,
      lookupSlot: () =>
        ({
          layer: 0,
          minH: -2,
          maxH: 20,
          centerH: 0,
          occupied: true,
        }) as unknown as ReturnType<GroundCoverTerrainSource['lookupSlot']>,
    };

    const ring = debugRing();
    const pass = new GroundCoverPass({ terrainSource: fakeSource });
    await pass.init(device, ring);

    const sharedCalls: string[] = [];
    const sharedEncoder = {
      setViewport(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`vp:${x},${y},${w},${h}`);
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        sharedCalls.push(`sc:${x},${y},${w},${h}`);
      },
      setPipeline() {
        sharedCalls.push('pipe');
      },
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexedIndirect() {
        sharedCalls.push('draw');
      },
      end() {
        sharedCalls.push('end');
      },
    } as unknown as GPURenderPassEncoder;

    const openedDescs: GPURenderPassDescriptor[] = [];
    let standaloneEnds = 0;
    let throwOnDraw = false;

    const makeCtx = (overrides: Partial<HifiFrameContext> = {}): HifiFrameContext =>
      ({
        device,
        encoder: {
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            openedDescs.push(desc);
            return {
              setPipeline() {},
              setBindGroup() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexedIndirect() {
                if (throwOnDraw) throw new Error('simulated groundcover draw throw');
              },
              end() {
                standaloneEnds++;
              },
            };
          },
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), h: 2 },
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 10,
        quality: 'high',
        width: 1440,
        height: 900,
        ...overrides,
      }) as HifiFrameContext;

    // 1. Reused prepass + depth-attached sharedColorPass coalesces grass & rocks with 0 beginRenderPass calls.
    const hifiCtx = makeCtx({
      frameSeq: 7,
      prepassRan: true,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
    });
    pass.preparePrepass(hifiCtx);
    expect(pass.hasPrepassWork).toBe(true);
    pass.encode(hifiCtx);
    expect(openedDescs).toHaveLength(0);
    expect(sharedCalls[0]).toBe('vp:0,0,1440,900');
    expect(sharedCalls[1]).toBe('sc:0,0,1440,900');
    expect(sharedCalls.filter((c) => c === 'draw')).toHaveLength(2);
    expect(sharedCalls).not.toContain('end');

    // 1b. Under 2x TAA dynres (1440x900 output / 720x450 internal) -> viewport/scissor use internal targets (#1354).
    sharedCalls.length = 0;
    const dynresCtx = makeCtx({
      frameSeq: 17,
      prepassRan: true,
      targets: {
        internalWidth: 720,
        internalHeight: 450,
        outputWidth: 1440,
        outputHeight: 900,
        views: {},
      } as unknown as HifiFrameContext['targets'],
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
    });
    pass.preparePrepass(dynresCtx);
    pass.encode(dynresCtx);
    expect(openedDescs).toHaveLength(0);
    expect(sharedCalls[0]).toBe('vp:0,0,720,450');
    expect(sharedCalls[1]).toBe('sc:0,0,720,450');

    // 2. Without preparePrepass (`reused === false`), compute scatter ran on `ctx.encoder`,
    //    so encode must open a standalone depthReadOnly pass even if sharedColorPass was set.
    pass.encode(
      makeCtx({
        frameSeq: 8,
        prepassRan: true,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      }),
    );
    expect(openedDescs).toHaveLength(1);
    expect(openedDescs[0]?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(standaloneEnds).toBe(1);

    // 3. Reused prepass with depthless sharedColorPass falls back to standalone depthReadOnly pass
    //    and closes it via try/finally even if drawing throws.
    const depthlessCtx = makeCtx({
      frameSeq: 9,
      prepassRan: true,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
    });
    pass.preparePrepass(depthlessCtx);
    throwOnDraw = true;
    expect(() => pass.encode(depthlessCtx)).toThrow(/simulated groundcover draw throw/);
    expect(openedDescs).toHaveLength(2);
    expect(standaloneEnds).toBe(2);
    const desc2 = openedDescs[1] as GPURenderPassDescriptor;
    expect(Array.from(desc2.colorAttachments)[0]?.view).toBeUndefined();
    expect(desc2.depthStencilAttachment?.view).toBeUndefined();

    // 4. beginRenderPass throwing must still clear transient attachment views in finally (#1488).
    throwOnDraw = false;
    let capturedThrowDesc: GPURenderPassDescriptor | undefined;
    const throwBeginCtx = makeCtx({
      frameSeq: 10,
      prepassRan: false,
      encoder: {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          capturedThrowDesc = desc;
          throw new Error('simulated beginRenderPass throw');
        },
      } as unknown as GPUCommandEncoder,
    });
    expect(() => pass.encode(throwBeginCtx)).toThrow(/simulated beginRenderPass throw/);
    expect(Array.from(capturedThrowDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(capturedThrowDesc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('guards solar-opposition normalize NaNs and internalSize fallback in grass & rock WGSL (#1488)', () => {
    expect(groundcoverWgsl).toContain('vLen2 > 1e-8');
    expect(groundcoverWgsl).toContain('nLen2 > 1e-8');
    expect(groundcoverWgsl).toContain('sunLen2 > 1e-8');
    expect(groundcoverWgsl).toContain('hvLen2 > 1e-8');
    expect(rockWgsl).toContain('vLen2 > 1e-8');
    expect(rockWgsl).toContain('nLen2 > 1e-8');
    expect(rockWgsl).toContain('sunLen2 > 1e-8');
    expect(rockWgsl).toContain('hvLen2 > 1e-8');
    expect(rockWgsl).toContain('frame.viewport.zw');
    expect(rockWgsl).toContain('frame.internalSize.zw');
  });

  it('builds slim prepass WGSL without lighting deps and uses workgroup-batched scatter atomics (#736)', () => {
    const prepassWgsl = buildGroundCoverPrepassShaderWgsl();
    expect(prepassWgsl).toContain('fn vsPrepass');
    expect(prepassWgsl).toContain('fn fsPrepass');
    expect(prepassWgsl).not.toContain('fn ambientAt(');
    expect(prepassWgsl).not.toContain('fn shadowAt(');
    expect(prepassWgsl).not.toContain('fn shadeFoliage(');

    const rockPrepassWgsl = buildGroundCoverRockPrepassShaderWgsl();
    expect(rockPrepassWgsl).toContain('fn vsRockPrepass');
    expect(rockPrepassWgsl).toContain('fn fsRockPrepass');
    expect(rockPrepassWgsl).not.toContain('fn ambientAt(');
    expect(rockPrepassWgsl).not.toContain('fn shadowAt(');

    const litWgsl = buildGroundCoverShaderWgsl();
    expect(litWgsl).toContain('shadeFoliage');
    expect(litWgsl).not.toContain('fn vsPrepass');

    const rockLitWgsl = buildGroundCoverRockShaderWgsl();
    expect(rockLitWgsl).toContain('fn fsRock');
    expect(rockLitWgsl).not.toContain('fn vsRockPrepass');

    // Workgroup-batched clump scatter atomics keep barriers outside evalScatterCell early returns.
    expect(scatterWgsl).toContain('var<workgroup> wgClumpCount: atomic<u32>;');
    expect(scatterWgsl).toContain('fn evalScatterCell(');
    expect(scatterWgsl).toContain('@builtin(workgroup_id) wgid: vec3<u32>');
  });

  it('culls rocks and clumps outside the pitched view frustum in scatter (#736)', () => {
    expect(scatterWgsl).toContain(
      'fn sphereOutsideView(toRoot: vec2<f32>, groundH: f32, dh: f32, radiusM: f32) -> bool',
    );
    // Rocks are tested with a bound of their shell, clumps with a bound of the whole tuft.
    expect(scatterWgsl).toContain('!sphereOutsideView(toRoot, groundH, dh, radiusM * 1.6 + 0.25)');
    expect(scatterWgsl).toContain(
      'sphereOutsideView(toRoot, groundH, dh, 1.6 + 2.0 * cellHeightM)',
    );
    // Behind-camera plane plus the four side planes; no far plane under reversed-Z infinite.
    const planes =
      scatterWgsl.match(/clip\.w [+-]? ?(?:clip\.[xy] )?< -radiusM \* length\(/g) ?? [];
    expect(planes).toHaveLength(5);
    // Degenerate (zero) view matrices never cull.
    expect(scatterWgsl).toContain('if (dot(row3, row3) < 0.5) {');
  });

  it('specialises shadeFoliage for blades in the lit shader, in step with foliage.wgsl (#736)', () => {
    const litWgsl = buildGroundCoverShaderWgsl();
    const begin = litWgsl.indexOf('// @gc-foliage-begin');
    const end = litWgsl.indexOf('// @gc-foliage-end');
    expect(begin).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(begin);
    const block = litWgsl.slice(begin, end);
    expect(litWgsl).not.toContain('= shadeFoliage(');
    expect(block).toContain('let fSun = max(sunCol * sunVis, vec3<f32>(0.0));');
    expect(block).toContain('const F_TRANS: f32 = 1.0 - 0.35;');
    expect(block).toContain('foliageTransmissionTint(fAlb)');
    expect(block).toContain('fN = foliageSafeNormalize(N - 1.4 * curNdotV * V, -N);');
    expect(block).toContain('inverseSqrt(1.1225 + 0.7 * fNdotL)');
    expect(block).toContain('(fSun * fVis * (2.2 * FOLIAGE_INV_PI))');

    // The specialisation copies these terms from shadeFoliage: if foliage.wgsl changes them,
    // update the @gc-foliage block in pass.ts to match.
    const fnStart = litWgsl.indexOf('fn shadeFoliage(');
    expect(fnStart).toBeGreaterThan(0);
    const shadeFoliageSrc = litWgsl.slice(fnStart, litWgsl.indexOf('\n}\n', fnStart));
    for (const term of [
      'let wrapDiffuse = max(ndotl + 0.48, 0.0) * (1.0 / 1.48);',
      'let wrapLift = max(wrapDiffuse - clampNdotl, 0.0) * (0.58 * trans);',
      'let vNegDotB = -(vDotL + 0.35 * curNdotv);',
      'let vDotBack = min(vNegDotB * inverseSqrt(max(1.1225 + 0.7 * ndotl, 1e-10)), 1.0);',
      'backTerm = vDotBack * (vDotBack * vDotBack * 1.45 + sqrt(vDotBack) * 0.22);',
      'let revWrap = max(0.40 - ndotl, 0.0) * (1.0 / 1.40);',
      'let transAmount = trans * (0.45 + 0.55 * trans);',
      'let scatter = transColor * ((backTerm + revWrap * 0.34) * transAmount);',
      'if (ndotl > -0.08) {',
      'let sheenMask = smoothstep(-0.08, 0.28, ndotl) * (0.35 + 0.65 * fresnel);',
      'sheen = h16 * 0.08 * trans * sheenMask;',
      // foliage.wgsl wraps this sum in foliageSafeNonNeg3 (#4414); the terms are unchanged.
      '(safeAlb * wrapLift + scatter + vec3<f32>(sheen)) * (safeSun * (vis * (2.2 * FOLIAGE_INV_PI)))',
    ]) {
      expect(shadeFoliageSrc).toContain(term);
    }
  });

  it('uses branchless sincSafe, invR curvature, and pre-folded prepass motion/normal fast-paths (#736)', () => {
    // Groundcover clumps live within 95 m on R >= 1000 m (|theta| < 0.1); 4th-order Taylor matches sin(x)/x.
    for (let i = 1; i <= 100; i++) {
      const x = (i / 100) * 0.1;
      const x2 = x * x;
      const poly = 1.0 - x2 * (1.0 / 6.0 - x2 * (1.0 / 120.0));
      expect(Math.abs(poly - Math.sin(x) / x)).toBeLessThan(1e-7);
    }

    expect(groundcoverWgsl).not.toContain('return sin(x) / x;');
    expect(groundcoverWgsl).toContain('0.92 + 0.08 * fade');
    expect(groundcoverWgsl).toContain('let invR = 1.0 / max(1000.0, frame.ring.x);');

    const prepassWgsl = buildGroundCoverPrepassShaderWgsl();
    expect(prepassWgsl).toContain('prevUvW: vec3<f32>');
    expect(prepassWgsl).toContain('fn gcWindDispDual(');
    expect(prepassWgsl).not.toContain('= windBladeDisplacementFromSample(');
    expect(prepassWgsl).toContain('let invR = 1.0 / max(1000.0, frame.ring.x);');
    expect(prepassWgsl).toContain(
      'let octP = N.xy * (gcf16(0.5) / max(abs(N.x) + abs(N.y) + N.z, gcf16(1e-4))) + gcf16(0.5);',
    );
    expect(prepassWgsl).not.toContain('octEncode(N)');
    expect(GROUNDCOVER_PREPASS_SHADER_WGSL).not.toContain('enable f16;');
    expect(GROUNDCOVER_PREPASS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(GROUNDCOVER_PREPASS_SHADER_F16_WGSL).toContain('alias gcf16 = f16;');
    expect(GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL).not.toContain('enable f16;');
    expect(GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL).toContain('fn rockOctEncodeH(');
    expect(GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL).toContain('prevUvW: vec3<f32>');
  });

  it('packs near-field (< 25 m) micro-dressing shaders and freezes motion under reducedMotion', async () => {
    // 1. WGSL invariants: shoreline reeds/pebbles, mossy stones/forest litter, warm-daylight pollen.
    expect(scatterWgsl).toContain('const MICRO_MAX_RANGE_M: f32 = 25.0;');
    expect(scatterWgsl).toContain('const MICRO_KIND_REED: u32 = 1u;');
    expect(scatterWgsl).toContain('const MICRO_KIND_LITTER: u32 = 2u;');
    expect(scatterWgsl).toContain('const MICRO_KIND_POLLEN: u32 = 3u;');
    expect(scatterWgsl).toContain('isShorePebble');
    expect(scatterWgsl).toContain('isMossyStone');

    const litWgsl = buildGroundCoverShaderWgsl();
    const prepassWgsl = buildGroundCoverPrepassShaderWgsl();
    for (const shader of [litWgsl, prepassWgsl]) {
      expect(shader).toContain('let isReed = microKind == 1u;');
      expect(shader).toContain('let isLitter = microKind == 2u;');
      expect(shader).toContain('let isPollen = microKind == 3u;');
      expect(shader).toContain('let motionScale = params.windOrigin.z;');
      expect(shader).toContain('let driftT = params.windOrigin.w * motionScale;');
    }
    expect(litWgsl).toContain('if (ao < 0.0)');
    expect(rockWgsl).toContain('let nearDetail = 1.0 - smoothstep(14.0, 25.0, distM);');
    expect(rockWgsl).toContain('let mossMottle =');
    expect(rockWgsl).toContain('let wetPebbleMask =');

    // 2. Uniform packing: reducedMotion zeroes windStrength, dt, motionScale, and microTimeS.
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      COPY_DST: 8,
      COPY_SRC: 4,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });

    const writtenParams: Float32Array[] = [];
    const paramsBufTag = { destroy() {}, tag: 'params' };
    const device = {
      features: new Set<string>(),
      limits: { maxTextureArrayLayers: 64 },
      createBuffer(desc: GPUBufferDescriptor) {
        if (desc.label === 'groundcover params') return paramsBufTag;
        return { destroy() {} };
      },
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipelineAsync: async () => ({}),
      createRenderPipelineAsync: async () => ({}),
      queue: {
        writeBuffer(buf: unknown, _offset: number, data: ArrayBufferLike | ArrayBufferView) {
          if (buf === paramsBufTag) {
            const bytes = ArrayBuffer.isView(data)
              ? new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
              : new Float32Array(data);
            writtenParams.push(new Float32Array(bytes));
          }
        },
        writeTexture() {},
      },
    } as unknown as GPUDevice;

    const fakeSource: GroundCoverTerrainSource = {
      ringKey: 'test',
      heightView: {} as GPUTextureView,
      slopeView: {} as GPUTextureView,
      materialView: {} as GPUTextureView,
      generation: 1,
      lookupSlot: () =>
        ({
          layer: 0,
          minH: -2,
          maxH: 20,
          centerH: 0,
          occupied: true,
        }) as unknown as ReturnType<GroundCoverTerrainSource['lookupSlot']>,
    };

    const ring = debugRing();
    const pass = new GroundCoverPass({ terrainSource: fakeSource, reducedMotion: false });
    expect(pass.reducedMotion).toBe(false);
    await pass.init(device, ring);

    const makeCtx = (timeS: number): FrameContext =>
      ({
        device,
        encoder: {
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          beginRenderPass: () => ({
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            setIndexBuffer() {},
            drawIndexedIndirect() {},
            end() {},
          }),
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), h: 2 },
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS,
        quality: 'high',
        width: 640,
        height: 360,
      }) as FrameContext;

    pass.encode(makeCtx(12.5));
    const active = writtenParams[0] as Float32Array;
    expect(active[13]).toBeCloseTo(1.0, 5); // windStrength
    expect(active[326]).toBe(1); // motionScale
    expect(active[327]).toBeCloseTo(12.5, 4); // microTimeS

    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.encode(makeCtx(25.0));
    const frozen = writtenParams[1] as Float32Array;
    expect(frozen[13]).toBe(0); // windStrength frozen
    expect(frozen[15]).toBe(0); // dt frozen
    expect(frozen[326]).toBe(0); // motionScale frozen
    expect(frozen[327]).toBe(0); // microTimeS frozen
    expect(frozen[328]).toBe(0); // open ring -> oneillWindow.bandPairs = 0

    // Advancing timeS under reducedMotion keeps wind & prevWind phase bytes bit-identical (0-byte diff).
    pass.encode(makeCtx(85.0));
    const frozenLater = writtenParams[2] as Float32Array;
    for (const idx of [316, 317, 318, 320, 321, 322]) {
      expect(frozenLater[idx]).toBe(frozen[idx]);
    }

    // On O'Neill Option B (Island Three Banded, C = 20,480 m, bands = 6):
    // 1. Standing strictly inside Window Strip 1 (s = 4,480 m, > 90 m from boundary) skips compute dispatch!
    const bandedRing = {
      ...ring,
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const countBeforeSkip = writtenParams.length;
    pass.encode({
      ...makeCtx(30.0),
      ring: bandedRing,
      origin: { absS: 70 * 64, u: 0 },
      view: { ...emptyViewState(), ts0: 70, s: 0, h: 2 },
    } as FrameContext);
    expect(writtenParams.length).toBe(countBeforeSkip);
    expect(pass.stats.drawnCells).toBe(0);

    // 2. Standing near the p = 0.5 boundary (ts0 = 53, s = 21.33 m) dispatches & packs oneillWindow!
    pass.encode({
      ...makeCtx(31.0),
      ring: bandedRing,
      origin: { absS: 53 * 64, u: 0 },
      view: { ...emptyViewState(), ts0: 53, s: 21.3333, h: 2 },
    } as FrameContext);
    expect(writtenParams.length).toBe(countBeforeSkip + 1);
    const bandedParams = writtenParams.at(-1) as Float32Array;
    expect(bandedParams[328]).toBeCloseTo(3, 5);
    expect(bandedParams[329]).toBeCloseTo(3 / 20_480, 7);
    expect(bandedParams[330]).toBeCloseTo(0.5, 4);

    pass.destroy();
  });

  it('selects shader-f16 grass & rock pipelines when supported, enforces power-free tipRim + HDR cap, and applies scaled standalone viewport + throw-safe view cleanup', async () => {
    expect(GROUNDCOVER_HDR_CAP).toBe(3.2);
    const f32Grass = buildGroundCoverShaderWgsl(false);
    const f32Rock = buildGroundCoverRockShaderWgsl(false);
    for (const f16Wgsl of [GROUNDCOVER_SHADER_F16_WGSL, GROUNDCOVER_ROCK_SHADER_F16_WGSL]) {
      expect(f16Wgsl.startsWith('enable f16;\n')).toBe(true);
      expect(f16Wgsl).toContain('alias gcf16 = f16;');
      expect(f16Wgsl).toContain('alias gcvec3 = vec3<f16>;');
    }
    for (const f32Wgsl of [f32Grass, f32Rock]) {
      expect(f32Wgsl).not.toContain('enable f16;');
      expect(f32Wgsl).toContain('alias gcf16 = f32;');
      expect(f32Wgsl).toContain('alias gcvec3 = vec3<f32>;');
    }
    for (const grassWgsl of [f32Grass, GROUNDCOVER_SHADER_F16_WGSL]) {
      expect(grassWgsl).toContain('fn gcHdrClamp(');
      expect(grassWgsl).toContain('tipRim');
      expect(grassWgsl).toContain('sunWarmth');
      expect(grassWgsl).not.toMatch(/\bpow\s*\(/);
      expect(grassWgsl).not.toMatch(/\b(?:dpdx|dpdy|fwidth)\s*\(/);
    }
    for (const rWgsl of [f32Rock, GROUNDCOVER_ROCK_SHADER_F16_WGSL]) {
      expect(rWgsl).toContain('fn rockHdrClamp(');
      expect(rWgsl).toContain('sunWarmth');
      expect(rWgsl).not.toMatch(/\bpow\s*\(/);
      expect(rWgsl).not.toMatch(/\b(?:dpdx|dpdy|fwidth)\s*\(/);
    }

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      COPY_DST: 8,
      COPY_SRC: 4,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });

    const createdModules: Array<{ label?: string; code: string }> = [];
    const device = {
      features: new Set<string>(['shader-f16']),
      limits: { maxTextureArrayLayers: 64 },
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        createdModules.push({ label: desc.label, code: desc.code });
        return {};
      },
      createComputePipelineAsync: async () => ({}),
      createRenderPipelineAsync: async () => ({}),
      queue: { writeBuffer() {}, writeTexture() {} },
    } as unknown as GPUDevice;

    const fakeSource: GroundCoverTerrainSource = {
      ringKey: 'test',
      heightView: {} as GPUTextureView,
      slopeView: {} as GPUTextureView,
      materialView: {} as GPUTextureView,
      generation: 1,
      lookupSlot: () =>
        ({
          layer: 0,
          minH: -2,
          maxH: 20,
          centerH: 0,
          occupied: true,
        }) as unknown as ReturnType<GroundCoverTerrainSource['lookupSlot']>,
    };

    const ring = debugRing();
    const pass = new GroundCoverPass({ terrainSource: fakeSource });
    expect(pass.usingF16).toBe(false);
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(true);
    expect(
      createdModules.some(
        (m) => m.label === 'groundcover render.f16' && m.code === GROUNDCOVER_SHADER_F16_WGSL,
      ),
    ).toBe(true);
    expect(
      createdModules.some(
        (m) =>
          m.label === 'groundcover rock render.f16' && m.code === GROUNDCOVER_ROCK_SHADER_F16_WGSL,
      ),
    ).toBe(true);

    const standaloneCalls: string[] = [];
    const openedDescs: GPURenderPassDescriptor[] = [];
    let throwOnEnd = false;
    const makeCtx = (): HifiFrameContext =>
      ({
        device,
        encoder: {
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            openedDescs.push(desc);
            return {
              setViewport(x: number, y: number, w: number, h: number) {
                standaloneCalls.push(`vp:${x},${y},${w},${h}`);
              },
              setScissorRect(x: number, y: number, w: number, h: number) {
                standaloneCalls.push(`sc:${x},${y},${w},${h}`);
              },
              setPipeline() {},
              setBindGroup() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexedIndirect() {},
              end() {
                if (throwOnEnd) throw new Error('simulated standalone end throw');
              },
            };
          },
        } as unknown as GPUCommandEncoder,
        colorView: { id: 1 } as unknown as GPUTextureView,
        depthView: { id: 2 } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), h: 2 },
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 10,
        quality: 'high',
        width: 1920,
        height: 1080,
        targets: {
          internalWidth: 960,
          internalHeight: 540,
        } as unknown as HifiFrameContext['targets'],
      }) as HifiFrameContext;

    pass.encode(makeCtx());
    expect(standaloneCalls[0]).toBe('vp:0,0,960,540');
    expect(standaloneCalls[1]).toBe('sc:0,0,960,540');

    // Even if rpass.end() throws, nested try/finally still clears attachment views.
    throwOnEnd = true;
    expect(() => pass.encode(makeCtx())).toThrow(/simulated standalone end throw/);
    const thrownDesc = openedDescs.at(-1);
    const colorAtts = Array.from(thrownDesc?.colorAttachments ?? []);
    expect(colorAtts[0]?.view).toBeUndefined();
    expect(thrownDesc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('guards f16 sunCol overflow, NaN/Inf HDR clamps, safe numeric WebGPU bitflags, and waitForPendingPipelines()', async () => {
    for (const wgsl of [
      GROUNDCOVER_SHADER_WGSL,
      GROUNDCOVER_SHADER_F16_WGSL,
      GROUNDCOVER_ROCK_SHADER_WGSL,
      GROUNDCOVER_ROCK_SHADER_F16_WGSL,
    ]) {
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).toContain('(rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20))');
      expect(wgsl).toContain('(rawSun >= vec3<f32>(0.0)) & (rawSun <= vec3<f32>(1e12))');
      expect(wgsl).toContain('gcvec3(min(sunCol, vec3<f32>(16.0)))');
    }
    expect(groundcoverWgsl).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    expect(rockWgsl).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    expect(scatterWgsl).toContain('rawSunVis >= 0.0 && rawSunVis <= 1.0');

    // Track pendingSpecializedPipelineCount cleanly across async init() + waitForPendingPipelines().
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
    let releaseCompute: () => void = () => {};
    const device = {
      features: new Set<string>(['shader-f16']),
      queue: { writeBuffer() {}, writeTexture() {} },
      createSampler: () => ({}),
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipelineAsync: () =>
        new Promise((resolve) => {
          releaseCompute = () => resolve({});
        }),
      createRenderPipelineAsync: async () => ({}),
    } as unknown as GPUDevice;

    const pass = new GroundCoverPass();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    const initP = pass.init(device, debugRing());
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    const waitP = pass.waitForPendingPipelines();
    releaseCompute();
    await Promise.all([initP, waitP]);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    pass.destroy();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastParamsUploadedBytes).toBe(0);
  });

  it('falls back from shader-f16 to f32 on compile failure and deduplicates bit-exact params uploads on steady-state frames', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
    const shaderLabels: string[] = [];
    let paramsWrites = 0;
    const device = {
      features: new Set<string>(['shader-f16']),
      queue: {
        writeBuffer(buf: unknown) {
          if ((buf as { label?: string })?.label === 'groundcover params') {
            paramsWrites++;
          }
        },
        writeTexture() {},
      },
      createSampler: () => ({}),
      createBuffer: (desc: GPUBufferDescriptor) => ({ label: desc.label, destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        shaderLabels.push(desc.label ?? '');
        return { label: desc.label };
      },
      createComputePipelineAsync: async () => ({}),
      createRenderPipelineAsync: (desc: GPURenderPipelineDescriptor) => {
        const modLabel = (desc.vertex?.module as unknown as { label?: string })?.label ?? '';
        if (modLabel.endsWith('.f16')) {
          return Promise.reject(new Error('simulated f16 compile rejection'));
        }
        return Promise.resolve({} as GPURenderPipeline);
      },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const source: GroundCoverTerrainSource = {
      ringKey: 'test',
      generation: 1,
      heightView: {} as GPUTextureView,
      slopeView: {} as GPUTextureView,
      materialView: {} as GPUTextureView,
      lookupSlot: () =>
        ({
          layer: 0,
          minH: -2,
          maxH: 20,
          centerH: 10,
          occupied: true,
        }) as unknown as ReturnType<GroundCoverTerrainSource['lookupSlot']>,
    };
    const pass = new GroundCoverPass({ terrainSource: source, reducedMotion: true });
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(shaderLabels).toContain('groundcover render.f16');
    expect(shaderLabels).toContain('groundcover render');
    expect(shaderLabels).toContain('groundcover rock render.f16');
    expect(shaderLabels).toContain('groundcover rock render');

    const encoder = {
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      }),
      beginRenderPass: () => ({
        setViewport() {},
        setScissorRect() {},
        setPipeline() {},
        setBindGroup() {},
        setVertexBuffer() {},
        setIndexBuffer() {},
        drawIndexedIndirect() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;
    const makeCtx = (timeS: number, frameSeq: number): HifiFrameContext =>
      ({
        device,
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 640,
        height: 360,
        quality: 'low',
        ring,
        frameSeq,
        timeS,
        view: {
          ...emptyViewState(),
          ts0: 0,
          s: 16,
          u: 16,
          h: 11.7,
          yaw: 0,
          pitch: -0.2,
          fovRad: 1.0,
        },
        origin: { absS: 16, u: 16, h: 11.7 },
      }) as unknown as HifiFrameContext;

    pass.encode(makeCtx(1.0, 1));
    expect(paramsWrites).toBe(1);
    expect(pass.lastParamsUploadedBytes).toBeGreaterThan(0);

    // Identical steady-state frame under reducedMotion must skip paramsBuffer writeBuffer.
    pass.encode(makeCtx(5.0, 2));
    expect(paramsWrites).toBe(1);
    expect(pass.lastParamsUploadedBytes).toBe(0);

    // Disabling reducedMotion alters wind params and triggers a fresh upload.
    pass.setReducedMotion(false);
    pass.encode(makeCtx(5.0, 3));
    expect(paramsWrites).toBe(2);
    expect(pass.lastParamsUploadedBytes).toBeGreaterThan(0);

    pass.destroy();
    expect(pass.lastParamsUploadedBytes).toBe(0);
    expect(pass.lastUsedF16).toBe(false);
  });

  it('composes shader-f16 scatter & packed-varying rock WGSL with clean compute fallback (#736)', async () => {
    const scatterF32 = buildGroundCoverScatterShaderWgsl(false);
    const scatterF16 = buildGroundCoverScatterShaderWgsl(true);
    expect(scatterF32).toBe(GROUNDCOVER_SCATTER_SHADER_WGSL);
    expect(scatterF16).toBe(GROUNDCOVER_SCATTER_SHADER_F16_WGSL);
    expect(scatterF32).not.toContain('enable f16;');
    expect(scatterF16.startsWith('enable f16;\n')).toBe(true);
    for (const alias of [
      'alias gcf16 = f32;',
      'alias gcvec2 = vec2<f32>;',
      'alias gcvec3 = vec3<f32>;',
      'alias gcvec4 = vec4<f32>;',
    ]) {
      expect(scatterF32).toContain(alias);
      expect(GROUNDCOVER_ROCK_SHADER_WGSL).toContain(alias);
    }
    for (const alias of [
      'alias gcf16 = f16;',
      'alias gcvec2 = vec2<f16>;',
      'alias gcvec3 = vec3<f16>;',
      'alias gcvec4 = vec4<f16>;',
    ]) {
      expect(scatterF16).toContain(alias);
      expect(GROUNDCOVER_ROCK_SHADER_F16_WGSL).toContain(alias);
      expect(GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL).toContain(alias);
    }

    // Scatter & rock shaders stay free of pow(), screen derivatives, self-equality NaN checks,
    // and never cast 65535.0 angle packing through f16 (max finite 65504.0).
    for (const wgsl of [scatterF32, scatterF16, GROUNDCOVER_ROCK_SHADER_F16_WGSL]) {
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(?:dpdx|dpdy|fwidth)\s*\(/);
    }
    expect(scatterWgsl).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
    expect(scatterWgsl).not.toContain('gcf16(65535');
    expect(scatterWgsl).toContain('fn classifyMaterial(matSample: gcvec4) -> u32');
    expect(rockWgsl).toContain('@invariant @builtin(position) pos: vec4<f32>');
    expect(rockWgsl).toContain('@location(0) camRelPos: vec3<f32>');
    expect(rockWgsl).toContain('@location(1) nrm: gcvec3');
    expect(rockWgsl).toContain('@location(4) shading: gcvec4');
    expect(rockWgsl).toContain('16384.0 / max(sunPeak, 16384.0)');

    // Compute shader-f16 compilation failure falls back cleanly to f32 without aborting init().
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      COPY_SRC: 4,
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
    const computeLabels: string[] = [];
    const device = {
      features: new Set<string>(['shader-f16']),
      queue: { writeBuffer() {}, writeTexture() {} },
      createSampler: () => ({}),
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => ({
        label: desc.label,
        code: desc.code,
      }),
      createComputePipelineAsync: (desc: GPUComputePipelineDescriptor) => {
        const label = desc.label ?? '';
        computeLabels.push(label);
        if (label.endsWith('.f16')) {
          return Promise.reject(new Error('simulated scatter f16 compile rejection'));
        }
        return Promise.resolve({} as GPUComputePipeline);
      },
      createRenderPipelineAsync: async () => ({}),
    } as unknown as GPUDevice;

    const pass = new GroundCoverPass();
    await pass.init(device, debugRing());
    expect(computeLabels).toEqual(['groundcover cull.f16', 'groundcover cull']);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    pass.destroy();
  });

  it('maintains IEEE-754 binary16 (with FTZ) numerical parity for rock PBR, scatter classification/tinting, and extreme 1e6 star radiance (#736)', () => {
    const f32Arr = new Float32Array(1);
    const u32Arr = new Uint32Array(f32Arr.buffer);
    // Exact IEEE-754 binary16 quantization with GPU flush-to-zero for subnormals (|x| < 2^-14 -> 0).
    const quantF16 = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      const sign = x < 0 ? -1 : 1;
      const ax = Math.abs(x);
      if (ax < 6.103515625e-5) return 0;
      if (ax > 65504) return sign * Number.POSITIVE_INFINITY;
      f32Arr[0] = ax;
      const bits = u32Arr[0] ?? 0;
      const exp = ((bits >>> 23) & 0xff) - 127;
      const mant = bits & 0x7fffff;
      // Round 23-bit mantissa to 10-bit binary16 mantissa (round-to-nearest-even).
      const shift = 13;
      const trunc = mant >>> shift;
      const rem = mant & ((1 << shift) - 1);
      const half = 1 << (shift - 1);
      let rounded = trunc;
      if (rem > half || (rem === half && (trunc & 1) === 1)) {
        rounded++;
      }
      let outExp = exp;
      if (rounded >= 1024) {
        rounded = 0;
        outExp++;
      }
      if (outExp > 15) return sign * Number.POSITIVE_INFINITY;
      return sign * (1 + rounded / 1024) * 2 ** outExp;
    };
    const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    const mixNum = (a: number, b: number, t: number) => a + (b - a) * t;
    const smoothstepNum = (e0: number, e1: number, x: number) => {
      const t = clampNum((x - e0) / (e1 - e0), 0, 1);
      return t * t * (3 - 2 * t);
    };
    const hdrClamp = (rgb: [number, number, number]): [number, number, number] => {
      const clean = rgb.map((c) => (c >= 0 && c <= 1e20 ? c : c > 1e20 ? 1e20 : 0)) as [
        number,
        number,
        number,
      ];
      const peak = Math.max(clean[0], clean[1], clean[2]);
      const scale = peak > GROUNDCOVER_HDR_CAP ? GROUNDCOVER_HDR_CAP / peak : 1;
      return [clean[0] * scale, clean[1] * scale, clean[2] * scale];
    };

    // 1. scatter.wgsl classifyMaterial f32 vs f16 parity across all terrain materials + jitter.
    const materials = DEFAULT_TERRAIN_MATERIALS.slice(0, 8);
    const waterId = 0;
    const classify = (sample: [number, number, number, number], useF16: boolean): number => {
      const q = useF16 ? quantF16 : (v: number) => v;
      const s = sample.map(q) as [number, number, number, number];
      let bestId = waterId;
      let bestDist = useF16 ? q(65000) : 1e9;
      for (let i = 0; i < materials.length; i++) {
        if (i === waterId) continue;
        const m = materials[i];
        if (!m) continue;
        const ref: [number, number, number, number] = [
          q(m.baseColorRGB[0]),
          q(m.baseColorRGB[1]),
          q(m.baseColorRGB[2]),
          q(m.roughness),
        ];
        if (ref[3] <= 0) continue;
        const dr = q(q(s[0] - ref[0]) * q(2));
        const dg = q(q(s[1] - ref[1]) * q(2));
        const db = q(q(s[2] - ref[2]) * q(2));
        const da = q(q(s[3] - ref[3]) * q(0.45));
        const d2 = q(q(q(dr * dr) + q(dg * dg)) + q(q(db * db) + q(da * da)));
        expect(Number.isFinite(d2)).toBe(true);
        if (d2 < bestDist) {
          bestDist = d2;
          bestId = i;
        }
      }
      return bestId;
    };
    for (let i = 1; i < materials.length; i++) {
      const m = materials[i];
      if (!m) continue;
      for (const delta of [-0.02, 0, 0.02]) {
        const sample: [number, number, number, number] = [
          clampNum(m.baseColorRGB[0] + delta, 0, 1),
          clampNum(m.baseColorRGB[1] - delta * 0.5, 0, 1),
          clampNum(m.baseColorRGB[2] + delta * 0.3, 0, 1),
          clampNum(m.roughness + delta, 0.05, 1),
        ];
        expect(classify(sample, true)).toBe(classify(sample, false));
      }
    }

    // 2. scatter.wgsl foliage cosPairH FTZ safety (including zero leaf color -> finite, zero NaN).
    for (const [leafA, leafB] of [
      [
        [0, 0, 0],
        [0, 0, 0],
      ],
      [
        [0.18, 0.34, 0.11],
        [0.42, 0.36, 0.15],
      ],
      [
        [0.01, 0.01, 0.01],
        [0.02, 0.01, 0.01],
      ],
    ] as const) {
      const qA = leafA.map(quantF16) as [number, number, number];
      const qB = leafB.map(quantF16) as [number, number, number];
      const dotA = quantF16(
        quantF16(quantF16(qA[0] * qA[0]) + quantF16(qA[1] * qA[1])) + quantF16(qA[2] * qA[2]),
      );
      const dotB = quantF16(
        quantF16(quantF16(qB[0] * qB[0]) + quantF16(qB[1] * qB[1])) + quantF16(qB[2] * qB[2]),
      );
      const invA = quantF16(1 / Math.sqrt(Math.max(dotA, quantF16(1e-4))));
      const invB = quantF16(1 / Math.sqrt(Math.max(dotB, quantF16(1e-4))));
      const cosPair = quantF16(
        quantF16(
          quantF16(quantF16(qA[0] * invA) * quantF16(qB[0] * invB)) +
            quantF16(quantF16(qA[1] * invA) * quantF16(qB[1] * invB)),
        ) + quantF16(quantF16(qA[2] * invA) * quantF16(qB[2] * invB)),
      );
      expect(Number.isFinite(cosPair)).toBe(true);
    }

    // 3. rock.wgsl fsRock f32 vs f16 parity across wet pebbles, mossy boulders, sunny outcrops & 1e6 star radiance.
    const evalRock = (
      p: {
        n: [number, number, number];
        v: [number, number, number];
        l: [number, number, number];
        sunCol: [number, number, number];
        sunVis: number;
        sh: number;
        occ: number;
        distM: number;
        localZ: number;
        dustStrength: number;
        grainSeed: number;
        rockCol: [number, number, number];
        dustCol: [number, number, number];
      },
      useF16: boolean,
    ): [number, number, number] => {
      const q = useF16 ? quantF16 : (x: number) => x;
      const n = p.n.map(q) as [number, number, number];
      const l = p.l.map(q) as [number, number, number];
      const rockCol = p.rockCol.map(q) as [number, number, number];
      const dustCol = p.dustCol.map(q) as [number, number, number];
      const localZ = q(p.localZ);
      const dustStrength = q(p.dustStrength);
      const grainSeed = q(p.grainSeed);
      const nearDetail = q(1 - smoothstepNum(14, 25, p.distM));
      const fractNum = (x: number) => x - Math.floor(x);
      const tau = 6.28318530718;
      const invTau = 1 / tau;
      let topMask = q(q(smoothstepNum(q(0.56), q(0.86), n[2])) * dustStrength);
      let dustStyled: [number, number, number] = [...dustCol];
      if (nearDetail > 0 && dustStrength > q(0.62)) {
        const arg1 = useF16
          ? q(fractNum((localZ * 17 + n[0] * 9.5) * invTau + grainSeed) * tau)
          : localZ * 17 + n[0] * 9.5 + grainSeed * tau;
        const arg2 = useF16
          ? q(fractNum((n[1] * 11.3 - localZ * 13 + grainSeed * 5.7) * invTau) * tau)
          : n[1] * 11.3 - localZ * 13 + grainSeed * 5.7;
        const mossMottle = q(q(0.5) + q(q(0.5) * q(q(Math.sin(arg1)) * q(Math.cos(arg2)))));
        const mossBoost = q(q(smoothstepNum(q(0.62), q(0.85), dustStrength)) * nearDetail);
        const mossyTopMask = q(
          q(smoothstepNum(q(0.32), q(0.78), q(n[2] + q(q(0.16) * q(mossMottle - q(0.5)))))) *
            dustStrength,
        );
        topMask = q(mixNum(topMask, mossyTopMask, q(mossBoost * q(0.75))));
        const mScale = q(mixNum(q(0.84), q(1.18), mossMottle));
        dustStyled = [
          q(mixNum(dustCol[0], q(dustCol[0] * mScale), mossBoost)),
          q(mixNum(dustCol[1], q(dustCol[1] * mScale), mossBoost)),
          q(mixNum(dustCol[2], q(dustCol[2] * mScale), mossBoost)),
        ];
      }
      const sArg1 = useF16
        ? q(fractNum(localZ * (8.5 * invTau) + grainSeed) * tau)
        : localZ * 8.5 + grainSeed * tau;
      const sArg2 = useF16
        ? q(fractNum((n[0] * 3.1 + n[1] * 2.6 + grainSeed * 4.3) * invTau) * tau)
        : n[0] * 3.1 + n[1] * 2.6 + grainSeed * 4.3;
      const strata = q(q(0.9) + q(q(0.14) * q(q(Math.sin(sArg1)) * q(Math.cos(sArg2)))));
      const alb: [number, number, number] = [
        q(mixNum(q(rockCol[0] * strata), dustStyled[0], topMask)),
        q(mixNum(q(rockCol[1] * strata), dustStyled[1], topMask)),
        q(mixNum(q(rockCol[2] * strata), dustStyled[2], topMask)),
      ];
      const wetPebbleMask = q(
        q(q(1) - q(smoothstepNum(q(0.08), q(0.14), dustStrength))) * nearDetail,
      );
      const baseAo = q(mixNum(q(0.46), q(1), q(smoothstepNum(q(-0.45), q(0.55), localZ))));
      const sunVisH = q(p.sunVis);
      const sunColH = p.sunCol.map((c) => q(Math.min(c, 16))) as [number, number, number];
      const sunWarmth = sunColH.map((c) => clampNum(c, q(0.5), q(1.5))) as [number, number, number];
      const skyScale = q(q(0.12) + q(q(0.88) * sunVisH));
      const gndScale = q(q(0.15) + q(q(0.85) * sunVisH));
      const hemiT = q(q(0.5) + q(q(0.5) * n[2]));
      const hemi: [number, number, number] = [
        q(
          mixNum(
            q(q(q(0.05) * q(mixNum(q(1), sunWarmth[0], q(0.35)))) * gndScale),
            q(q(0.15) * skyScale),
            hemiT,
          ),
        ),
        q(
          mixNum(
            q(q(q(0.052) * q(mixNum(q(1), sunWarmth[1], q(0.35)))) * gndScale),
            q(q(0.21) * skyScale),
            hemiT,
          ),
        ),
        q(
          mixNum(
            q(q(q(0.044) * q(mixNum(q(1), sunWarmth[2], q(0.35)))) * gndScale),
            q(q(0.32) * skyScale),
            hemiT,
          ),
        ),
      ];
      const occH = q(clampNum(p.occ, 0, 2));
      let direct: [number, number, number] = [0, 0, 0];
      if (p.sunVis > 1e-4 && p.sh > 0) {
        const ndotl = Math.min(q(q(q(n[0] * l[0]) + q(n[1] * l[1])) + q(n[2] * l[2])), q(1));
        if (ndotl > 0) {
          const sunPeak = Math.max(p.sunCol[0], p.sunCol[1], p.sunCol[2]);
          const sunScale = useF16 && sunPeak > 16384 ? 16384 / sunPeak : 1;
          const sunDir = p.sunCol.map((c) => q(c * sunScale)) as [number, number, number];
          let specW = 0;
          if (p.distM * p.distM < 2500) {
            const hvLen2 = 2 + 2 * (p.v[0] * p.l[0] + p.v[1] * p.l[1] + p.v[2] * p.l[2]);
            const nDotHVec = ndotl + (p.n[0] * p.v[0] + p.n[1] * p.v[1] + p.n[2] * p.v[2]);
            if (hvLen2 > 1e-8 && nDotHVec > 0) {
              const ndoth = Math.min(q(nDotHVec / Math.sqrt(hvLen2)), q(1));
              if (ndoth > q(0.45)) {
                const h2 = q(ndoth * ndoth);
                const h4 = q(h2 * h2);
                const h8 = q(h4 * h4);
                const pebbleSheen = q(mixNum(q(1), q(1.65), wetPebbleMask));
                specW = q(
                  q(q(q(q(q(h8 * h8) * h8) * q(0.14)) * pebbleSheen) * sunVisH) *
                    q(q(1) - q(q(0.65) * topMask)),
                );
              }
            }
          }
          const diffW = q(q(ndotl * sunVisH) * q(2.05));
          const shH = q(Math.min(p.sh, 1));
          direct = [
            q(q(q(alb[0] * diffW) + specW) * q(sunDir[0] * shH)),
            q(q(q(alb[1] * diffW) + specW) * q(sunDir[1] * shH)),
            q(q(q(alb[2] * diffW) + specW) * q(sunDir[2] * shH)),
          ];
        }
      }
      const lit: [number, number, number] = [
        q(q(q(alb[0] * q(hemi[0] * occH)) + direct[0]) * baseAo),
        q(q(q(alb[1] * q(hemi[1] * occH)) + direct[1]) * baseAo),
        q(q(q(alb[2] * q(hemi[2] * occH)) + direct[2]) * baseAo),
      ];
      for (const c of lit) expect(Number.isFinite(c)).toBe(true);
      return hdrClamp(lit);
    };

    const norm = (x: number, y: number, z: number): [number, number, number] => {
      const inv = 1 / Math.hypot(x, y, z);
      return [x * inv, y * inv, z * inv];
    };
    const rockCases = [
      // Sunlit wet shoreline pebble with crisp specular glint.
      {
        n: norm(0.2, 0.1, 0.97),
        v: norm(0.2, 0.1, 0.97),
        l: norm(0.25, 0.12, 0.96),
        sunCol: [1.8, 1.65, 1.4] as [number, number, number],
        sunVis: 1.0,
        sh: 1.0,
        occ: 0.92,
        distM: 8,
        localZ: 0.4,
        dustStrength: 0.06,
        grainSeed: 0.37,
        rockCol: [0.18, 0.17, 0.16] as [number, number, number],
        dustCol: [0.22, 0.21, 0.19] as [number, number, number],
      },
      // Mossy forest-floor stone inside < 25 m detail band.
      {
        n: norm(0.15, -0.2, 0.96),
        v: norm(-0.4, 0.3, 0.86),
        l: norm(0.5, 0.2, 0.84),
        sunCol: [1.4, 1.35, 1.2] as [number, number, number],
        sunVis: 0.85,
        sh: 0.7,
        occ: 0.78,
        distM: 12,
        localZ: 0.65,
        dustStrength: 0.88,
        grainSeed: 0.71,
        rockCol: [0.16, 0.17, 0.16] as [number, number, number],
        dustCol: [0.12, 0.24, 0.08] as [number, number, number],
      },
      // Distant alpine boulder with snow dusting.
      {
        n: norm(-0.3, 0.4, 0.86),
        v: norm(0.6, -0.5, 0.62),
        l: norm(0.4, 0.3, 0.86),
        sunCol: [2.2, 2.0, 1.85] as [number, number, number],
        sunVis: 1.0,
        sh: 1.0,
        occ: 1.0,
        distM: 60,
        localZ: 0.2,
        dustStrength: 0.72,
        grainSeed: 0.15,
        rockCol: [0.24, 0.22, 0.2] as [number, number, number],
        dustCol: [0.85, 0.87, 0.9] as [number, number, number],
      },
    ];
    const toSrgb = (v: number): number => {
      const tm = v / (1 + v);
      return tm <= 0.0031308 ? tm * 12.92 : 1.055 * tm ** (1 / 2.4) - 0.055;
    };
    for (const c of rockCases) {
      const f32Out = evalRock(c, false);
      const f16Out = evalRock(c, true);
      for (let ch = 0; ch < 3; ch++) {
        const a = f16Out[ch] ?? 0;
        const b = f32Out[ch] ?? 0;
        expect(Math.abs(a - b)).toBeLessThan(0.005);
        expect(Math.abs(toSrgb(a) - toSrgb(b))).toBeLessThan(1 / 255);
      }
    }

    // Extreme [1e6, 1e5, 1e3] star radiance: zero f16 overflow, zero NaN, hue-preserved <= 3.2.
    const baseRock = rockCases[0];
    expect(baseRock).toBeDefined();
    if (baseRock) {
      const extremeCase = {
        ...baseRock,
        sunCol: [1e6, 1e5, 1e3] as [number, number, number],
      };
      const extremeF32 = evalRock(extremeCase, false);
      const extremeF16 = evalRock(extremeCase, true);
      expect(extremeF16[0]).toBeGreaterThan(3.0);
      expect(extremeF16[0]).toBeLessThanOrEqual(GROUNDCOVER_HDR_CAP + 1e-4);
      expect(extremeF16[0]).toBeGreaterThan((extremeF16[1] ?? 0) * 5);
      expect(extremeF16[1]).toBeGreaterThan((extremeF16[2] ?? 0) * 50);
      for (let ch = 0; ch < 3; ch++) {
        expect(Math.abs((extremeF16[ch] ?? 0) - (extremeF32[ch] ?? 0))).toBeLessThan(1 / 255);
      }
    }

    // 4. GC_LIT_BLOCK_HOOKED grass diffuse/spec + pollen f16 hue-preserving 2048 cap parity under 1e6 star radiance.
    const evalPollen = (
      col: [number, number, number],
      sunCol: [number, number, number],
      sunVis: number,
      sh: number,
      backDot: number,
      shimmer: number,
      useF16: boolean,
    ): [number, number, number] => {
      const q = useF16 ? quantF16 : (x: number) => x;
      const sunPeak = Math.max(sunCol[0], sunCol[1], sunCol[2]);
      const sunScale = useF16 && sunPeak > 2048 ? 2048 / sunPeak : 1;
      const sunDir = sunCol.map((c) => q(c * sunScale)) as [number, number, number];
      const colH = col.map((c) => q(clampNum(c, 0, 4))) as [number, number, number];
      const bd = Math.max(q(backDot), 0);
      const mie = q(bd * bd);
      const w = q(
        q(
          q(q(sunVis) * q(q(0.45) + q(q(0.95) * q(clampNum(sh, 0, 1))))) *
            q(q(0.95) + q(q(1.45) * mie)),
        ) * q(Math.min(shimmer, 2)),
      );
      const lit: [number, number, number] = [
        q(q(colH[0] * w) * sunDir[0]),
        q(q(colH[1] * w) * sunDir[1]),
        q(q(colH[2] * w) * sunDir[2]),
      ];
      for (const c of lit) expect(Number.isFinite(c)).toBe(true);
      return hdrClamp(lit);
    };
    const pollenNormalF32 = evalPollen(
      [0.96, 0.91, 0.64],
      [1.6, 1.4, 1.1],
      0.9,
      0.85,
      0.7,
      0.9,
      false,
    );
    const pollenNormalF16 = evalPollen(
      [0.96, 0.91, 0.64],
      [1.6, 1.4, 1.1],
      0.9,
      0.85,
      0.7,
      0.9,
      true,
    );
    for (let ch = 0; ch < 3; ch++) {
      expect(Math.abs((pollenNormalF16[ch] ?? 0) - (pollenNormalF32[ch] ?? 0))).toBeLessThan(
        1 / 255,
      );
    }
    const pollenExtremeF32 = evalPollen([0.96, 0.91, 0.64], [1e6, 1e5, 1e3], 1, 1, 0.95, 1, false);
    const pollenExtremeF16 = evalPollen([0.96, 0.91, 0.64], [1e6, 1e5, 1e3], 1, 1, 0.95, 1, true);
    expect(pollenExtremeF16[0]).toBeGreaterThan(3.0);
    expect(pollenExtremeF16[0]).toBeLessThanOrEqual(GROUNDCOVER_HDR_CAP + 1e-4);
    for (let ch = 0; ch < 3; ch++) {
      expect(Math.abs((pollenExtremeF16[ch] ?? 0) - (pollenExtremeF32[ch] ?? 0))).toBeLessThan(
        1 / 255,
      );
    }
  });
});

describe('GroundCover Apple Metal 3 shader-f16 varying pack (#4722)', () => {
  const structBody = (src: string, name: string): string => {
    const start = src.indexOf(`struct ${name} {`);
    expect(start).toBeGreaterThanOrEqual(0);
    const end = src.indexOf('};', start);
    expect(end).toBeGreaterThan(start);
    return src.slice(start, end);
  };
  const fnBody = (src: string, signature: string): string => {
    const start = src.indexOf(signature);
    expect(start).toBeGreaterThanOrEqual(0);
    const next = src.indexOf('\n@', start + signature.length);
    return src.slice(start, next < 0 ? undefined : next);
  };
  const BARE_H_LITERAL = /(?<![\w.])\d+(?:\.\d*)?(?:e[+-]?\d+)?h\b/i;

  it('packs grass VOut to gcvec3/gcvec4 (40 B -> 20 B) and prepass nrm to gcvec3 (12 B -> 6 B) while keeping clip, camRelPos and prevUvW in f32', () => {
    const vout = structBody(groundcoverWgsl, 'VOut');
    expect(vout).toContain('@builtin(position) pos: vec4<f32>,');
    expect(vout).toContain('@location(0) camRelPos: vec3<f32>,');
    expect(vout).toContain('@location(1) nrm: gcvec3,');
    expect(vout).toContain('@location(2) col: gcvec3,');
    expect(vout).toContain('@location(3) shading: gcvec4,');
    expect(vout).not.toMatch(/nrm: vec3<f32>|col: vec3<f32>|shading: vec4<f32>/);

    const vs = fnBody(groundcoverWgsl, 'fn vs(');
    expect(vs).toContain('out.nrm = gcvec3(worldN);');
    expect(vs).toContain('out.col = gcvec3(bladeCol);');
    expect(vs).toContain('out.shading = gcvec4(vec4<f32>(lv, ao, bloomAccent, fade));');

    // fs widens each packed varying exactly once; colH clamps the f16 albedo natively (ordered, NaN-safe).
    const fs = fnBody(groundcoverWgsl, 'fn fs(');
    expect(fs).toContain('let nrmIn = vec3<f32>(in.nrm);');
    expect(fs).toContain('let colIn = vec3<f32>(in.col);');
    expect(fs).toContain('let shadingIn = vec4<f32>(in.shading);');
    expect(fs.match(/in\.nrm/g)?.length).toBe(1);
    expect(fs.match(/in\.shading/g)?.length).toBe(1);
    expect(fs).toContain('(in.col >= gcvec3(gcf16(0.0))) & (in.col <= gcvec3(gcf16(4.0)))');
    expect(fs).not.toContain('safeCol');
    expect(fs).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);

    for (const prepass of [GROUNDCOVER_PREPASS_SHADER_WGSL, GROUNDCOVER_PREPASS_SHADER_F16_WGSL]) {
      const pv = structBody(prepass, 'PrepassVOut');
      expect(pv).toContain('@invariant @builtin(position) pos: vec4<f32>,');
      expect(pv).toContain('@location(0) camRelPos: vec3<f32>,');
      expect(pv).toContain('@location(1) nrm: gcvec3,');
      expect(pv).toContain('@location(2) prevUvW: vec3<f32>,');
      expect(prepass).toContain('out.nrm = gcvec3(worldN);');
      expect(prepass).toContain('var N = in.nrm;');
    }

    // Both lit + prepass builds (f16 and f32 fallback) carry the aliases and zero bare `h` literals.
    for (const [wgsl, f16] of [
      [GROUNDCOVER_SHADER_WGSL, false],
      [GROUNDCOVER_SHADER_F16_WGSL, true],
      [GROUNDCOVER_PREPASS_SHADER_WGSL, false],
      [GROUNDCOVER_PREPASS_SHADER_F16_WGSL, true],
    ] as const) {
      expect(wgsl.startsWith('enable f16;\n')).toBe(f16);
      expect(wgsl).toContain(f16 ? 'alias gcvec3 = vec3<f16>;' : 'alias gcvec3 = vec3<f32>;');
      expect(wgsl).toContain(f16 ? 'alias gcvec4 = vec4<f16>;' : 'alias gcvec4 = vec4<f32>;');
      expect(wgsl).not.toMatch(BARE_H_LITERAL);
    }
    expect(GROUNDCOVER_SHADER_F16_WGSL).toContain('@invariant @builtin(position) pos: vec4<f32>,');
  });

  it('keeps f16-interpolated normal, albedo and shading within lighting parity of f32 across 2,000 blade samples', () => {
    const f32Arr = new Float32Array(1);
    const u32Arr = new Uint32Array(f32Arr.buffer);
    // IEEE-754 binary16 round-to-nearest-even with GPU flush-to-zero (|x| < 2^-14 -> 0).
    const q16 = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      const sign = x < 0 ? -1 : 1;
      const ax = Math.abs(x);
      if (ax < 6.103515625e-5) return 0;
      if (ax > 65504) return sign * Number.POSITIVE_INFINITY;
      f32Arr[0] = ax;
      const bits = u32Arr[0] ?? 0;
      let exp = ((bits >>> 23) & 0xff) - 127;
      const mant = bits & 0x7fffff;
      const trunc = mant >>> 13;
      const rem = mant & 0x1fff;
      let rounded = trunc;
      if (rem > 0x1000 || (rem === 0x1000 && (trunc & 1) === 1)) rounded++;
      if (rounded >= 1024) {
        rounded = 0;
        exp++;
      }
      if (exp > 15) return sign * Number.POSITIVE_INFINITY;
      return sign * (1 + rounded / 1024) * 2 ** exp;
    };
    let seed = 0x47c0_ffee;
    const rnd = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const norm3 = (v: [number, number, number]): [number, number, number] => {
      const l = Math.hypot(v[0], v[1], v[2]);
      return l > 1e-8 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
    };
    const smooth = (e0: number, e1: number, x: number): number => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    const L = norm3([0.35, -0.2, 0.9]);
    // fs front-end: renormalised N, brightTrim albedo, wrap diffuse + hemi fill, scaled by ao.
    const shade = (nrm: number[], col: number[], sh: number[]): [number, number, number] => {
      const N = norm3([nrm[0] ?? 0, nrm[1] ?? 0, nrm[2] ?? 1]);
      const lv = sh[0] ?? 0;
      const ao = sh[1] ?? 0;
      const bloom = sh[2] ?? 0;
      const luma = (col[0] ?? 0) * 0.2126 + (col[1] ?? 0) * 0.7152 + (col[2] ?? 0) * 0.0722;
      const trim = (1 + (0.85 - 1) * smooth(0.28, 0.58, luma)) * (1 + 0.05 * bloom * lv);
      const ndl = N[0] * L[0] + N[1] * L[1] + N[2] * L[2];
      const wrap = Math.max(0, (ndl + 0.65) / 1.65);
      const hemi = 0.12 + 0.18 * (0.5 + 0.5 * N[2]);
      const k = (hemi + wrap * 2.15) * Math.max(ao, 0);
      return [(col[0] ?? 0) * trim * k, (col[1] ?? 0) * trim * k, (col[2] ?? 0) * trim * k];
    };

    let maxAbs = 0;
    let maxRel = 0;
    let maxNormalErr = 0;
    for (let i = 0; i < 2000; i++) {
      const nrm = norm3([rnd() * 2 - 1, rnd() * 2 - 1, 0.28 + rnd() * 0.72]);
      const col = [rnd() * 1.18, rnd() * 1.18, rnd() * 1.18];
      const isPollen = i % 9 === 0;
      const lv = rnd();
      const ao = isPollen ? -Math.max(0.05, rnd()) : 0.55 + rnd() * 0.57;
      const sh = [lv, ao, rnd(), rnd()];

      const nrmH = nrm.map(q16);
      const colH = col.map(q16);
      const shH = sh.map(q16);
      // Pollen discrimination (ao < 0) and the lv > 1e-4 tip gates survive the f16 pack unchanged.
      expect((shH[1] ?? 0) < 0).toBe(ao < 0);
      expect((shH[0] ?? 0) > 1e-4).toBe(lv > 1e-4);
      for (const c of [...nrmH, ...colH, ...shH]) expect(Number.isFinite(c)).toBe(true);

      const nA = norm3(nrm as [number, number, number]);
      const nB = norm3(nrmH as [number, number, number]);
      maxNormalErr = Math.max(
        maxNormalErr,
        Math.hypot(nA[0] - nB[0], nA[1] - nB[1], nA[2] - nB[2]),
      );

      const ref = shade(nrm, col, sh);
      const got = shade(nrmH, colH, shH);
      for (let ch = 0; ch < 3; ch++) {
        const a = ref[ch] ?? 0;
        const d = Math.abs((got[ch] ?? 0) - a);
        maxAbs = Math.max(maxAbs, d);
        if (a > 1e-3) maxRel = Math.max(maxRel, d / a);
      }
    }
    console.info(
      `[groundcover-f16-varyings] maxNormalErr=${maxNormalErr.toExponential(3)} maxAbs=${maxAbs.toExponential(3)} maxRel=${maxRel.toExponential(3)}`,
    );
    // binary16 unit-vector quantisation (10-bit mantissa) stays far under the 8-bit G-buffer step.
    expect(maxNormalErr).toBeLessThan(2e-3);
    expect(maxRel).toBeLessThan(3e-3);
    expect(maxAbs).toBeLessThan(1 / 255);
  });
});
