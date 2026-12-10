import { emptyViewState, type FrameContext } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import groundcoverWgsl from './groundcover.wgsl?raw';
import {
  buildGroundCoverPrepassShaderWgsl,
  buildGroundCoverRockPrepassShaderWgsl,
  buildGroundCoverRockShaderWgsl,
  buildGroundCoverShaderWgsl,
  GROUNDCOVER_HDR_CAP,
  GROUNDCOVER_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_PREPASS_SHADER_WGSL,
  GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL,
  GROUNDCOVER_ROCK_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_SHADER_WGSL,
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
});
