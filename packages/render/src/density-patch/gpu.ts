import { DigMesherScratch, meshDensityChunk, packDigVertices } from '../digging/surface-nets.ts';
import { SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { field, splats } from './patch.ts';
import code from './patch.wgsl?raw';
import { camera, light, sky, star, type View } from './scene.ts';

const clock = () => performance.now();
export interface Frame {
  view: View;
  cut: boolean;
  mode: number;
  pan: number;
  step: 1 | 2;
}
export type Path = 'mesh' | 'splat';
const shadowSize = 512;

export function makePath(device: GPUDevice, canvas: HTMLCanvasElement, path: Path) {
  const disc = path === 'splat';
  const canvasContext = canvas.getContext('webgpu');
  if (!canvasContext) throw Error('WebGPU canvas unavailable');
  const context = canvasContext;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  const { width, height } = canvas;
  const timed = device.features.has('timestamp-query');
  const querySet = timed ? device.createQuerySet({ type: 'timestamp', count: 6 }) : null;
  function buffer(size: number, usage: number) {
    return device.createBuffer({ size, usage });
  }
  const resolve = timed ? buffer(48, GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC) : null;
  const read = timed ? buffer(48, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST) : null;
  const uniform = buffer(80, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  function depthView(w: number, h: number) {
    return device
      .createTexture({
        size: [w, h],
        format: SCENE_DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })
      .createView();
  }
  const shadow = depthView(shadowSize, shadowSize);
  const depth = depthView(width, height);
  const module = device.createShaderModule({ code });
  const stages = ['shadow', 'prepass', 'colour'].map((stage, i) => {
    const colour = i === 2;
    const pipeline = device.createRenderPipeline({
      label: `${path} ${stage}`,
      layout: 'auto',
      vertex: {
        module,
        entryPoint: path + (i === 0 ? 'Caster' : ''),
        buffers: [
          {
            arrayStride: disc ? 24 : 20,
            stepMode: disc ? 'instance' : 'vertex',
            attributes: [
              { format: 'float32x3', offset: 0, shaderLocation: 0 },
              { format: disc ? 'float32x3' : 'snorm8x4', offset: 12, shaderLocation: 1 },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: colour ? 'colour' : 'depth',
        targets: colour ? [{ format }] : [],
      },
      primitive: { topology: disc ? 'triangle-strip' : 'triangle-list' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: !colour,
        depthCompare: colour ? 'equal' : 'greater',
      },
    });
    const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: { buffer: uniform } }];
    if (colour) entries.push({ binding: 1, resource: shadow });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
    const descriptor: GPURenderPassDescriptor = {
      colorAttachments: [],
      depthStencilAttachment: {
        view: i === 0 ? shadow : depth,
        depthLoadOp: colour ? 'load' : 'clear',
        depthClearValue: 0,
        depthStoreOp: 'store',
      },
    };
    if (querySet)
      descriptor.timestampWrites = {
        querySet,
        beginningOfPassWriteIndex: i * 2,
        endOfPassWriteIndex: i * 2 + 1,
      };
    return { pipeline, group, descriptor, colour };
  });
  // Upper bounds for this fixed fixture (asserted on every rebuild). Allocate once.
  const vertices = buffer(4096 * (disc ? 24 : 20), GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);
  const indices = disc
    ? null
    : buffer(4096 * 6 * 4, GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST);
  const scratch = disc ? null : new DigMesherScratch();
  // One live canvas image plus private depth, shadow map, geometry, uniforms
  // and query buffers. Does not guess at driver/compositor copies.
  const gpuBytes =
    vertices.size +
    (indices?.size ?? 0) +
    uniform.size +
    (timed ? 96 : 0) +
    width * height * 8 +
    shadowSize ** 2 * 4;
  let cpuBytes = 0;
  let count = 0;
  let previous: Frame | undefined;
  async function draw(frame: Frame) {
    const start = clock();
    const { cut, step, view, mode, pan } = frame;
    const rebuild = previous?.cut !== cut || previous.step !== step;
    let buildMs = 0;
    if (rebuild) {
      const input = field(cut, step);
      const mesh = scratch ? meshDensityChunk(input, scratch) : null;
      const data = mesh ? packDigVertices(mesh) : splats(input);
      buildMs = clock() - start;
      cpuBytes = Math.max(
        cpuBytes,
        input.sdf.byteLength +
          input.material.byteLength +
          data.buffer.byteLength +
          (scratch
            ? Object.values(scratch).reduce(
                (n, v) => n + (ArrayBuffer.isView(v) ? v.byteLength : 0),
                0,
              )
            : 0),
      );
      if (
        data.byteLength > vertices.size ||
        (mesh && indices && mesh.indices.byteLength > indices.size)
      )
        throw Error('Patch exceeds reserved storage');
      device.queue.writeBuffer(
        vertices,
        0,
        data.buffer as ArrayBuffer,
        data.byteOffset,
        data.byteLength,
      );
      if (mesh && indices)
        device.queue.writeBuffer(
          indices,
          0,
          mesh.indices.buffer as ArrayBuffer,
          mesh.indices.byteOffset,
          mesh.indices.byteLength,
        );
      count = mesh ? mesh.indexCount : data.length / 6;
      previous = frame;
    }
    const { eye, forward } = camera(view, pan);
    device.queue.writeBuffer(
      uniform,
      0,
      new Float32Array([
        ...eye,
        width / height,
        ...forward,
        mode,
        ...light.sunDirLocal,
        step,
        ...star,
        1,
        ...sky,
        1,
      ]),
    );
    const encoder = device.createCommandEncoder();
    for (const { pipeline, group, descriptor, colour } of stages) {
      if (colour)
        descriptor.colorAttachments = [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: mode
              ? [0.15, 0.06, 0.12, 1]
              : [Math.sqrt(sky[0]), Math.sqrt(sky[1]), Math.sqrt(sky[2]), 1],
          },
        ];
      const pass = encoder.beginRenderPass(descriptor);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.setVertexBuffer(0, vertices);
      if (indices) {
        pass.setIndexBuffer(indices, 'uint32');
        pass.drawIndexed(count);
      } else pass.draw(4, count);
      pass.end();
    }
    if (querySet && resolve && read) {
      encoder.resolveQuerySet(querySet, 0, 6, resolve, 0);
      encoder.copyBufferToBuffer(resolve, 0, read, 0, 48);
    }
    device.queue.submit([encoder.finish()]);
    const submitMs = clock() - start - buildMs;
    await device.queue.onSubmittedWorkDone();
    const frameMs = clock() - start;
    const gpu: number[] = [];
    if (read) {
      await read.mapAsync(GPUMapMode.READ);
      const times = Array.from(new BigUint64Array(read.getMappedRange()));
      read.unmap();
      for (const [a, b] of [
        [0, 1],
        [2, 3],
        [4, 5],
        [0, 5],
      ] as const)
        gpu.push(Number((times[b] ?? 0n) - (times[a] ?? 0n)) / 1e6);
    }
    return { buildMs, submitMs, frameMs, gpu, cpuBytes, gpuBytes };
  }
  return { draw, path };
}
export type Renderer = ReturnType<typeof makePath>;
