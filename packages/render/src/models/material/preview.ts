// A test harness for the model material: draws an analytic shape (a sphere, or a small tower
// with a dome) with `modelSurface()` in one fragment shader, so the material is tested and
// shown without the model pass or any mesh. The light here is a fixed sun and sky for the
// harness only; in the game the model pass lights surfaces with the shared light model.
import { composeWgsl } from '../../wgsl/index.ts';
import { modelMaterialWgsl } from './material.wgsl.ts';
import { modelMaterialRolesWord } from './names.ts';
import {
  createModelMaterialBindGroupLayout,
  MODEL_MATERIAL_UNIFORM_BYTES,
  MODEL_MATERIAL_UNIFORM_FLOATS,
  type ModelMaterialParams,
  writeModelMaterialUniforms,
} from './uniforms.ts';

export type PreviewShape = 'sphere' | 'tower';

function previewWords(opts: {
  shape: PreviewShape;
  tintSeed?: number;
  width: number;
  height: number;
  materials?: readonly string[];
}): ArrayBuffer {
  const buf = new ArrayBuffer(16);
  const f = new Float32Array(buf);
  f[0] = opts.shape === 'sphere' ? 0 : 1;
  f[1] = opts.tintSeed ?? 0.5;
  f[2] = opts.width / opts.height;
  new Uint32Array(buf)[3] = opts.materials ? modelMaterialRolesWord(opts.materials) : 0;
  return buf;
}

const PREVIEW_WGSL = /* wgsl */ `
struct Preview {
  shape: f32, // 0 sphere, 1 tower
  tintSeed: f32,
  aspect: f32,
  roles: u32, // names.ts role word for the preview model
}
@group(0) @binding(0) var<uniform> preview: Preview;

struct VsOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> }

@vertex fn vs(@builtin(vertex_index) vi: u32) -> VsOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u)) * 2.0 - 1.0;
  var o: VsOut;
  o.pos = vec4<f32>(p, 0.0, 1.0);
  o.uv = p;
  return o;
}

fn sdBox(p: vec3<f32>, b: vec3<f32>, r: f32) -> f32 {
  let q = abs(p) - b + r;
  return length(max(q, vec3<f32>(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

fn sceneSd(p: vec3<f32>) -> f32 {
  if (preview.shape < 0.5) { return length(p - vec3<f32>(0.0, 1.0, 0.0)) - 1.0; }
  let body = sdBox(p - vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.6, 1.0, 0.6), 0.04);
  let plinth = sdBox(p - vec3<f32>(0.0, 0.12, 0.0), vec3<f32>(0.75, 0.12, 0.75), 0.03);
  let dome = length(p - vec3<f32>(0.0, 2.0, 0.0)) - 0.55;
  return min(min(body, plinth), dome);
}

fn sceneNormal(p: vec3<f32>) -> vec3<f32> {
  let e = vec2<f32>(0.002, 0.0);
  return normalize(vec3<f32>(
    sceneSd(p + e.xyy) - sceneSd(p - e.xyy),
    sceneSd(p + e.yxy) - sceneSd(p - e.yxy),
    sceneSd(p + e.yyx) - sceneSd(p - e.yyx)));
}

// Stand-ins for what the import tool bakes: material id, ambient occlusion and edge wear.
fn previewMasks(p: vec3<f32>, n: vec3<f32>) -> vec4<f32> {
  var id = 0u;
  var edge = 0.0;
  // Cheap ambient occlusion from the distance field.
  var occ = 0.0;
  for (var k = 1; k <= 4; k++) {
    let h = 0.06 * f32(k);
    occ += (h - sceneSd(p + n * h)) / h;
  }
  var ao = clamp(1.0 - occ * 0.3, 0.0, 1.0) * mix(0.55, 1.0, n.y * 0.5 + 0.5);
  if (preview.shape < 0.5) {
    let y = p.y;
    if (abs(y - 1.0) < 0.08) { id = 2u; } else if (y < 0.55) { id = 3u; } else if (y < 1.0) { id = 1u; }
    edge = max(1.0 - abs(abs(y - 1.0) - 0.08) / 0.05, 0.0) + max(1.0 - abs(y - 0.55) / 0.05, 0.0);
    edge += smoothstep(0.75, 0.95, abs(n.x)) * 0.0;
  } else {
    let q = abs(p - vec3<f32>(0.0, 1.0, 0.0));
    if (p.y < 0.25) {
      id = 5u; // stone plinth
      let e2 = max(abs(p.x), abs(p.z));
      edge = smoothstep(0.62, 0.74, e2) * smoothstep(0.12, 0.24, p.y);
    } else if (p.y > 2.0) {
      id = 3u; // metal dome
    } else {
      // Corner posts are metal, a band near the top is the secondary colour,
      // a window per face is glass with trim around it, a marking stripe at mid height.
      let corner = min(q.x, q.z) > 0.48;
      let side = max(q.x, q.z);
      let other = min(q.x, q.z);
      if (corner) { id = 3u; }
      else if (p.y > 1.7) { id = 1u; }
      else if (abs(p.y - 1.2) < 0.25 && other < 0.22) { id = select(4u, 7u, abs(p.y - 1.2) < 0.21 && other < 0.18); }
      else if (abs(p.y - 0.62) < 0.05) { id = 6u; }
      else if (p.y < 0.36) { id = 4u; }
      // Edges: box corners and the top rim.
      edge = smoothstep(0.5, 0.59, other) + smoothstep(1.93, 1.99, p.y) * smoothstep(0.5, 0.59, side);
    }
  }
  return vec4<f32>(f32(id) / 255.0, ao, clamp(edge, 0.0, 1.0), 0.0);
}

@fragment fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let ro = vec3<f32>(3.4, 2.4, 3.9);
  let ta = vec3<f32>(0.0, 1.05, 0.0);
  let fw = normalize(ta - ro);
  let rt = normalize(cross(fw, vec3<f32>(0.0, 1.0, 0.0)));
  let up = cross(rt, fw);
  let rd = normalize(fw * 2.2 + rt * in.uv.x * preview.aspect + up * in.uv.y);
  let sky = mix(vec3<f32>(0.55, 0.62, 0.7), vec3<f32>(0.22, 0.34, 0.55), clamp(rd.y * 2.0, 0.0, 1.0));
  var t = 0.0;
  var hit = false;
  for (var s = 0; s < 128; s++) {
    let d = sceneSd(ro + rd * t);
    if (d < 0.0008) { hit = true; break; }
    t += d;
    if (t > 20.0) { break; }
  }
  var col = sky;
  if (!hit && rd.y < 0.0) {
    col = vec3<f32>(0.18, 0.17, 0.15) * (1.0 - 0.3 * clamp(-rd.y, 0.0, 1.0));
  }
  if (hit) {
    let p = ro + rd * t;
    let n = sceneNormal(p);
    var si: ModelSurfaceInput;
    si.objPos = p;
    si.normal = n;
    si.up = vec3<f32>(0.0, 1.0, 0.0);
    si.masks = previewMasks(p, n);
    si.tintSeed = preview.tintSeed;
    si.roles = preview.roles;
    let s = modelSurface(si);
    // Harness light only: a sun, a sky term and a Schlick-ish specular.
    let l = normalize(vec3<f32>(0.55, 0.75, 0.35));
    let h = normalize(l - rd);
    let ndl = max(dot(n, l), 0.0);
    let f0 = mix(vec3<f32>(0.04), s.albedo, s.metallic);
    let spec = f0 * pow(max(dot(n, h), 0.0), mix(256.0, 4.0, s.roughness)) * (1.0 - s.roughness * 0.7);
    let diff = s.albedo * (1.0 - s.metallic);
    col = (diff * ndl * vec3<f32>(2.6, 2.45, 2.2) + spec * ndl * 3.0)
      + (diff + f0 * 0.4) * vec3<f32>(0.32, 0.38, 0.48) * s.occlusion;
  }
  col = col / (col + vec3<f32>(1.0)) * 1.25;
  return vec4<f32>(pow(clamp(col, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(1.0 / 2.2)), 1.0);
}
`;

