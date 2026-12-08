// STAND-IN for startRenderWorker in @arcward/render (task render-core, #24) until it
// merges. Speaks the real protocol: takes `init`, clears the canvas with WebGPU every
// frame to a colour that follows the view and input snapshots (so the wiring is visible),
// and reports `ready`, `firstFrame` or `fatal`.
import {
  emptyInputState,
  emptyViewState,
  INPUT_SNAPSHOT_BYTES,
  type MainToRender,
  type RenderInit,
  type RenderToMain,
  readInput,
  readView,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { Channel, SnapshotReader } from '@arcward/transport';
import { asPort, nextFrame, startWorkerObs } from './worker-common.ts';

export function startRenderWorker(scope: WorkerScope): void {
  const main = new Channel<MainToRender, RenderToMain>(asPort(scope));
  // Registered now, not after the awaits below, so nothing sent meanwhile is lost.
  let canvas: OffscreenCanvas | undefined;
  let size: { width: number; height: number } | undefined;
  main.on('resize', (m) => {
    size = { width: Math.max(1, m.width), height: Math.max(1, m.height) };
    if (canvas) {
      canvas.width = size.width;
      canvas.height = size.height;
    }
  });
  main.on('setRing', () => {});
  main.on('setQuality', () => {});
  main.on('init', (m) => {
    canvas = m.canvas;
    if (size) {
      canvas.width = size.width;
      canvas.height = size.height;
    }
    startWorkerObs(scope, 'render', m.obs);
    run(scope, main, m).catch((e: unknown) => {
      obs.error(e);
      main.send({ v: 1, type: 'fatal', reason: String(e) });
    });
  });
}

async function run(
  scope: WorkerScope,
  main: Channel<MainToRender, RenderToMain>,
  init: RenderInit,
): Promise<void> {
  // Before the first await: copies that arrive meanwhile must find their reader.
  const view = new SnapshotReader(init.snapshots.view, {
    name: 'view',
    bytes: VIEW_SNAPSHOT_BYTES,
  });
  const input = new SnapshotReader(init.snapshots.input, {
    name: 'input',
    bytes: INPUT_SNAPSHOT_BYTES,
  });
  if (!view.shared) view.listen(init.snapshotPort);
  if (!input.shared) main.on('snapshot', (m) => input.receive(m));

  const gpu = (globalThis as { navigator?: { gpu?: GPU } }).navigator?.gpu;
  if (!gpu) throw new Error('WebGPU is not available in the render worker');
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('no WebGPU adapter');
  const device = await adapter.requestDevice();
  const ctx = init.canvas.getContext('webgpu');
  if (!ctx) throw new Error('no webgpu context on the canvas');
  const format = gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });
  const info = adapter.info;
  main.send({
    v: 1,
    type: 'ready',
    adapter: {
      vendor: info.vendor,
      architecture: info.architecture,
      description: info.description,
    },
    features: [...adapter.features],
  });

  const v = emptyViewState();
  const inp = emptyInputState();
  const frameHist = obs.hist('render.frame');
  let frames = 0;
  const frame = (): void => {
    const t0 = performance.now();
    obs.frame();
    view.read(readView, v);
    input.read(readInput, inp);
    const yaw = v.yaw + (inp.lookAccumX - v.lookConsumedX) * 0.002;
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [
        {
          view: ctx.getCurrentTexture().createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0.5 + 0.5 * Math.cos(yaw), g: 0.3, b: 0.5 + 0.5 * Math.sin(yaw), a: 1 },
        },
      ],
    });
    pass.end();
    device.queue.submit([enc.finish()]);
    // The second callback runs after the first frame was presented. (onSubmittedWorkDone
    // rejected with "A valid external Instance reference no longer exists" in headless
    // Chromium 143 in a worker, so it is not used here.)
    if (++frames === 2) main.send({ v: 1, type: 'firstFrame', ms: performance.now() });
    frameHist.add(performance.now() - t0);
    nextFrame(scope, frame);
  };
  // Draw the first frame straight away: in headless Chromium a worker's
  // requestAnimationFrame does not fire until its OffscreenCanvas has been drawn once.
  frame();
}
