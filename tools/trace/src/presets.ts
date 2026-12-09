// What each preset records. Category names come from Chrome's tracing categories and
// the DevTools Performance panel's own list; unknown names are ignored by Chrome, so a
// category that is renamed upstream costs nothing but its data.

export type PresetName = 'light' | 'cpu' | 'gpu' | 'memory' | 'startup' | 'all';

export interface Preset {
  name: PresetName;
  about: string;
  categories: readonly string[];
  /** Periodic memory-infra dumps: none, light, or detailed, every `ms`. */
  memoryDumps?: { mode: 'light' | 'detailed'; ms: number };
  /** Trace buffer, KB. Bigger presets fill faster. */
  bufferKb: number;
}

/** What the DevTools Performance panel itself records, so the file opens there fully. */
const DEVTOOLS = [
  'blink.console',
  'blink.user_timing',
  'devtools.timeline',
  'disabled-by-default-devtools.timeline',
  'disabled-by-default-devtools.timeline.frame',
  'disabled-by-default-devtools.timeline.stack',
  'disabled-by-default-devtools.target-rundown',
  'disabled-by-default-devtools.v8-source-rundown',
  'disabled-by-default-devtools.v8-source-rundown-sources',
  'latencyInfo',
  'loading',
  'toplevel',
  'v8.execute',
  'v8',
] as const;

const CPU = [
  'disabled-by-default-v8.cpu_profiler',
  'disabled-by-default-v8.cpu_profiler.hires',
  'disabled-by-default-v8.compile',
  'v8.gc',
  'disabled-by-default-v8.gc',
  'toplevel.flow',
  'scheduler',
  'renderer.scheduler',
  'disabled-by-default-renderer.scheduler',
  'sequence_manager',
  'ipc',
  'mojom',
  'blink',
  'blink.worker',
  'worker',
] as const;

/** GPU process, Dawn (WebGPU), command buffers, compositor and display. */
const GPU = [
  'gpu',
  'gpu.service',
  'gpu.dawn',
  'disabled-by-default-gpu.dawn',
  'disabled-by-default-gpu.service',
  'disabled-by-default-gpu.device',
  'disabled-by-default-gpu_cmd_queue',
  'gpu.angle',
  'gpu.capture',
  'shaders',
  'viz',
  'disabled-by-default-viz.gpu_composite_time',
  'disabled-by-default-viz.surface_id_flow',
  'cc',
  'disabled-by-default-cc.debug.scheduler.frames',
  'benchmark',
  'webgpu',
] as const;

const MEMORY = [
  'disabled-by-default-memory-infra',
  'v8.gc',
  'disabled-by-default-v8.gc',
  'memory',
] as const;

const STARTUP = [
  'navigation',
  'browser',
  'startup',
  'disabled-by-default-network',
  'netlog',
  'net',
  'disabled-by-default-v8.compile',
  'blink.resource',
  'gpu.service',
  'disabled-by-default-gpu.dawn',
] as const;

const EXTRA = [
  'disabled-by-default-devtools.screenshot',
  'audio',
  'webaudio',
  'media',
  'input',
  'disabled-by-default-devtools.timeline.invalidationTracking',
] as const;

function union(...lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat())];
}

export const PRESETS: Record<PresetName, Preset> = {
  light: {
    name: 'light',
    about: 'What the DevTools Performance panel records. Small; for long runs.',
    categories: union(DEVTOOLS),
    bufferKb: 100_000,
  },
  cpu: {
    name: 'cpu',
    about: 'DevTools plus high-resolution V8 sampling, compiles, GC and thread scheduling.',
    categories: union(DEVTOOLS, CPU),
    bufferKb: 200_000,
  },
  gpu: {
    name: 'gpu',
    about: 'DevTools plus the GPU process, Dawn (WebGPU), command queues, compositor and display.',
    categories: union(DEVTOOLS, GPU),
    bufferKb: 200_000,
  },
  memory: {
    name: 'memory',
    about: 'DevTools plus detailed memory dumps every 2 s (JS heap, GPU, partitions) and GC.',
    categories: union(DEVTOOLS, MEMORY),
    memoryDumps: { mode: 'detailed', ms: 2000 },
    bufferKb: 200_000,
  },
  startup: {
    name: 'startup',
    about: 'DevTools plus navigation, network, script compiles and GPU start-up.',
    categories: union(DEVTOOLS, STARTUP),
    bufferKb: 100_000,
  },
  all: {
    name: 'all',
    about: 'Everything above, plus screenshots, audio, input and invalidation tracking. Large.',
    categories: union(DEVTOOLS, CPU, GPU, MEMORY, STARTUP, EXTRA),
    memoryDumps: { mode: 'detailed', ms: 2000 },
    bufferKb: 500_000,
  },
};

/** Applies `--categories a,b,-c`: adds `a` and `b`, removes `c`. */
export function withCategories(base: readonly string[], spec: string | undefined): string[] {
  const safeBase = Array.isArray(base) ? base : [];
  if (!spec) return [...safeBase];
  const out = new Set(safeBase);
  for (const raw of spec.split(',')) {
    const c = raw.trim();
    if (!c) continue;
    if (c.startsWith('-')) {
      const name = c.slice(1).trim();
      if (name) out.delete(name);
    } else {
      out.add(c);
    }
  }
  return [...out];
}

export function isPreset(s: string): s is PresetName {
  return Object.hasOwn(PRESETS, s);
}
