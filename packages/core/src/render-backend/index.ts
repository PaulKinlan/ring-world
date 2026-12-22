// Renderer backend selection, fallback reasons, and WebGL2 mobile-tier budgets
// (design `78-non-webgpu-mobile-fallback.md` §3.2, §3.3, §3.6, §3.7).
// Keep top-level declarations side-effect-free (no `new Set` / `Object.freeze`) so
// unused exports tree-shake to 0 B from the WebGPU cold-boot bundle.

/** Requested renderer backend passed from main to the render worker in `RenderInit`. */
export type RenderBackendPreference = 'auto' | 'webgpu' | 'webgl2';

/** Concrete renderer backend active for the session (or `'none'` if all backends failed). */
export type ActiveRenderBackend = 'webgpu' | 'webgl2' | 'none';

/** Privacy-safe closed vocabulary describing why a renderer override or fallback occurred. */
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

/**
 * Fixed mobile-tier performance, resolution, memory, and standard-Z projection budgets
 * for `@arcward/render-webgl2` (design `78-non-webgpu-mobile-fallback.md` §3.3, §3.4, §3.7).
 */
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

/** Runtime guard for `RenderBackendPreference`. */
export function isRenderBackendPreference(value: unknown): value is RenderBackendPreference {
  return value === 'auto' || value === 'webgpu' || value === 'webgl2';
}

/** Runtime guard for `ActiveRenderBackend`. */
export function isActiveRenderBackend(value: unknown): value is ActiveRenderBackend {
  return value === 'webgpu' || value === 'webgl2' || value === 'none';
}

/** Runtime guard for `RenderFallbackReason`. */
export function isRenderFallbackReason(value: unknown): value is RenderFallbackReason {
  return (
    value === 'forced' ||
    value === 'no-webgpu' ||
    value === 'worker-unavailable' ||
    value === 'no-adapter' ||
    value === 'adapter-request' ||
    value === 'device-create' ||
    value === 'canvas-context' ||
    value === 'device-lost' ||
    value === 'webgl2-unavailable'
  );
}

/**
 * Parses an explicit `?renderer=webgl2|webgpu` URL query override.
 * Rejects absent, empty, or invalid strings (including `'auto'` and `'none'`) with `null`.
 */
export function parseRendererOverride(search: string): 'webgpu' | 'webgl2' | null {
  const values = new URLSearchParams(search).getAll('renderer');
  if (values.length === 0) return null;
  const raw = values[values.length - 1]?.trim().toLowerCase();
  if (raw === 'webgpu' || raw === 'webgl2') return raw;
  return null;
}
