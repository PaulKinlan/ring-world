// Standalone Zero-Import WAT/WASM & Procedural Audio Synth Lab (Refs #736, #1844).
// Uses safe DOM APIs (createElement/createElementNS/textContent) only.
import { dsin, dsinBatch } from '../../packages/detmath/src/index.ts';
import { fbm2, fbm2Tile, type Octaves } from '../../packages/noise/src/index.ts';
import {
  batchOffsetsAndChordsTs,
  batchOffsetsAndChordsWasm,
} from '../../packages/sim/src/presence/wasm/index.ts';

export const MAX_WASM_BUDGET_BYTES = 4096;

export type KernelPackage =
  | 'audio'
  | 'detmath'
  | 'light'
  | 'noise'
  | 'render'
  | 'sim'
  | 'worldgen';

export const KERNEL_PACKAGES: readonly KernelPackage[] = [
  'audio',
  'detmath',
  'light',
  'noise',
  'render',
  'sim',
  'worldgen',
];

export interface WasmKernelEntry {
  readonly pkg: KernelPackage;
  readonly name: string;
  readonly path: string;
  readonly bytes: number;
}

/** Exact byte inventory of all 70 committed zero-import <= 4,096 B WAT/WASM kernels on main. */
export const WASM_KERNEL_INVENTORY: readonly WasmKernelEntry[] = [
  { pkg: 'audio', name: 'building', path: 'packages/audio/src/building/wasm/building-kernel.wasm', bytes: 1768 },
  { pkg: 'audio', name: 'chime', path: 'packages/audio/src/chimes/wasm/chime-kernel.wasm', bytes: 1347 },
  { pkg: 'audio', name: 'craft', path: 'packages/audio/src/craft/wasm/craft-kernel.wasm', bytes: 3047 },
  { pkg: 'audio', name: 'echo-stones', path: 'packages/audio/src/echo-stones/wasm/echo-stones-kernel.wasm', bytes: 2795 },
  { pkg: 'audio', name: 'fauna', path: 'packages/audio/src/fauna/wasm/fauna-kernel.wasm', bytes: 2946 },
  { pkg: 'audio', name: 'footsteps', path: 'packages/audio/src/footsteps/wasm/footsteps-kernel.wasm', bytes: 1761 },
  { pkg: 'audio', name: 'reverb', path: 'packages/audio/src/soundscape/wasm/reverb-kernel.wasm', bytes: 2364 },
  { pkg: 'audio', name: 'sting', path: 'packages/audio/src/stings/wasm/sting-kernel.wasm', bytes: 1277 },
  { pkg: 'audio', name: 'survival', path: 'packages/audio/src/survival/wasm/survival-kernel.wasm', bytes: 2306 },
  { pkg: 'audio', name: 'system-space', path: 'packages/audio/src/system-space/wasm/system-space-kernel.wasm', bytes: 2923 },
  { pkg: 'audio', name: 'transit', path: 'packages/audio/src/transit/wasm/transit-kernel.wasm', bytes: 3469 },
  { pkg: 'audio', name: 'weather', path: 'packages/audio/src/weather/wasm/weather-kernel.wasm', bytes: 3023 },

  { pkg: 'detmath', name: 'detmath-elem', path: 'packages/detmath/wasm/detmath-elem.wasm', bytes: 3300 },
  { pkg: 'detmath', name: 'detmath-pow', path: 'packages/detmath/wasm/detmath-pow.wasm', bytes: 2412 },
  { pkg: 'detmath', name: 'detmath-rempio2', path: 'packages/detmath/wasm/detmath-rempio2.wasm', bytes: 3067 },
  { pkg: 'detmath', name: 'detmath-trig', path: 'packages/detmath/wasm/detmath-trig.wasm', bytes: 1564 },

  { pkg: 'light', name: 'light', path: 'packages/light/src/wasm/light-kernel.wasm', bytes: 4052 },

  { pkg: 'noise', name: 'noise-fractal', path: 'packages/noise/wasm/noise-fractal.wasm', bytes: 3451 },
  { pkg: 'noise', name: 'noise-tile', path: 'packages/noise/wasm/noise-tile.wasm', bytes: 1986 },

  { pkg: 'render', name: 'building', path: 'packages/render/src/building/wasm/building-kernel.wasm', bytes: 2771 },
  { pkg: 'render', name: 'particles', path: 'packages/render/src/craft/wasm/particles-kernel.wasm', bytes: 4067 },
  { pkg: 'render', name: 'surface-nets', path: 'packages/render/src/digging/wasm/surface-nets.wasm', bytes: 4087 },
  { pkg: 'render', name: 'fauna-batch', path: 'packages/render/src/fauna/wasm/batch-kernel.wasm', bytes: 1603 },
  { pkg: 'render', name: 'inscriptions', path: 'packages/render/src/inscriptions/wasm/atlas-kernel.wasm', bytes: 1584 },
  { pkg: 'render', name: 'glb', path: 'packages/render/src/models/glb-wasm/glb-kernel.wasm', bytes: 979 },
  { pkg: 'render', name: 'cull-pack', path: 'packages/render/src/models/wasm/cull-pack-kernel.wasm', bytes: 1863 },
  { pkg: 'render', name: 'sky-overview', path: 'packages/render/src/sky/wasm/overview-kernel.wasm', bytes: 2947 },
  { pkg: 'render', name: 'terrain-cache', path: 'packages/render/src/terrain/cache-wasm/cache-kernel.wasm', bytes: 4058 },
  { pkg: 'render', name: 'terrain-select', path: 'packages/render/src/terrain/wasm/select-kernel.wasm', bytes: 4045 },
  { pkg: 'render', name: 'trees', path: 'packages/render/src/trees/wasm/trees-kernel.wasm', bytes: 2159 },
  { pkg: 'render', name: 'water-tiles', path: 'packages/render/src/water/wasm/tiles-kernel.wasm', bytes: 2577 },
  { pkg: 'render', name: 'mist', path: 'packages/render/src/waterfalls/wasm/mist-kernel.wasm', bytes: 2494 },
  { pkg: 'render', name: 'world-markings', path: 'packages/render/src/world-markings/wasm/atlas-kernel.wasm', bytes: 3684 },

  { pkg: 'sim', name: 'chord', path: 'packages/sim/src/craft/chord/wasm/chord-kernel.wasm', bytes: 3241 },
  { pkg: 'sim', name: 'craft', path: 'packages/sim/src/craft/wasm/craft-kernel.wasm', bytes: 3715 },
  { pkg: 'sim', name: 'ecology', path: 'packages/sim/src/ecology/wasm/ecology-kernel.wasm', bytes: 1736 },
  { pkg: 'sim', name: 'fauna', path: 'packages/sim/src/fauna/wasm/fauna-kernel.wasm', bytes: 2518 },
  { pkg: 'sim', name: 'capsule', path: 'packages/sim/src/player/wasm/capsule-kernel.wasm', bytes: 3712 },
  { pkg: 'sim', name: 'presence', path: 'packages/sim/src/presence/wasm/presence-kernel.wasm', bytes: 1186 },
  { pkg: 'sim', name: 'replay-codec', path: 'packages/sim/src/replay/wasm/codec-kernel.wasm', bytes: 2007 },
  { pkg: 'sim', name: 'system-space', path: 'packages/sim/src/system-space/wasm/space-kernel.wasm', bytes: 4068 },
  { pkg: 'sim', name: 'thermals', path: 'packages/sim/src/thermals/wasm/thermals-kernel.wasm', bytes: 1740 },

  { pkg: 'worldgen', name: 'caves', path: 'packages/worldgen/src/caves/wasm/caves-kernel.wasm', bytes: 2586 },
  { pkg: 'worldgen', name: 'climate', path: 'packages/worldgen/src/climate/wasm/climate-kernel.wasm', bytes: 3980 },
  { pkg: 'worldgen', name: 'ecology-step', path: 'packages/worldgen/src/ecology/wasm/ecology-step-kernel.wasm', bytes: 2645 },
  { pkg: 'worldgen', name: 'fauna-place', path: 'packages/worldgen/src/fauna/wasm/fauna-place-kernel.wasm', bytes: 3164 },
  { pkg: 'worldgen', name: 'features-grid', path: 'packages/worldgen/src/features/wasm/features-grid-kernel.wasm', bytes: 3543 },
  { pkg: 'worldgen', name: 'features-probe', path: 'packages/worldgen/src/features/wasm/features-probe-kernel.wasm', bytes: 4086 },
  { pkg: 'worldgen', name: 'placement-noise', path: 'packages/worldgen/src/life/placement/wasm/placement-noise.wasm', bytes: 3710 },
  { pkg: 'worldgen', name: 'placement-pass1', path: 'packages/worldgen/src/life/placement/wasm/placement-pass1.wasm', bytes: 3082 },
  { pkg: 'worldgen', name: 'frond', path: 'packages/worldgen/src/life/shapes/wasm/frond-kernel.wasm', bytes: 3130 },
  { pkg: 'worldgen', name: 'shapes', path: 'packages/worldgen/src/life/shapes/wasm/shapes-kernel.wasm', bytes: 4001 },
  { pkg: 'worldgen', name: 'assemblage', path: 'packages/worldgen/src/life/tree-of-life/wasm/assemblage-kernel.wasm', bytes: 685 },
  { pkg: 'worldgen', name: 'lineage', path: 'packages/worldgen/src/life/tree-of-life/wasm/lineage-kernel.wasm', bytes: 4091 },
  { pkg: 'worldgen', name: 'species', path: 'packages/worldgen/src/life/tree-of-life/wasm/species-kernel.wasm', bytes: 3626 },
  { pkg: 'worldgen', name: 'glyphs', path: 'packages/worldgen/src/lore/wasm/glyphs-kernel.wasm', bytes: 2991 },
  { pkg: 'worldgen', name: 'overview-plants', path: 'packages/worldgen/src/overview/plants/wasm/plants-kernel.wasm', bytes: 1943 },
  { pkg: 'worldgen', name: 'inland-water', path: 'packages/worldgen/src/overview/preview/wasm/inland-water-kernel.wasm', bytes: 1271 },
  { pkg: 'worldgen', name: 'overview', path: 'packages/worldgen/src/overview/wasm/overview-kernel.wasm', bytes: 2778 },
  { pkg: 'worldgen', name: 'terrain-scalar', path: 'packages/worldgen/src/terrain/wasm/scalar-kernel.wasm', bytes: 3329 },
  { pkg: 'worldgen', name: 'terrain', path: 'packages/worldgen/src/terrain/wasm/terrain-kernel.wasm', bytes: 3908 },
  { pkg: 'worldgen', name: 'transit', path: 'packages/worldgen/src/transit/wasm/transit-kernel.wasm', bytes: 2543 },
  { pkg: 'worldgen', name: 'volume-base', path: 'packages/worldgen/src/volume/wasm/base-kernel.wasm', bytes: 3908 },
  { pkg: 'worldgen', name: 'volume', path: 'packages/worldgen/src/volume/wasm/volume-kernel.wasm', bytes: 2261 },
  { pkg: 'worldgen', name: 'water-carve', path: 'packages/worldgen/src/water/carve/wasm/carve-kernel.wasm', bytes: 2137 },
  { pkg: 'worldgen', name: 'water-fine', path: 'packages/worldgen/src/water/fine/wasm/fine-kernel.wasm', bytes: 3631 },
  { pkg: 'worldgen', name: 'water-network', path: 'packages/worldgen/src/water/network/wasm/network-kernel.wasm', bytes: 2853 },
  { pkg: 'worldgen', name: 'water-ground', path: 'packages/worldgen/src/water/wasm/water-ground-kernel.wasm', bytes: 3802 },
  { pkg: 'worldgen', name: 'weather-point', path: 'packages/worldgen/src/weather/wasm/point-kernel.wasm', bytes: 3913 },
  { pkg: 'worldgen', name: 'weather-band', path: 'packages/worldgen/src/weather/wasm/weather-band-kernel.wasm', bytes: 1142 },
];

