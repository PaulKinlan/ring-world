import { FRAME_UNIFORMS_WGSL, type FrameContext, PASS_ORDER, type RenderPass } from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../src/frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../src/frame/targets.ts';

const TURNTABLE_STAGE_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct StageUniforms {
  originDelta: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> stage: StageUniforms;

struct VIn {
  @location(0) pos: vec3<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldSU: vec2<f32>,
};

@vertex
fn vs(in: VIn) -> VOut {
  var out: VOut;
  let relPos = in.pos + stage.originDelta.xyz - frame.originToCamera.xyz;
  out.pos = frame.viewProj * vec4<f32>(relPos, 1.0);
  out.worldSU = in.pos.xy;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let p = in.worldSU;
  let r = length(p);
  // Subtle metric 1 m grid + 0.5 m subgrid + turntable plinth ring so grounded z = 0 feet read clearly.
  let g1 = abs(fract(p + 0.5) - 0.5);
  let line1 = 1.0 - smoothstep(0.014, 0.032, min(g1.x, g1.y));
  let g5 = abs(fract(p * 0.2 + 0.5) - 0.5);
  let line5 = 1.0 - smoothstep(0.008, 0.02, min(g5.x, g5.y));
  let discMask = 1.0 - smoothstep(10.2, 10.6, r);
  let ringRim = (1.0 - smoothstep(0.06, 0.14, abs(r - 2.4))) * discMask;
  let plinth = mix(vec3<f32>(0.11, 0.135, 0.11), vec3<f32>(0.19, 0.205, 0.22), discMask);
  var albedo = mix(plinth, vec3<f32>(0.34, 0.37, 0.41), line1 * 0.45 * discMask);
  albedo = mix(albedo, vec3<f32>(0.48, 0.52, 0.56), max(line5 * 0.5, ringRim * 0.7));

  let sunDir = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let ndl = max(sunDir.z, 0.0);
  let sunLit = frame.sunColor.rgb * ndl * sunVis * 0.85;
  let skyLit = mix(vec3<f32>(0.04, 0.055, 0.09), vec3<f32>(0.24, 0.30, 0.38), sunVis) + vec3<f32>(0.025, 0.03, 0.04);
  let fade = 1.0 - smoothstep(26.0, 44.0, r);
  let horizonCol = mix(vec3<f32>(0.02, 0.03, 0.055), vec3<f32>(0.28, 0.36, 0.46), sunVis);
  let col = mix(horizonCol, albedo * (sunLit + skyLit), fade);
  return vec4<f32>(col, 1.0);
}
`;

export function createTurntableStagePass(): RenderPass {
  let device: GPUDevice | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let layout: GPUBindGroupLayout | null = null;
  let vertexBuf: GPUBuffer | null = null;
  let indexBuf: GPUBuffer | null = null;
  let uniformBuf: GPUBuffer | null = null;
  let bindGroup: GPUBindGroup | null = null;
  let boundFrameUniforms: GPUBuffer | null = null;
  const deltaData = new Float32Array(4);
  const colorAtt: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const depthAtt: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  const passDesc: GPURenderPassDescriptor = {
    label: 'fauna-turntable-stage',
    colorAttachments: [colorAtt],
    depthStencilAttachment: depthAtt,
  };

  return {
    name: 'fauna-turntable-stage',
    order: PASS_ORDER.terrain,
    async init(dev: GPUDevice) {
      const extent = 48;
      const verts = new Float32Array([
        -extent,
        -extent,
        0,
        extent,
        -extent,
        0,
        extent,
        extent,
        0,
        -extent,
        extent,
        0,
      ]);
      const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
      vertexBuf = dev.createBuffer({
        label: 'fauna-stage-vb',
        size: verts.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(vertexBuf, 0, verts);
      indexBuf = dev.createBuffer({
        label: 'fauna-stage-ib',
        size: idx.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(indexBuf, 0, idx);
      uniformBuf = dev.createBuffer({
        label: 'fauna-stage-ub',
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      layout = dev.createBindGroupLayout({
        label: 'fauna-stage',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        ],
      });
      const mod = dev.createShaderModule({ label: 'fauna-stage', code: TURNTABLE_STAGE_WGSL });
      pipeline = await dev.createRenderPipelineAsync({
        label: 'fauna-stage',
        layout: dev.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: {
          module: mod,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: 12,
              attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
            },
          ],
        },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater-equal',
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      device = dev;
    },
    setRing() {},
    encode(ctx: FrameContext) {
      if (!device || !pipeline || !vertexBuf || !indexBuf || !uniformBuf || !layout) return;
      deltaData[0] = -ctx.origin.absS;
      deltaData[1] = -ctx.origin.u;
      deltaData[2] = -ctx.origin.h;
      deltaData[3] = 0;
      device.queue.writeBuffer(uniformBuf, 0, deltaData);

      if (!bindGroup || boundFrameUniforms !== ctx.frameUniforms) {
        bindGroup = device.createBindGroup({
          label: 'fauna-stage',
          layout,
          entries: [
            { binding: 0, resource: { buffer: ctx.frameUniforms } },
            { binding: 1, resource: { buffer: uniformBuf } },
          ],
        });
        boundFrameUniforms = ctx.frameUniforms;
      }

      const hifi = ctx as HifiFrameContext;
      const width = Math.floor(hifi.targets?.internalWidth ?? ctx.width);
      const height = Math.floor(hifi.targets?.internalHeight ?? ctx.height);
      const shared = hifi.sharedColorPass;
      if (shared) {
        const rp = shared.encoder;
        applySharedColorViewport(rp, width, height, ctx.width, ctx.height);
        rp.setPipeline(pipeline);
        rp.setBindGroup(0, bindGroup);
        rp.setVertexBuffer(0, vertexBuf);
        rp.setIndexBuffer(indexBuf, 'uint16');
        rp.drawIndexed(6);
      } else {
        colorAtt.view = ctx.colorView;
        depthAtt.view = ctx.depthView;
        const rp = ctx.encoder.beginRenderPass(passDesc);
        try {
          applySharedColorViewport(rp, width, height, ctx.width, ctx.height);
          rp.setPipeline(pipeline);
          rp.setBindGroup(0, bindGroup);
          rp.setVertexBuffer(0, vertexBuf);
          rp.setIndexBuffer(indexBuf, 'uint16');
          rp.drawIndexed(6);
        } finally {
          rp.end();
          colorAtt.view = undefined as unknown as GPUTextureView;
          depthAtt.view = undefined as unknown as GPUTextureView;
        }
      }
    },
    destroy() {
      vertexBuf?.destroy();
      indexBuf?.destroy();
      uniformBuf?.destroy();
      vertexBuf = null;
      indexBuf = null;
      uniformBuf = null;
      bindGroup = null;
      boundFrameUniforms = null;
      pipeline = null;
      layout = null;
      device = null;
    },
  };
}
