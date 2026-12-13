// Browser test worker: observe the actual density buffers delivered to the render pass.
import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { attachDiggingRenderBridge, type DiggingPassTaker } from './render-bridge.ts';

const scope = self as unknown as WorkerScope;
const hooks = attachDiggingRenderBridge(scope);
const chunks = new Map();
const pass: DiggingPassTaker = {
  enqueueDensityChunk(key, _origin, chunk) {
    chunks.set(key, chunk);
  },
  removeChunk(key) {
    return chunks.delete(key);
  },
  setDebugSeamOverlay() {},
};
scope.addEventListener('message', ({ data }) => {
  const spec = (data as { spec?: RingSpec }).spec;
  if (!spec) return;
  hooks.onPasses?.([pass as unknown as RenderPass], spec);
  // Registered after the bridge: snapshot only once all removals/upserts have run.
  data.port.addEventListener('message', () => scope.postMessage(chunks));
});
