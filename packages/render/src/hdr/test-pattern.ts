// A test pattern for the extended canvas (docs/design/42-hdr-sky.md, task
// render-hdr-output). It exists to prove the encoding before any real picture depends on
// it: on an HDR screen with the canvas extended, the wedge shows distinct steps above
// white; with the canvas standard everything above white is the same white.
//
// Layout, top to bottom (v is 0 at the top):
//   ramp     grey, linear from 0 to 4 times white, left to right
//   patches  six colours (R, Y, G, C, B, M) at 1 times white, then again at 2.5 times
//   wedge    seven grey steps: 1, 1.5, 2, 2.5, 3, 3.5 and 4 times white, split by thin
//            lines of standard white so a clipped step is easy to tell from a lit one
import type { OutputRange } from '@arcward/core';
import { HDR_ENCODE_WGSL } from './encode.ts';

/** Brightest value in the pattern, as a multiple of standard white. */
export const PATTERN_PEAK = 4;
/** The wedge's steps, as multiples of standard white. */
export const PATTERN_WEDGE_STEPS: readonly number[] = [1, 1.5, 2, 2.5, 3, 3.5, 4];
/** Brightness of the second row of colour patches. */
export const PATTERN_PATCH_BOOST = 2.5;
/** v where each band ends. */
export const PATTERN_BANDS = { ramp: 0.3, patches: 0.6, wedge: 1 } as const;

const PATCHES: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 1, 1],
  [0, 0, 1],
  [1, 0, 1],
];
const WEDGE_LINE = 0.04; // fraction of a step's width taken by its white separator

/** The pattern in linear sRGB (1 is standard white) at uv in 0..1. Mirrors the shader. */
export function testPatternLinear(u: number, v: number): [number, number, number] {
  const x = Math.min(Math.max(u, 0), 1);
  if (v < PATTERN_BANDS.ramp) {
    const g = x * PATTERN_PEAK;
    return [g, g, g];
  }
  if (v < PATTERN_BANDS.patches) {
    const i = Math.min(Math.floor(x * PATCHES.length), PATCHES.length - 1);
    const mid = (PATTERN_BANDS.ramp + PATTERN_BANDS.patches) / 2;
    const k = v < mid ? 1 : PATTERN_PATCH_BOOST;
    const p = PATCHES[i] as readonly [number, number, number];
    return [p[0] * k, p[1] * k, p[2] * k];
  }
  const n = PATTERN_WEDGE_STEPS.length;
  const f = x * n;
  const i = Math.min(Math.floor(f), n - 1);
  const within = f - i;
  if (within < WEDGE_LINE) return [1, 1, 1];
  const g = PATTERN_WEDGE_STEPS[i] as number;
  return [g, g, g];
}

export const TEST_PATTERN_WGSL = /* wgsl */ `
${HDR_ENCODE_WGSL}
override EXTENDED: bool = false;
override SRGB_ENCODE: bool = true;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VOut;
  out.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2<f32>(p.x, 1.0 - p.y);
  return out;
}

fn patchColour(i: i32) -> vec3<f32> {
  switch (i) {
    case 0 { return vec3<f32>(1.0, 0.0, 0.0); }
    case 1 { return vec3<f32>(1.0, 1.0, 0.0); }
    case 2 { return vec3<f32>(0.0, 1.0, 0.0); }
    case 3 { return vec3<f32>(0.0, 1.0, 1.0); }
    case 4 { return vec3<f32>(0.0, 0.0, 1.0); }
    default { return vec3<f32>(1.0, 0.0, 1.0); }
  }
}

fn patternLinear(uv: vec2<f32>) -> vec3<f32> {
  let x = clamp(uv.x, 0.0, 1.0);
  if (uv.y < ${PATTERN_BANDS.ramp}) {
    return vec3<f32>(x * ${PATTERN_PEAK}.0);
  }
  if (uv.y < ${PATTERN_BANDS.patches}) {
    let i = min(i32(floor(x * ${PATCHES.length}.0)), ${PATCHES.length - 1});
    let k = select(${PATTERN_PATCH_BOOST}, 1.0, uv.y < ${(PATTERN_BANDS.ramp + PATTERN_BANDS.patches) / 2});
    return patchColour(i) * k;
  }
  let f = x * ${PATTERN_WEDGE_STEPS.length}.0;
  let i = min(floor(f), ${PATTERN_WEDGE_STEPS.length - 1}.0);
  if (f - i < ${WEDGE_LINE}) {
    return vec3<f32>(1.0);
  }
  return vec3<f32>(1.0 + 0.5 * i);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let c = patternLinear(in.uv);
  if (EXTENDED) {
    return vec4<f32>(hdrEncodeCanvas(c), 1.0);
  }
  // Standard: clip at white, as today's canvas does, then the plain sRGB curve.
  let s = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  if (SRGB_ENCODE) {
    return vec4<f32>(hdrEncodeExtended(s), 1.0);
  }
  return vec4<f32>(s, 1.0);
}
`;

/** Draws the pattern to any output. Keeps one pipeline per (format, range). */
export class HdrTestPattern {
  readonly #device: GPUDevice;
  readonly #module: GPUShaderModule;
  readonly #pipelines = new Map<string, GPURenderPipeline>();

  constructor(device: GPUDevice) {
    this.#device = device;
    this.#module = device.createShaderModule({
      label: 'hdr.test-pattern',
      code: TEST_PATTERN_WGSL,
    });
  }

  /** The pipeline for a target. Switching range builds (once) only this one pipeline. */
  pipelineFor(format: GPUTextureFormat, range: OutputRange): GPURenderPipeline {
    const key = `${format}|${range}`;
    let pipeline = this.#pipelines.get(key);
    if (!pipeline) {
      pipeline = this.#device.createRenderPipeline({
        label: `hdr.test-pattern.${key}`,
        layout: 'auto',
        vertex: { module: this.#module, entryPoint: 'vs' },
        fragment: {
          module: this.#module,
          entryPoint: 'fs',
          targets: [{ format }],
          constants: {
            EXTENDED: range === 'extended' ? 1 : 0,
            SRGB_ENCODE: format.endsWith('-srgb') ? 0 : 1,
          },
        },
        primitive: { topology: 'triangle-list' },
      });
      this.#pipelines.set(key, pipeline);
    }
    return pipeline;
  }

  get pipelineCount(): number {
    return this.#pipelines.size;
  }

  draw(
    encoder: GPUCommandEncoder,
    view: GPUTextureView,
    format: GPUTextureFormat,
    range: OutputRange,
  ): void {
    const pass = encoder.beginRenderPass({
      label: 'hdr.test-pattern',
      colorAttachments: [
        { view, loadOp: 'clear', clearValue: { r: 0, g: 0, b: 0, a: 1 }, storeOp: 'store' },
      ],
    });
    pass.setPipeline(this.pipelineFor(format, range));
    pass.draw(3);
    pass.end();
  }
}