export interface KernelSummary {
  readonly count: number;
  readonly totalBytes: number;
  readonly maxBytes: number;
  readonly allWithinBudget: boolean;
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function filterKernels(
  pkg: KernelPackage | 'all',
  list: readonly WasmKernelEntry[] = WASM_KERNEL_INVENTORY,
): readonly WasmKernelEntry[] {
  if (!Array.isArray(list)) return [];
  if (pkg === 'all') return list;
  return list.filter((k) => isPlainRecord(k) && k.pkg === pkg);
}

export function summarizeKernels(list: readonly WasmKernelEntry[]): KernelSummary {
  if (!Array.isArray(list)) {
    return { count: 0, totalBytes: 0, maxBytes: 0, allWithinBudget: true };
  }
  let count = 0;
  let totalBytes = 0;
  let maxBytes = 0;
  let allWithinBudget = true;
  for (const k of list) {
    if (!isPlainRecord(k)) {
      allWithinBudget = false;
      continue;
    }
    count += 1;
    const rawBytes = ownProp(k, 'bytes');
    if (typeof rawBytes !== 'number' || !Number.isFinite(rawBytes) || rawBytes < 0) {
      allWithinBudget = false;
      continue;
    }
    totalBytes += rawBytes;
    if (rawBytes > maxBytes) maxBytes = rawBytes;
    if (rawBytes > MAX_WASM_BUDGET_BYTES) allWithinBudget = false;
  }
  return { count, totalBytes, maxBytes, allWithinBudget };
}

export interface BenchmarkResult {
  readonly id: string;
  readonly label: string;
  readonly wasmMs: number;
  readonly tsMs: number;
  readonly speedup: number;
  readonly maxAbsDiff: number;
}

export function runWasmBenchmarks(
  opts: { readonly now?: () => number; readonly rounds?: number } = {},
): readonly BenchmarkResult[] {
  const safeOpts = isPlainRecord(opts) ? opts : {};
  const rawNow = ownProp(safeOpts, 'now');
  const now = typeof rawNow === 'function' ? (rawNow as () => number) : () => performance.now();
  const rawRounds = ownProp(safeOpts, 'rounds');
  const rounds =
    typeof rawRounds === 'number' && Number.isFinite(rawRounds)
      ? Math.max(1, Math.min(500, Math.floor(rawRounds)))
      : 20;

  const measure = (fn: () => void, iters: number): number => {
    fn();
    const t0 = now();
    for (let i = 0; i < iters; i++) fn();
    const elapsed = Math.max(0.0001, now() - t0);
    return elapsed / iters;
  };

  // 1. @arcward/detmath: batched dsinBatch(4096) vs scalar dsin loop
  const detN = 4096;
  const detIn = new Float64Array(detN);
  const detOutW = new Float64Array(detN);
  const detOutT = new Float64Array(detN);
  for (let i = 0; i < detN; i++) detIn[i] = i * 0.013;
  const detWasm = measure(() => dsinBatch(detIn, detOutW), rounds * 4);
  const detTs = measure(() => {
    for (let i = 0; i < detN; i++) detOutT[i] = dsin(detIn[i] ?? 0);
  }, rounds * 4);
  let detDiff = 0;
  for (let i = 0; i < detN; i++) {
    const d = Math.abs((detOutW[i] ?? 0) - (detOutT[i] ?? 0));
    if (d > detDiff) detDiff = d;
  }

  // 2. @arcward/noise: 65x65 8-octave fbm2Tile WASM vs scalar fbm2 grid
  const oct: Octaves = { octaves: 8, lacunarity: 2, gain: 0.5, firstPeriodX: 16, firstPeriodY: 16 };
  const tileSize = 65;
  const tileW = new Float64Array(tileSize * tileSize);
  const tileT = new Float64Array(tileSize * tileSize);
  const noiseWasm = measure(
    () => fbm2Tile(1337, 0, 0, 0.125, 0.125, tileSize, tileSize, oct, tileW),
    rounds,
  );
  const noiseTs = measure(() => {
    for (let y = 0; y < tileSize; y++) {
      for (let x = 0; x < tileSize; x++) {
        tileT[y * tileSize + x] = fbm2(1337, x * 0.125, y * 0.125, oct);
      }
    }
  }, rounds);
  let noiseDiff = 0;
  for (let i = 0; i < tileW.length; i++) {
    const d = Math.abs((tileW[i] ?? 0) - (tileT[i] ?? 0));
    if (d > noiseDiff) noiseDiff = d;
  }

  // 3. @arcward/sim: presence batchOffsetsAndChordsWasm(1024) vs TS reference
  const presN = 1024;
  const sN = new Float64Array(presN);
  const uN = new Float64Array(presN);
  const pW = new Float64Array(presN);
  const cW = new Float64Array(presN);
  const pT = new Float64Array(presN);
  const cT = new Float64Array(presN);
  for (let i = 0; i < presN; i++) {
    sN[i] = (i * 0.618) % 1;
    uN[i] = ((i % 200) - 100) / 100;
  }
  const presWasm = measure(
    () => batchOffsetsAndChordsWasm(presN, 1e7, 5000, 0.25, 10, sN, uN, pW, cW),
    rounds * 4,
  );
  const presTs = measure(
    () => batchOffsetsAndChordsTs(presN, 1e7, 5000, 0.25, 10, sN, uN, pT, cT),
    rounds * 4,
  );
  let presDiff = 0;
  for (let i = 0; i < presN; i++) {
    const dp = Math.abs((pW[i] ?? 0) - (pT[i] ?? 0));
    const dc = Math.abs((cW[i] ?? 0) - (cT[i] ?? 0));
    if (dp > presDiff) presDiff = dp;
    if (dc > presDiff) presDiff = dc;
  }

  return [
    {
      id: 'detmath-sin',
      label: '@arcward/detmath · dsinBatch(4096)',
      wasmMs: detWasm,
      tsMs: detTs,
      speedup: detTs / detWasm,
      maxAbsDiff: detDiff,
    },
    {
      id: 'noise-fbm-tile',
      label: '@arcward/noise · fbm2Tile(65×65, 8 oct)',
      wasmMs: noiseWasm,
      tsMs: noiseTs,
      speedup: noiseTs / noiseWasm,
      maxAbsDiff: noiseDiff,
    },
    {
      id: 'sim-presence-chord',
      label: '@arcward/sim · presence batch(1024)',
      wasmMs: presWasm,
      tsMs: presTs,
      speedup: presTs / presWasm,
      maxAbsDiff: presDiff,
    },
  ];
}

export interface AudioPresetSpec {
  readonly id: string;
  readonly label: string;
  readonly baseHz: number;
  readonly harmonics: readonly number[];
  readonly caption: string;
}

export const AUDIO_PRESETS: readonly AudioPresetSpec[] = [
  {
    id: 'wind',
    label: 'Rim Wind',
    baseHz: 110,
    harmonics: [1, 1.5],
    caption: 'Procedural breeze bed across basalt escarpments.',
  },
  {
    id: 'chimes',
    label: 'Arch Chimes',
    baseHz: 392,
    harmonics: [1, 1.498, 2.25],
    caption: 'Resonant metallic tube intervals tuned to fifths.',
  },
  {
    id: 'echo-stones',
    label: 'Echo-Stones',
    baseHz: 261.63,
    harmonics: [1, 1.25, 1.5],
    caption: 'Harmonic Builder stone chime pulse.',
  },
  {
    id: 'weather',
    label: 'Terminator Rain',
    baseHz: 196,
    harmonics: [1, 2.0, 3.0],
    caption: 'Convective shower hiss and low sub-cloud shimmer.',
  },
  {
    id: 'craft',
    label: 'Chord Drive',
    baseHz: 146.83,
    harmonics: [1, 1.333, 2.0],
    caption: 'Harmonic flycycle & skiff propulsion tone.',
  },
  {
    id: 'fauna',
    label: 'Soaring Gliders',
    baseHz: 523.25,
    harmonics: [1, 1.189],
    caption: 'Distant high-altitude glider call over the arch.',
  },
];

export interface AudioPreviewController {
  play(id: string): boolean;
  stop(): void;
  toggleMute(): boolean;
  state(): { activeId: string | null; muted: boolean; caption: string };
  dispose(): void;
}

export function createAudioPreviewController(
  opts: {
    readonly onStateChange?: (st: {
      activeId: string | null;
      muted: boolean;
      caption: string;
    }) => void;
    readonly AudioCtor?: typeof AudioContext | null;
  } = {},
): AudioPreviewController {
  const safeOpts = isPlainRecord(opts) ? opts : {};
  const rawOnStateChange = ownProp(safeOpts, 'onStateChange');
  const onStateChange =
    typeof rawOnStateChange === 'function'
      ? (rawOnStateChange as (st: {
          activeId: string | null;
          muted: boolean;
          caption: string;
        }) => void)
      : undefined;
  const hasExplicitAudioCtor = Object.hasOwn(safeOpts, 'AudioCtor');
  const explicitAudioCtor = hasExplicitAudioCtor
    ? (safeOpts.AudioCtor as typeof AudioContext | null | undefined)
    : undefined;

  let activeId: string | null = null;
  let muted = false;
  let caption = 'Audio idle. Click any procedural deck button to audition.';
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let activeOscs: OscillatorNode[] = [];
  let disposed = false;

  const notify = (): void => {
    if (!onStateChange) return;
    try {
      onStateChange({ activeId, muted, caption });
    } catch {
      // Isolate UI state listeners so audio teardown/playback cannot throw.
    }
  };

  const closeCtxSafe = (target: AudioContext): void => {
    try {
      const result = target.close();
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        void (result as Promise<unknown>).catch(() => {});
      }
    } catch {
      // Ignore close errors.
    }
  };

