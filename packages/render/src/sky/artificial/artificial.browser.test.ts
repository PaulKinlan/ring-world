// WebGPU browser tests for Scheme C artificial sky rendering (axis-line and track-sun).
// Compiles SKY_ARTIFICIAL_WGSL into a real rgba16float fragment pipeline (Apple Metal 3 safe:
// vec4<f32> args only) and verifies day/night cycle, dead-segment gaps, and track-sun sweep.
import { describe, expect, it } from 'vitest';
import { SCENE_COLOR_FORMAT } from '../../frame/targets.ts';
import { SKY_ARTIFICIAL_WGSL } from './index.ts';

const W = 128;
const H = 64;

const TEST_SHADER = /* wgsl */ `
${SKY_ARTIFICIAL_WGSL}

struct TestUniforms {
  // x: rc, y: u0OverR, z: halfWOverR, w: camSNorm
  cam: vec4<f32>,
  // rgb: starCol, w: starAlpha
  star: vec4<f32>,
  l0: vec4<f32>,
  l1: vec4<f32>,
  l2: vec4<f32>,
  l3: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: TestUniforms;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  // Look straight up (+z zenith) with x along +s (spinward) and y along +u (across).
  let nx = (pos.x / ${W}.0) * 2.0 - 1.0;
  let ny = 1.0 - (pos.y / ${H}.0) * 2.0;
  let dir = normalize(vec3<f32>(nx * 1.2, ny * 0.75, 1.0));
  let res = evalArtificialSource(
    dir,
    u.cam.x,
    u.cam.y,
    u.cam.z,
    u.cam.w,
    2.0,
    0.0,
    0.012,
    u.star.xyz,
    u.star.w,
    u.l0,
    u.l1,
    u.l2,
    u.l3,
    vec3<f32>(0.005, 0.007, 0.012),
  );
  let hdr = res.col + res.glare;
  // Simple Reinhardt tone-map for readback assertions.
  let mapped = hdr / (vec3<f32>(1.0) + hdr);
  return vec4<f32>(mapped, 1.0);
}
`;

async function requestTestDevice(): Promise<GPUDevice | null> {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  return adapter.requestDevice();
}

async function renderUniforms(
  device: GPUDevice,
  pipeline: GPURenderPipeline,
  uniformData: Float32Array,
): Promise<Uint8Array> {
  const ubuf = device.createBuffer({
    size: uniformData.byteLength,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(
    ubuf,
    0,
    uniformData.buffer,
    uniformData.byteOffset,
    uniformData.byteLength,
  );

  const tex = device.createTexture({
    size: [W, H],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  const bg = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: ubuf } }],
  });

  const enc = device.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [
      { view: tex.createView(), loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' },
    ],
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bg);
  pass.draw(3);
  pass.end();

  const bytesPerRow = Math.ceil((W * 4) / 256) * 256;
  const readBuf = device.createBuffer({
    size: bytesPerRow * H,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  enc.copyTextureToBuffer({ texture: tex }, { buffer: readBuf, bytesPerRow }, [W, H]);
  device.queue.submit([enc.finish()]);

  await readBuf.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(readBuf.getMappedRange());
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + W * 4), y * W * 4);
  }
  readBuf.unmap();
  readBuf.destroy();
  tex.destroy();
  ubuf.destroy();
  return out;
}

function lumaAt(rgba: Uint8Array, x: number, y: number): number {
  const i = (y * W + x) * 4;
  return 0.2126 * (rgba[i] ?? 0) + 0.7152 * (rgba[i + 1] ?? 0) + 0.0722 * (rgba[i + 2] ?? 0);
}

function maxLuma(rgba: Uint8Array): number {
  let best = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const l = lumaAt(rgba, x, y);
      if (l > best) best = l;
    }
  }
  return best;
}

function packTestUniforms(opts: {
  artKind: 0 | 1;
  dayPhase: number;
  condition: number;
  camSNorm?: number;
  deadMask?: number;
  dimMask?: number;
  globalFlicker?: number;
  dimGain?: number;
}): Float32Array {
  const data = new Float32Array(24);
  // cam: rc=1, u0OverR=0, halfWOverR=0.064, camSNorm
  data.set([1.0, 0.0, 0.064, opts.camSNorm ?? 0.0], 0);
  // star: warm white, alpha=0.006
  data.set([1.0, 0.92, 0.84, 0.006], 4);
  // l0: kind=2, alpha=0.006, halfWOverR=0.064, nightFloor=0.02
  data.set([2.0, 0.006, 0.064, 0.02], 8);
  // l1: artKind, dayPhase, condition, q
  data.set([opts.artKind, opts.dayPhase, opts.condition, opts.artKind === 1 ? 0.72 : 0.0], 12);
  // l2: globalFlicker, segCount=24, deadMask, dimMask
  data.set([opts.globalFlicker ?? 1.0, 24, opts.deadMask ?? 0, opts.dimMask ?? 0], 16);
  // l3: dimGain, seedFrac, 0, 0
  data.set([opts.dimGain ?? 1.0, 0.25, 0, 0], 20);
  return data;
}

