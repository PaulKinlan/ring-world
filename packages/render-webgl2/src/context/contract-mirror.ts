// Temporary local mirror of the Wave 61 additive `@arcward/core` contract staged in PR #7338
// (`contract-webgl2-backend`, Refs #7294). Delete this file and import directly from
// `@arcward/core` once PR #7338 lands on `main`.
import type { RenderInit, RenderToMain } from '@arcward/core';

type RenderBackendPreference = 'auto' | 'webgpu' | 'webgl2';
type ActiveRenderBackend = 'webgpu' | 'webgl2' | 'none';
export type RenderFallbackReason =
  | 'forced'
  | 'no-webgpu'
  | 'worker-unavailable'
  | 'no-adapter'
  | 'adapter-request'
  | 'device-create'
  | 'canvas-context'
  | 'device-lost'
  | 'webgl2-unavailable';

export const WebGl2Budgets = {
  targetFps: 30,
  maxDpr: 1.25,
  maxPixels: 518_400,
  maxDrawCalls: 80,
  maxVramMb: 32,
  maxTileSlots: 64,
  maxPropInstances: 1024,
  nearM: 0.25,
  farM: 65_536,
} as const;

export const RENDER_BACKEND_EVENT = 'render.backend';

export type WebGl2RenderInit = RenderInit & {
  backend?: RenderBackendPreference;
};

export type WebGl2RenderReadyMessage = Extract<RenderToMain, { type: 'ready' }> & {
  backend?: ActiveRenderBackend;
  fallbackReason?: RenderFallbackReason;
};
