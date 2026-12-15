// Lazy `@arcward/worldgen` loader for the render worker (#6538, Refs #5374).
// `workers/render-boot.ts` statically imports `worldgen-link.ts`; everything here is
// worldgen-free at runtime so that Frame-1 closure stays off the `layers`, `worldgen-shared`
// and `worldgen-optin-shared` chunks. The worldgen surface (`worldgen-render-lazy.ts`) is
// fetched once, either when a consumer first needs it or shortly after the first pass list.
import type { RingSpec } from '@arcward/core';
import type * as RenderWorldgenModule from './worldgen-render-lazy.ts';

/** The lazily loaded render-worker worldgen surface. */
export type RenderWorldgen = typeof RenderWorldgenModule;

/** Where the render worker gets worldgen from: synchronously once loaded, or by loading it. */
export interface WorldgenSource {
  /** The loaded surface, or `null` while it has not finished loading. */
  now(): RenderWorldgen | null;
  /** Starts (or joins) the load; resolves with the surface. Never loads twice. */
  load(): Promise<RenderWorldgen>;
}

let loaded: RenderWorldgen | null = null;
let pending: Promise<RenderWorldgen> | null = null;

/** The production source: one cached dynamic import shared by every render-worker consumer. */
export const lazyRenderWorldgen: WorldgenSource = {
  now: () => loaded,
  load() {
    if (loaded) return Promise.resolve(loaded);
    pending ??= import('./worldgen-render-lazy.ts').then(
      (mod) => {
        loaded = mod;
        return mod;
      },
      (err: unknown) => {
        // Let a later consumer retry (e.g. after a transient chunk fetch failure).
        pending = null;
        throw err;
      },
    );
    return pending;
  },
};

/** `?flags=` id of the tree-of-life biosphere (mirrors worldgen `TREE_OF_LIFE_FLAG`). */
export const RENDER_TREE_OF_LIFE_FLAG = 'tree-of-life';

/**
 * Overview texture `[width, height]` for `spec`, identical to worldgen `overviewSize(spec)` at
 * its default `maxWidth` (parity-tested). Kept here so the overview band dispatch stays
 * synchronous on the render worker without loading worldgen first.
 */
export function renderOverviewSize(spec: RingSpec): readonly [width: number, height: number] {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('overviewSize: spec must be an object');
  }
  if (!Number.isFinite(spec.radiusM) || spec.radiusM <= 0) {
    throw new RangeError(`overviewSize: radiusM (${spec.radiusM}) must be finite and > 0`);
  }
  if (!Number.isFinite(spec.widthM) || spec.widthM <= 0) {
    throw new RangeError(`overviewSize: widthM (${spec.widthM}) must be finite and > 0`);
  }
  const width = spec.radiusM >= 1e10 ? 16384 : spec.radiusM >= 2e7 ? 8192 : 4096;
  const height = spec.widthM / spec.radiusM >= 0.03 ? 64 : 32;
  return [width, height];
}

/**
 * Splits `[0, height)` into up to `bands` contiguous row ranges, identical to worldgen
 * `splitOverviewRows` (parity-tested).
 */
export function renderOverviewRows(height: number, bands: number): [number, number][] {
  if (!Number.isSafeInteger(height) || height < 1) {
    throw new RangeError(`splitOverviewRows: height (${height}) must be a positive safe integer`);
  }
  if (!Number.isFinite(bands) || bands < 1) {
    throw new RangeError(`splitOverviewRows: bands (${bands}) must be >= 1`);
  }
  const n = Math.min(height, Math.floor(bands));
  const base = Math.floor(height / n);
  const rem = height % n;
  const out: [number, number][] = [];
  let start = 0;
  for (let i = 0; i < n; i++) {
    const end = start + base + (i < rem ? 1 : 0);
    if (end > start) out.push([start, end]);
    start = end;
  }
  return out;
}