/** The preview shader source (material bound at group 1). */
export function modelMaterialPreviewWgsl(): string {
  return composeWgsl(modelMaterialWgsl(1, 0), PREVIEW_WGSL);
}

export interface ModelMaterialPreview {
  readonly pipeline: GPURenderPipeline;
  /** Draws one view into an rgba8unorm texture of the given size and returns its pixels. */
  render(
    params: ModelMaterialParams,
    opts: {
      shape: PreviewShape;
      tintSeed?: number;
      width: number;
      height: number;
      /** The preview model's material names (ModelEntry.materials). Default: the eight base names. */
      materials?: readonly string[];
    },
  ): Promise<Uint8Array>;
  destroy(): void;
}

export async function createModelMaterialPreview(device: GPUDevice): Promise<ModelMaterialPreview> {
  const module = device.createShaderModule({
    label: 'model-material-preview',
    code: modelMaterialPreviewWgsl(),
  });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  if (errors.length > 0) {
    throw new Error(errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('; '));
  }
  const previewLayout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const materialLayout = createModelMaterialBindGroupLayout(device, 0);
  const pipeline = await device.createRenderPipelineAsync({
    label: 'model-material-preview',
    layout: device.createPipelineLayout({ bindGroupLayouts: [previewLayout, materialLayout] }),
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
    primitive: { topology: 'triangle-list' },
  });
  const previewBuf = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const materialBuf = device.createBuffer({
    size: MODEL_MATERIAL_UNIFORM_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const g0 = device.createBindGroup({
    layout: previewLayout,
    entries: [{ binding: 0, resource: { buffer: previewBuf } }],
  });
  const g1 = device.createBindGroup({
    layout: materialLayout,
    entries: [{ binding: 0, resource: { buffer: materialBuf } }],
  });
  const floats = new Float32Array(MODEL_MATERIAL_UNIFORM_FLOATS);

  return {
    pipeline,
    async render(params, opts) {
      writeModelMaterialUniforms(floats, params);
      device.queue.writeBuffer(materialBuf, 0, floats);
      device.queue.writeBuffer(previewBuf, 0, previewWords(opts));
      const tex = device.createTexture({
        size: [opts.width, opts.height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const bytesPerRow = Math.ceil((opts.width * 4) / 256) * 256;
      const read = device.createBuffer({
        size: bytesPerRow * opts.height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [
          { view: tex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, g0);
      pass.setBindGroup(1, g1);
      pass.draw(3);
      pass.end();
      enc.copyTextureToBuffer({ texture: tex }, { buffer: read, bytesPerRow }, [
        opts.width,
        opts.height,
      ]);
      device.queue.submit([enc.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(read.getMappedRange());
      const out = new Uint8Array(opts.width * opts.height * 4);
      for (let y = 0; y < opts.height; y++) {
        out.set(
          src.subarray(y * bytesPerRow, y * bytesPerRow + opts.width * 4),
          y * opts.width * 4,
        );
      }
      read.unmap();
      read.destroy();
      tex.destroy();
      return out;
    },
    destroy() {
      previewBuf.destroy();
      materialBuf.destroy();
    },
  };
}
