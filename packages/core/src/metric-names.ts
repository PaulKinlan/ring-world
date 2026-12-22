// Names of the obs metrics that more than one package must agree on: the threads that
// record them and the HUD that draws them (decision 2026-12-08-hud-metric-names).
// Build names with the helpers below so a typo is a compile error, not an empty HUD row.
import type { FRAME_BUDGET_MS } from './budgets.ts';
import type { ThreadId } from './ids.ts';

/** Whole-frame CPU time of a thread that draws or prepares frames (hist, ms). */
export type FrameMetricName = `${ThreadId}.frame`;
/** One fixed tick of a thread that simulates (hist, ms). */
export type TickMetricName = `${ThreadId}.tick`;
/** One GPU pass, timestamp-query time (hist, ms). */
export type GpuPassMetricName = `gpu.${string}`;
/** One CPU phase inside the render thread's frame (hist, ms). Never `render.frame`. */
export type RenderPhaseMetricName = `render.${string}`;
/** Tile streaming counters (count, per second). */
export type TilesMetricName = `tiles.${string}`;
/** Memory figures (count, bytes). */
export type MemMetricName = `mem.${string}`;

/** The overlay's own update cost (hist, ms). */
export const UI_UPDATE_METRIC = 'ui.update';
/**
 * Time between one render-worker frame callback and the next (hist, ms): what the player
 * sees as frame rate. Held against the whole frame (16.6 ms), unlike `render.frame`, which
 * is the render thread's CPU work inside a frame.
 */
export const FRAME_INTERVAL_METRIC = 'render.interval';
/**
 * Sum of all GPU timestamped pass durations within a single rendered frame (hist, ms).
 * Held against the GPU frame budget (`FRAME_BUDGET_MS.gpu`). Distinct from individual
 * `gpu.<pass>` metrics so pass tables and debug overlays never double-count it.
 */
export const GPU_FRAME_METRIC = 'gpu.frame';
/**
 * Wall-clock GPU span (`maxEnd - minBegin` across all timestamped passes in a frame,
 * hist, ms). Held against `FRAME_BUDGET_MS.gpu`. Kept under `render.*` rather than
 * `gpu.*` so naive `name.startsWith('gpu.')` pass-summing consumers never double-count it.
 */
export const GPU_SPAN_METRIC = 'render.gpu_span';
/**
 * Structured boot/fallback telemetry event emitted once per session by the renderer
 * (`78-non-webgpu-mobile-fallback.md` §3.6, `32-telemetry-privacy.md`).
 * Event name only — never a render CPU phase histogram.
 */
export const RENDER_BACKEND_EVENT = 'render.backend';

export const frameMetric = (thread: ThreadId): FrameMetricName => `${thread}.frame`;
export const tickMetric = (thread: ThreadId): TickMetricName => `${thread}.tick`;
/**
 * `frame` and `tick` are reserved: `gpu.frame` is `GPU_FRAME_METRIC` and `.tick` is
 * reserved for whole-thread ticks, so no GPU pass may use them.
 */
export function gpuPassMetric(pass: string): GpuPassMetricName {
  if (pass === 'frame' || pass === 'tick' || pass === '') {
    throw new RangeError(`GPU pass name is reserved or empty: "${pass}"`);
  }
  return `gpu.${pass}`;
}
/**
 * `frame`, `tick`, `interval`, `gpu_span` and `backend` are reserved: `render.frame` is the
 * render thread's whole frame, `render.interval` is `FRAME_INTERVAL_METRIC`,
 * `render.gpu_span` is `GPU_SPAN_METRIC`, and `render.backend` is `RENDER_BACKEND_EVENT`.
 */
export function renderPhaseMetric(phase: string): RenderPhaseMetricName {
  if (
    phase === 'frame' ||
    phase === 'tick' ||
    phase === 'interval' ||
    phase === 'gpu_span' ||
    phase === 'backend' ||
    phase === ''
  ) {
    throw new RangeError(`render phase name is reserved or empty: "${phase}"`);
  }
  return `render.${phase}`;
}
export const tilesMetric = (what: string): TilesMetricName => `tiles.${what}`;
export const memMetric = (what: string): MemMetricName => `mem.${what}`;

export type FrameBudgetKey = keyof typeof FRAME_BUDGET_MS;

/** Which frame budget a thread's whole-frame or tick time is held against. */
export function threadBudgetKey(thread: ThreadId): FrameBudgetKey {
  if (thread === 'main') return 'mainThread';
  if (thread === 'render') return 'renderCpu';
  if (thread === 'sim') return 'sim';
  return 'total';
}

export type MetricClass =
  | { group: 'thread'; budget: FrameBudgetKey }
  | { group: 'gpuPass'; pass: string; budget: 'gpu' }
  | { group: 'renderPhase'; phase: string; budget: 'renderCpu' }
  | { group: 'counter'; bytes: boolean };

/**
 * Where a metric belongs, from its record kind, name and thread; null for names outside
 * the shared table (still recorded and sent, not drawn by the HUD).
 */
export function classifyMetric(
  kind: 'hist' | 'count',
  name: string,
  thread: ThreadId,
): MetricClass | null {
  if (kind === 'count') {
    if (name.startsWith('tiles.')) return { group: 'counter', bytes: false };
    if (name.startsWith('mem.')) return { group: 'counter', bytes: true };
    return null;
  }
  if (name === UI_UPDATE_METRIC) return { group: 'thread', budget: 'ui' };
  if (name === FRAME_INTERVAL_METRIC) {
    return thread === 'render' ? { group: 'thread', budget: 'total' } : null;
  }
  if (name === GPU_FRAME_METRIC || name === GPU_SPAN_METRIC) {
    return thread === 'render' ? { group: 'thread', budget: 'gpu' } : null;
  }
  if (name === RENDER_BACKEND_EVENT) return null;
  // Whole-thread names belong to the thread in their prefix and to nothing else, so a
  // `render.tick` or `render.frame` from another thread is never taken for a phase.
  if (name.endsWith('.frame') || name.endsWith('.tick')) {
    return name === `${thread}.frame` || name === `${thread}.tick`
      ? { group: 'thread', budget: threadBudgetKey(thread) }
      : null;
  }
  if (name.startsWith('gpu.') && name.length > 4) {
    return { group: 'gpuPass', pass: name.slice(4), budget: 'gpu' };
  }
  if (name.startsWith('render.') && name.length > 7) {
    return { group: 'renderPhase', phase: name.slice(7), budget: 'renderCpu' };
  }
  return null;
}