  const stopVoices = (): void => {
    for (const osc of activeOscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Ignore already stopped oscillators.
      }
    }
    activeOscs = [];
  };

  const stop = (): void => {
    if (disposed) return;
    stopVoices();
    activeId = null;
    caption = muted ? 'Muted · Audio stopped.' : 'Audio stopped.';
    notify();
  };

  const play = (id: string): boolean => {
    if (disposed || typeof id !== 'string') return false;
    const preset = AUDIO_PRESETS.find((p) => p.id === id);
    if (!preset) return false;
    stopVoices();
    activeId = preset.id;
    caption = muted ? `Muted · ${preset.caption}` : `Playing: ${preset.caption}`;

    const Ctor =
      explicitAudioCtor === undefined && !hasExplicitAudioCtor
        ? typeof globalThis !== 'undefined'
          ? (globalThis as { AudioContext?: typeof AudioContext }).AudioContext
          : undefined
        : explicitAudioCtor;
    if (typeof Ctor === 'function') {
      let createdCtx: AudioContext | null = null;
      try {
        if (!ctx) {
          createdCtx = new Ctor();
          const gainNode = createdCtx.createGain();
          gainNode.gain.value = muted ? 0 : 0.12;
          gainNode.connect(createdCtx.destination);
          ctx = createdCtx;
          masterGain = gainNode;
          createdCtx = null;
        }
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          const resumed = ctx.resume();
          if (resumed && typeof (resumed as Promise<unknown>).catch === 'function') {
            void (resumed as Promise<unknown>).catch(() => {});
          }
        }
        const oscs: OscillatorNode[] = [];
        for (const mult of preset.harmonics) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = preset.baseHz * mult;
          gain.gain.value = 0.25 / preset.harmonics.length;
          osc.connect(gain);
          if (masterGain) gain.connect(masterGain);
          osc.start();
          oscs.push(osc);
        }
        activeOscs = oscs;
      } catch {
        if (createdCtx) {
          closeCtxSafe(createdCtx);
        }
        // Audio hardware absent or blocked; caption state still updates cleanly.
      }
    }
    notify();
    return true;
  };

  const toggleMute = (): boolean => {
    if (disposed) return muted;
    muted = !muted;
    if (masterGain) {
      masterGain.gain.value = muted ? 0 : 0.12;
    }
    if (activeId) {
      const preset = AUDIO_PRESETS.find((p) => p.id === activeId);
      caption = muted
        ? `Muted · ${preset?.caption ?? ''}`
        : `Playing: ${preset?.caption ?? ''}`;
    } else {
      caption = muted ? 'Audio muted.' : 'Audio unmuted.';
    }
    notify();
    return muted;
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    stopVoices();
    activeId = null;
    if (ctx) {
      closeCtxSafe(ctx);
      ctx = null;
      masterGain = null;
    }
  };

  return {
    play,
    stop,
    toggleMute,
    state: () => ({ activeId, muted, caption }),
    dispose,
  };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Builds a safe SVG bar chart comparing kernel byte sizes against the 4,096 B cap. */
