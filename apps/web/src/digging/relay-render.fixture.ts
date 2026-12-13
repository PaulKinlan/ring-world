// Browser test worker: observe the actual density buffers delivered to the render pass.
import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { attachDiggingRenderBridge, type DiggingPassTaker } from './render-bridge.ts';

const scope = self as unknown as WorkerScope;
const hooks = attachDiggingRenderBridge(scope);
const pass: DiggingPassTaker = {
  enqueueDensityChunk(key, _origin, chunk) {
    scope.postMessage({ key, chunk });
  },
  removeChunk(key) {
    scope.postMessage({ key });
    return true;
  },
  setDebugSeamOverlay() {},
};
scope.addEventListener('message', ({ data }) => {
  const spec = (data as { spec?: RingSpec }).spec;
  if (spec) hooks.onPasses?.([pass as unknown as RenderPass], spec);
});
