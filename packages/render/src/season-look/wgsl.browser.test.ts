// WebGPU test for the season look helpers (#5207): SEASON_LOOK_WGSL compiles after
// FRAME_UNIFORMS_WGSL, and each helper gives what its CPU mirror gives at sample points,
// including exactly today's value at the neutral look.
import {
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  FRAME_UNIFORMS_WGSL,
  NEUTRAL_SEASON_LOOK,
  type SeasonLook,
  writeFrameUniforms,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../device/device.ts';
import {
  seasonBloomCpu,
  seasonDryTintCpu,
  seasonLeafCpu,
  seasonPhaseCpu,
  seasonSnowLineMCpu,
  seasonSnowOnFlatCpu,
  seasonTurnTintCpu,
} from './cpu.ts';
import { SEASON_LOOK_WGSL } from './wgsl.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

const GREEN = [0.1, 0.45, 0.08] as const;
const AUTUMN = [0.78, 0.36, 0.06] as const;
/** (normalUp, slope) sample points for the snow helper. */
const SNOW_POINTS = [
  [1, 0],
  [0.9, 0.1],
  [0.8, 0.3],
  [0.6, 0.6],
  [0.97, 0.45],
] as const;
/** Floats each look writes: leaf, turn tint (3), dry tint (3), 5 snow, snow line, bloom, phase (2). */
const OUT_FLOATS = 1 + 3 + 3 + SNOW_POINTS.length + 1 + 1 + 2;

const SHADER = `${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read_write> outBuf: array<f32>;
${SEASON_LOOK_WGSL}
@compute @workgroup_size(1)
fn main() {
  var i = 0u;
  outBuf[i] = seasonLeaf(); i += 1u;
  let t = seasonTurnTint(vec3<f32>(${GREEN.join(', ')}), vec3<f32>(${AUTUMN.join(', ')}));
  outBuf[i] = t.x; outBuf[i + 1u] = t.y; outBuf[i + 2u] = t.z; i += 3u;
  let d = seasonDryTint(vec3<f32>(${GREEN.join(', ')}));
  outBuf[i] = d.x; outBuf[i + 1u] = d.y; outBuf[i + 2u] = d.z; i += 3u;
${SNOW_POINTS.map(([up, sl]) => `  outBuf[i] = seasonSnowOnFlat(${up.toFixed(3)}, ${sl.toFixed(3)}); i += 1u;`).join('\n')}
  outBuf[i] = seasonSnowLineM(2400.0); i += 1u;
  outBuf[i] = seasonBloom(); i += 1u;
  let p = seasonPhase();
  outBuf[i] = p.x; outBuf[i + 1u] = p.y;
}
`;

function cpuOut(look: SeasonLook): number[] {
  const out: number[] = [seasonLeafCpu(look)];
  out.push(...seasonTurnTintCpu(look, GREEN, AUTUMN));
  out.push(...seasonDryTintCpu(look, GREEN));
  for (const [up, sl] of SNOW_POINTS) out.push(seasonSnowOnFlatCpu(look, up, sl));
  out.push(seasonSnowLineMCpu(look, 2400), seasonBloomCpu(look), ...seasonPhaseCpu(look));
  return out;
}

const LOOKS: SeasonLook[] = [
  { ...NEUTRAL_SEASON_LOOK },
  {
    leaf: 0.3,
    turn: 0.75,
    snow: 0.6,
    dry: 0.4,
    bloom: 0.2,
    phaseSin: -0.6,
    phaseCos: -0.8,
    snowLineShiftM: -1500,
  },
  { leaf: 1, turn: 1, snow: 1, dry: 1, bloom: 1, phaseSin: 1, phaseCos: 0, snowLineShiftM: 3000 },
];

describe('season look WGSL helpers (WebGPU)', () => {
  it('compile and match their CPU mirrors, exactly at neutral', async (t) => {
    if (!(await navigator.gpu?.requestAdapter())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const { device } = gpu;
    const module = device.createShaderModule({ label: 'season-look-helpers', code: SHADER });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    expect(errors.map((e) => e.message)).toEqual([]);
    const pipeline = await device.createComputePipelineAsync({
      label: 'season-look-helpers',
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });

    const ident = Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0));
    const frame = new Float32Array(FRAME_UNIFORM_FLOATS);
    for (const look of LOOKS) {
      writeFrameUniforms(
        {
          viewProj: ident,
          invViewProj: ident,
          originToCamera: [0, 0, 0, 0],
          ring: [1e6, 5e4, 1000, 1],
          cameraRing: [0, 0, 0, 0],
          sunDir: [0, 0, 1, 1],
          sunColor: [1, 1, 1, 0.005],
          light: new Float32Array(16),
          viewport: [8, 8, 0.125, 0.125],
          time: [0, 0, 0, 1],
          season: look,
        },
        frame,
      );
      const ubo = device.createBuffer({
        size: FRAME_UNIFORMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(ubo, 0, frame);
      const bytes = OUT_FLOATS * 4;
      const out = device.createBuffer({
        size: bytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
      const read = device.createBuffer({
        size: bytes,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      const bind = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: ubo } },
          { binding: 1, resource: { buffer: out } },
        ],
      });
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(1);
      pass.end();
      enc.copyBufferToBuffer(out, 0, read, 0, bytes);
      device.queue.submit([enc.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const got = [...new Float32Array(read.getMappedRange().slice(0))];
      read.unmap();
      // The CPU mirror, evaluated on the look as the GPU sees it (float32).
      const f32 = Object.fromEntries(
        Object.entries(look).map(([k, v]) => [k, Math.fround(v)]),
      ) as unknown as SeasonLook;
      const want = cpuOut(f32);
      expect(got).toHaveLength(want.length);
      for (let i = 0; i < want.length; i++) {
        expect(Math.abs((got[i] as number) - (want[i] as number)), `value ${i}`).toBeLessThan(
          Math.max(1e-5, Math.abs(want[i] as number) * 1e-5),
        );
      }
      if (look === LOOKS[0]) {
        // Neutral: today's value exactly (float32 inputs pass through untouched).
        expect(got.slice(1, 4)).toEqual(GREEN.map(Math.fround));
        expect(got.slice(4, 7)).toEqual(GREEN.map(Math.fround));
        expect(got.slice(7, 7 + SNOW_POINTS.length)).toEqual(SNOW_POINTS.map(() => 0));
        expect(got[7 + SNOW_POINTS.length]).toBe(2400);
      }
      ubo.destroy();
      out.destroy();
      read.destroy();
    }
  });
});
