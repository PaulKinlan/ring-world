// Shared-worker global cleanup for `@arcward/render` Node tests (`nodeIsolate: false`, #4625/#4627).
// Many unit test files stub partial `GPUBufferUsage` / `GPUTextureUsage` / `GPUShaderStage` /
// `GPUMapMode` / `GPUColorWrite` globals at module top-level or via `vi.stubGlobal`. Clearing
// those globals in `afterAll` preserves every file's top-level setup across its own tests while
// ensuring the next test file in the same Node worker starts with a clean `globalThis`.
import { afterAll, vi } from 'vitest';

const WEBGPU_GLOBALS = [
  'GPUBufferUsage',
  'GPUTextureUsage',
  'GPUShaderStage',
  'GPUMapMode',
  'GPUColorWrite',
] as const;

afterAll(() => {
  vi.unstubAllGlobals();
  const g = globalThis as Record<string, unknown>;
  for (const key of WEBGPU_GLOBALS) {
    if (Object.hasOwn(g, key)) {
      delete g[key];
    }
  }
});