describe('SKY_ARTIFICIAL_WGSL (WebGPU)', () => {
  it('compiles cleanly for rgba16float and renders axis-line day/night/dead-gaps and track-sun sweep', async (t) => {
    const device = await requestTestDevice();
    if (!device) return t.skip();
    try {
      const module = device.createShaderModule({ label: 'sky-artificial-test', code: TEST_SHADER });
      const info = await module.getCompilationInfo();
      expect(info.messages.filter((m) => m.type === 'error')).toEqual([]);

      // Verify full HDR rgba16float pipeline compiles cleanly (Metal 3 compatibility check).
      await device.createRenderPipelineAsync({
        label: 'sky-artificial-hdr',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
      });

      const pipeline = await device.createRenderPipelineAsync({
        label: 'sky-artificial-rgba8',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
      });

      // 1. Axis-line at noon (dayPhase = 0.5) vs midnight (dayPhase = 0.0) vs sNorm-aligned outages.
      const axisNoon = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({ artKind: 0, dayPhase: 0.5, condition: 1, camSNorm: 1.5 / 24 }),
      );
      const axisNight = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({ artKind: 0, dayPhase: 0.0, condition: 1, camSNorm: 1.5 / 24 }),
      );
      const deadMidMask = (1 << 11) | (1 << 12) | (1 << 13);
      // Observer inside dead segment 12 sees a dark gap straight overhead, with live flanks on either side.
      const axisInDeadSeg = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({
          artKind: 0,
          dayPhase: 0.5,
          condition: 0.3,
          camSNorm: 12.5 / 24,
          deadMask: deadMidMask,
        }),
      );
      // Observer inside live segment 1 with the SAME deadMask sees a bright spine overhead.
      const axisInLiveSeg = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({
          artKind: 0,
          dayPhase: 0.5,
          condition: 0.3,
          camSNorm: 1.5 / 24,
          deadMask: deadMidMask,
        }),
      );

      const noonCenter = lumaAt(axisNoon, W / 2, H / 2);
      const nightCenter = lumaAt(axisNight, W / 2, H / 2);
      const deadCenter = lumaAt(axisInDeadSeg, W / 2, H / 2);
      const liveCenter = lumaAt(axisInLiveSeg, W / 2, H / 2);
      const flankLeft = lumaAt(axisInDeadSeg, 14, H / 2);
      const flankRight = lumaAt(axisInDeadSeg, W - 15, H / 2);
      expect(noonCenter).toBeGreaterThan(150);
      expect(nightCenter).toBeLessThan(20);
      expect(deadCenter).toBeLessThan(20);
      expect(flankLeft).toBeGreaterThan(120);
      expect(flankRight).toBeGreaterThan(120);
      expect(liveCenter).toBeGreaterThan(150);

      // 2. Track-sun sweeps horizontally across the sky between pre-noon (0.45) and post-noon (0.55),
      // and attenuates to dark at local midnight (dayPhase = 0.0) with no glare.
      const trackPre = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({ artKind: 1, dayPhase: 0.45, condition: 1 }),
      );
      const trackPost = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({ artKind: 1, dayPhase: 0.55, condition: 1 }),
      );
      const trackMidnight = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({ artKind: 1, dayPhase: 0.0, condition: 1, camSNorm: 0 }),
      );
      let peakXPre = 0;
      let peakLPre = -1;
      let peakXPost = 0;
      let peakLPost = -1;
      for (let x = 0; x < W; x++) {
        const lp = lumaAt(trackPre, x, H / 2);
        if (lp > peakLPre) {
          peakLPre = lp;
          peakXPre = x;
        }
        const lq = lumaAt(trackPost, x, H / 2);
        if (lq > peakLPost) {
          peakLPost = lq;
          peakXPost = x;
        }
      }
      expect(peakLPre).toBeGreaterThan(140);
      expect(peakLPost).toBeGreaterThan(140);
      expect(peakXPre).toBeLessThan(W / 2 - 4);
      expect(peakXPost).toBeGreaterThan(W / 2 + 4);
      // At local midnight the unobstructed far orb renders as a dark shrouded body with zero glare
      // (only the faint guideway rail beacons remain dimly visible along the track).
      expect(lumaAt(trackMidnight, W / 2, H / 2)).toBeLessThan(25);
      expect(maxLuma(trackMidnight)).toBeLessThan(35);

      // 3. Track-sun over a dead rail segment (sunSNorm = fract(0.5 + 0.5) = 0 -> seg 0) dims sharply.
      const trackNoonLive = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({ artKind: 1, dayPhase: 0.5, condition: 1, deadMask: 0 }),
      );
      const trackNoonDead = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({
          artKind: 1,
          dayPhase: 0.5,
          condition: 0.2,
          deadMask: 1 | (1 << 23) | (1 << 1),
        }),
      );
      expect(lumaAt(trackNoonLive, W / 2, H / 2)).toBeGreaterThan(180);
      expect(lumaAt(trackNoonDead, W / 2, H / 2)).toBeLessThan(
        lumaAt(trackNoonLive, W / 2, H / 2) * 0.85,
      );

      // 4. condition = 0 (dead ring: globalFlicker = 0, all segments dead) emits zero direct light/glare.
      const allDead = (1 << 24) - 1;
      const axisDeadRing = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({
          artKind: 0,
          dayPhase: 0.5,
          condition: 0,
          deadMask: allDead,
          globalFlicker: 0,
          dimGain: 0,
        }),
      );
      const trackDeadRing = await renderUniforms(
        device,
        pipeline,
        packTestUniforms({
          artKind: 1,
          dayPhase: 0.5,
          condition: 0,
          deadMask: allDead,
          globalFlicker: 0,
          dimGain: 0,
        }),
      );
      expect(maxLuma(axisDeadRing)).toBeLessThan(20);
      expect(maxLuma(trackDeadRing)).toBeLessThan(20);
    } finally {
      device.destroy();
    }
  });
});