export function renderBudgetChartSvg(
  doc: Document,
  entries: readonly WasmKernelEntry[],
): SVGSVGElement {
  const safeEntries = Array.isArray(entries) ? entries : [];
  const width = 920;
  const height = 220;
  const padL = 44;
  const padR = 16;
  const padT = 20;
  const padB = 30;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxVal = 4400;

  const svg = doc.createElementNS(SVG_NS, 'svg') as unknown as SVGSVGElement;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'lab-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute(
    'aria-label',
    `Byte size chart of ${safeEntries.length} WASM kernels relative to ${MAX_WASM_BUDGET_BYTES} byte cap`,
  );

  // 4,096 B budget reference line.
  const capY = padT + innerH * (1 - MAX_WASM_BUDGET_BYTES / maxVal);
  const capLine = doc.createElementNS(SVG_NS, 'line');
  capLine.setAttribute('x1', String(padL));
  capLine.setAttribute('x2', String(width - padR));
  capLine.setAttribute('y1', capY.toFixed(1));
  capLine.setAttribute('y2', capY.toFixed(1));
  capLine.setAttribute('stroke', '#f2b33d');
  capLine.setAttribute('stroke-width', '1.5');
  capLine.setAttribute('stroke-dasharray', '5 4');
  svg.appendChild(capLine);

  const capLabel = doc.createElementNS(SVG_NS, 'text');
  capLabel.setAttribute('x', String(padL + 6));
  capLabel.setAttribute('y', String(capY - 5));
  capLabel.setAttribute('fill', '#f2b33d');
  capLabel.setAttribute('font-size', '11');
  capLabel.textContent = `Sync limit: ${MAX_WASM_BUDGET_BYTES} B`;
  svg.appendChild(capLabel);

  const n = Math.max(1, safeEntries.length);
  const step = innerW / n;
  const barW = Math.max(2, step - 2);
  for (let i = 0; i < safeEntries.length; i++) {
    const k = safeEntries[i];
    if (!isPlainRecord(k)) continue;
    const rawBytes = ownProp(k, 'bytes');
    const safeBytes =
      typeof rawBytes === 'number' && Number.isFinite(rawBytes) && rawBytes >= 0 ? rawBytes : 0;
    const clampedBytes = Math.min(maxVal, safeBytes);
    const h = Math.max(2, (clampedBytes / maxVal) * innerH);
    const x = padL + i * step;
    const y = padT + innerH - h;
    const rect = doc.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', x.toFixed(1));
    rect.setAttribute('y', y.toFixed(1));
    rect.setAttribute('width', barW.toFixed(1));
    rect.setAttribute('height', h.toFixed(1));
    rect.setAttribute('rx', '1');
    const within =
      typeof rawBytes === 'number' &&
      Number.isFinite(rawBytes) &&
      rawBytes >= 0 &&
      rawBytes <= MAX_WASM_BUDGET_BYTES;
    rect.setAttribute('fill', within ? '#4db8a8' : '#e06c75');
    const title = doc.createElementNS(SVG_NS, 'title');
    title.textContent = `${String(k.pkg)}/${String(k.name)}: ${safeBytes} B`;
    rect.appendChild(title);
    svg.appendChild(rect);
  }

  return svg;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Mounts the interactive lab into `#app` and wires bfcache `pagehide`/`pageshow` teardown. */
