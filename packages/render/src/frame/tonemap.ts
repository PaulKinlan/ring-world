// Final pass: HDR scene colour to the canvas. ACES-like curve (Narkowicz 2015 fit) with
// exposure from the frame uniforms (time.w), then sRGB encoding when the canvas format is
// not an -srgb one. After it, post-tone-map hooks may draw on the canvas texture (the 3 Hz
// flash limit from docs/design/30 goes there, as a follow-up task).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';

export const TONEMAP_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
override SRGB_ENCODE: bool = true;
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var scene: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  // One triangle that covers the screen.
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

fn aces(x: vec3<f32>) -> vec3<f32> {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn srgb(c: vec3<f32>) -> vec3<f32> {
  let lo = c * 12.92;
  let hi = 1.055 * pow(max(c, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - 0.055;
  return select(hi, lo, c <= vec3<f32>(0.0031308));
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(scene));
  if (dims.x <= 0 || dims.y <= 0) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
  let maxPx = dims - vec2<i32>(1);
  let px = clamp(vec2<i32>(pos.xy), vec2<i32>(0), maxPx);
  let hdr = textureLoad(scene, px, 0).rgb;
  // Ordered comparisons keep NaN and +/-Inf finite under Apple Metal 3 -ffast-math.
  let safeHdr = select(
    select(vec3<f32>(0.0), vec3<f32>(65504.0), hdr > vec3<f32>(65504.0)),
    hdr,
    (hdr >= vec3<f32>(0.0)) & (hdr <= vec3<f32>(65504.0)),
  );
  let rawExp = frame.time.w;
  let exposure = select(
    select(1.0, 65504.0, rawExp > 65504.0),
    rawExp,
    rawExp > 0.0 && rawExp <= 65504.0,
  );
  var c = aces(min(safeHdr * exposure, vec3<f32>(65504.0)));
  if (SRGB_ENCODE) { c = srgb(c); }
  return vec4<f32>(c, 1.0);
}
`;

/** Runs after the tone map, on the canvas texture. */
export type PostToneMapHook = (
  encoder: GPUCommandEncoder,
  canvasView: GPUTextureView,
  canvasTexture: GPUTexture,
) => void;

export class ToneMap {
  readonly #device: GPUDevice;
  readonly #pipeline: GPURenderPipeline;
  readonly #layout: GPUBindGroupLayout;
  readonly #uniforms: GPUBuffer;
  // WeakMap retains cached bind groups for scene color + both ping-pong TAA history views without
  // leaking resized views or allocating per frame when standalone ?flags=taa alternates outputs.
  readonly #bindGroups = new WeakMap<GPUTextureView, GPUBindGroup>();
  readonly #attachment: GPURenderPassColorAttachment;
  readonly #desc: GPURenderPassDescriptor;

  constructor(device: GPUDevice, canvasFormat: GPUTextureFormat, uniforms: GPUBuffer) {
    this.#device = device;
    this.#uniforms = uniforms;
    const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
    this.#layout = device.createBindGroupLayout({
      label: 'tonemap',
      entries: [
        { binding: 0, visibility: stageFragment, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stageFragment, texture: { sampleType: 'float' } },
      ],
    });
    const module = device.createShaderModule({ label: 'tonemap', code: TONEMAP_WGSL });
    this.#pipeline = device.createRenderPipeline({
      label: 'tonemap',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: canvasFormat }],
        constants: { SRGB_ENCODE: canvasFormat.endsWith('-srgb') ? 0 : 1 },
      },
      primitive: { topology: 'triangle-list' },
    });
    this.#attachment = {
      view: undefined as unknown as GPUTextureView,
      loadOp: 'clear',
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
      storeOp: 'store',
    };
    this.#desc = { label: 'tonemap', colorAttachments: [this.#attachment] };
  }

  encode(encoder: GPUCommandEncoder, scene: GPUTextureView, canvas: GPUTextureView): void {
    let bindGroup = this.#bindGroups.get(scene);
    if (!bindGroup) {
      bindGroup = this.#device.createBindGroup({
        label: 'tonemap',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: this.#uniforms } },
          { binding: 1, resource: scene },
        ],
      });
      this.#bindGroups.set(scene, bindGroup);
    }
    let pass: GPURenderPassEncoder | undefined;
    try {
      this.#attachment.view = canvas;
      pass = encoder.beginRenderPass(this.#desc);
      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#attachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }
}