export function mountWasmAudioLab(doc: Document, win: Window, mountEl: HTMLElement): () => void {
  if (!doc || !win || !mountEl) return () => {};
  let activePkg: KernelPackage | 'all' = 'all';
  let disposed = false;
  const cleanups: Array<() => void> = [];

  const listen = (target: EventTarget, type: string, fn: EventListener): void => {
    target.addEventListener(type, fn);
    cleanups.push(() => {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(type, fn);
      }
    });
  };

  const headerPanel = el(doc, 'section', { class: 'lab-panel' });
  const header = el(doc, 'div', { class: 'lab-header' });
  header.append(
    el(doc, 'h1', { class: 'lab-title' }, 'Arcward WAT/WASM & Procedural Audio Lab'),
    el(doc, 'span', { class: 'lab-status' }, `${WASM_KERNEL_INVENTORY.length} kernels <= 4,096 B`),
  );
  headerPanel.append(
    header,
    el(
      doc,
      'p',
      { class: 'lab-sub' },
      'Inspect every zero-import WebAssembly microkernel byte budget, benchmark live WASM vs TS loops, and audition opt-in WebAudio engines.',
    ),
  );

  // Section 1: Kernel byte-budget SVG chart
  const chartPanel = el(doc, 'section', {
    class: 'lab-panel',
    'aria-label': 'WAT/WASM byte budget chart',
  });
  const filterRow = el(doc, 'div', { class: 'lab-row' });
  const filterButtons = new Map<KernelPackage | 'all', HTMLButtonElement>();
  const chartSummary = el(doc, 'p', {
    class: 'lab-status',
    role: 'status',
    'aria-live': 'polite',
  });
  const chartWrap = el(doc, 'div', { class: 'lab-chart-wrap' });

  const syncChart = (): void => {
    if (disposed) return;
    const filtered = filterKernels(activePkg);
    const sum = summarizeKernels(filtered);
    chartSummary.textContent = `${sum.count} kernels · ${sum.totalBytes.toLocaleString('en-US')} B total · max ${sum.maxBytes} B (limit ${MAX_WASM_BUDGET_BYTES} B)`;
    for (const [k, btn] of filterButtons) {
      btn.setAttribute('aria-pressed', k === activePkg ? 'true' : 'false');
    }
    chartWrap.replaceChildren(renderBudgetChartSvg(doc, filtered));
  };

  for (const pkg of ['all', ...KERNEL_PACKAGES] as const) {
    const btn = el(
      doc,
      'button',
      { type: 'button', class: 'lab-btn', 'aria-pressed': pkg === 'all' ? 'true' : 'false' },
      pkg === 'all' ? 'All (70)' : pkg,
    );
    listen(btn, 'click', () => {
      activePkg = pkg;
      syncChart();
    });
    filterButtons.set(pkg, btn);
    filterRow.append(btn);
  }
  chartPanel.append(filterRow, chartSummary, chartWrap);

  // Section 2: Live WASM vs TS Benchmark Runner
  const benchPanel = el(doc, 'section', {
    class: 'lab-panel',
    'aria-label': 'Live WASM benchmark runner',
  });
  const benchHead = el(doc, 'div', { class: 'lab-header' });
  const runBenchBtn = el(
    doc,
    'button',
    { type: 'button', class: 'lab-btn' },
    'Run Live WASM vs TS Benchmark',
  );
  const benchStatus = el(
    doc,
    'span',
    { class: 'lab-status', role: 'status', 'aria-live': 'polite' },
    'Ready to run in-browser benchmarks.',
  );
  benchHead.append(runBenchBtn, benchStatus);
  const benchGrid = el(doc, 'div', { class: 'lab-grid' });

  const renderBenchResults = (results: readonly BenchmarkResult[]): void => {
    const cards: HTMLElement[] = [];
    for (const r of results) {
      const card = el(doc, 'div', { class: 'lab-card' });
      card.append(
        el(doc, 'strong', {}, r.label),
        el(
          doc,
          'span',
          {},
          `WASM: ${r.wasmMs.toFixed(4)} ms · TS: ${r.tsMs.toFixed(4)} ms · ${r.speedup.toFixed(2)}×`,
        ),
        el(doc, 'span', {}, `Max abs diff: ${r.maxAbsDiff.toExponential(1)}`),
      );
      cards.push(card);
    }
    benchGrid.replaceChildren(...cards);
  };

  listen(runBenchBtn, 'click', () => {
    if (disposed) return;
    const results = runWasmBenchmarks();
    renderBenchResults(results);
    benchStatus.textContent = `Completed ${results.length} live WASM vs TS benchmarks.`;
  });
  benchPanel.append(benchHead, benchGrid);

  // Section 3: Opt-in Procedural Audio Preview Deck
  const audioPanel = el(doc, 'section', {
    class: 'lab-panel',
    'aria-label': 'Procedural audio preview deck',
  });
  const audioRow = el(doc, 'div', { class: 'lab-row' });
  const audioCaption = el(doc, 'p', {
    class: 'lab-status',
    role: 'status',
    'aria-live': 'polite',
  });
  const deckBtns = new Map<string, HTMLButtonElement>();
  const muteBtn = el(
    doc,
    'button',
    { type: 'button', class: 'lab-btn', 'aria-pressed': 'false' },
    'Mute',
  );
  const stopBtn = el(doc, 'button', { type: 'button', class: 'lab-btn' }, 'Stop');

  const audioCtrl = createAudioPreviewController({
    onStateChange(st) {
      audioCaption.textContent = st.caption;
      muteBtn.setAttribute('aria-pressed', st.muted ? 'true' : 'false');
      for (const [id, b] of deckBtns) {
        b.setAttribute('aria-pressed', st.activeId === id ? 'true' : 'false');
      }
    },
  });

  for (const preset of AUDIO_PRESETS) {
    const b = el(
      doc,
      'button',
      { type: 'button', class: 'lab-btn', 'aria-pressed': 'false' },
      preset.label,
    );
    listen(b, 'click', () => audioCtrl.play(preset.id));
    deckBtns.set(preset.id, b);
    audioRow.append(b);
  }
  listen(muteBtn, 'click', () => audioCtrl.toggleMute());
  listen(stopBtn, 'click', () => audioCtrl.stop());
  audioRow.append(muteBtn, stopBtn);
  audioCaption.textContent = audioCtrl.state().caption;
  audioPanel.append(audioRow, audioCaption);

  mountEl.replaceChildren(headerPanel, chartPanel, benchPanel, audioPanel);
  syncChart();
  renderBenchResults(runWasmBenchmarks({ rounds: 4 }));

  const onPageHide = (): void => {
    audioCtrl.dispose();
  };
  const onPageShow = (): void => {
    audioCaption.textContent = audioCtrl.state().caption;
  };
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('pageshow', onPageShow);

  return () => {
    if (disposed) return;
    disposed = true;
    win.removeEventListener('pagehide', onPageHide);
    win.removeEventListener('pageshow', onPageShow);
    for (const off of cleanups) off();
    cleanups.length = 0;
    audioCtrl.dispose();
    mountEl.replaceChildren();
  };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const mountEl = document.getElementById('app');
  if (mountEl) {
    mountWasmAudioLab(document, window, mountEl);
  }
}
