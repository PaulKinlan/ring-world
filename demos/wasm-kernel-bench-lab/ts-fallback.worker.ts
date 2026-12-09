// Isolated module Web Worker for Pure-TS fallback execution of @arcward/worldgen,
// @arcward/sim, and @arcward/audio benchmarks.
// Warms @arcward/detmath's cached scalar WASM modules first, then shadows WebAssembly.Module
// inside this Worker realm before importing worldgen/sim/audio so every WASM runtime takes
// its production Pure-TS fallback path without modifying workspace packages.
import {
  datan,
  datan2,
  dcos,
  dexp,
  dhypot,
  dlog,
  dpow,
  dsin,
  dtan,
} from '../../packages/detmath/src/index.ts';
import { presets, ringSpecFromName } from '../../packages/ringspec/src/index.ts';

type WorldgenMod = typeof import('../../packages/worldgen/src/index.ts');
type SimMod = typeof import('../../packages/sim/src/index.ts');
type AudioMod = typeof import('../../packages/audio/src/index.ts');

interface WorkerReq {
  readonly reqId: number;
  readonly benchId: string;
  readonly iters: number;
}

let loaded: {
  readonly worldgen: WorldgenMod;
  readonly sim: SimMod;
  readonly audio: AudioMod;
} | null = null;

async function ensureTsFallbackModules() {
  if (loaded) return loaded;

  // 1. Prime @arcward/detmath scalar WASM live bindings first (worldgen depends on dsin/dexp/dpow).
  dsin(0);
  dcos(0);
  dtan(0);
  dexp(0);
  dlog(1);
  dhypot(3, 4);
  datan(0);
  datan2(1, 1);
  dpow(2, 3);

  // 2. Disable dynamic WebAssembly.Module compilation in this isolated Worker realm so
  // worldgen/sim/audio WASM runtimes hit their exact production Pure-TS fallback paths.
  if (typeof WebAssembly === 'object' && WebAssembly !== null) {
    Object.defineProperty(WebAssembly, 'Module', {
      configurable: true,
      writable: true,
      value: function DisabledWasmModule(): never {
        throw new Error('Pure-TS isolation worker: WebAssembly.Module disabled');
      },
    });
  }

  const [worldgen, sim, audio] = await Promise.all([
    import('../../packages/worldgen/src/index.ts'),
    import('../../packages/sim/src/index.ts'),
    import('../../packages/audio/src/index.ts'),
  ]);
  loaded = { worldgen, sim, audio };
  return loaded;
}

function measureWorkerMs(fn: () => void, iters: number): number {
  fn();
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) fn();
  return Math.max(0.0001, performance.now() - t0) / iters;
}

function extractOverviewValues(heights: Float32Array, albedo: Uint8Array): Float64Array {
  const step = 4;
  const count = Math.floor(heights.length / step);
  const out = new Float64Array(count * 2);
  for (let i = 0; i < count; i++) {
    const idx = i * step;
    out[i * 2] = heights[idx] ?? 0;
    out[i * 2 + 1] =
      (albedo[idx * 4] ?? 0) +
      (albedo[idx * 4 + 1] ?? 0) * 256 +
      (albedo[idx * 4 + 3] ?? 0) * 65536;
  }
  return out;
}

function buildPresenceHeartbeats() {
  const activities = ['walking', 'gliding', 'camped', 'rally'] as const;
  const heartbeats = [];
  for (let i = 0; i < 1024; i++) {
    const sNorm = (((i * 0.61803398875) % 1) + 1) % 1;
    const uNorm = ((i * 37) % 200) / 100 - 1;
    heartbeats.push({
      sector: `sec-${i % 16}`,
      sNorm,
      uNorm,
      activity: activities[i % activities.length] ?? 'gliding',
      updatedSimS: 1000 - (i % 15),
      count: 1 + (i % 4),
    });
  }
  return heartbeats;
}

const smallRingSpec = ringSpecFromName(
  'bench-ring-small',
  presets.small ?? { ringClass: 'small' },
).spec;
const heartbeats = buildPresenceHeartbeats();

async function executeBenchmark(
  benchId: string,
  iters: number,
): Promise<{ tsMs: number; values: Float64Array<ArrayBuffer> }> {
  const { worldgen, sim, audio } = await ensureTsFallbackModules();

  if (benchId === 'worldgen-overview') {
    const ctx = worldgen.ringContext(smallRingSpec);
    let lastOv = worldgen.generateOverview(ctx, 256, 32);
    const tsMs = measureWorkerMs(() => {
      lastOv = worldgen.generateOverview(ctx, 256, 32);
    }, iters);
    const vals = extractOverviewValues(lastOv.heights, lastOv.albedo);
    const out = new Float64Array(new ArrayBuffer(vals.byteLength));
    out.set(vals);
    return { tsMs, values: out };
  }

  if (benchId === 'worldgen-terrain') {
    const ctx = worldgen.ringContext(smallRingSpec);
    const key = { level: 0, ts: 42, tu: 0 } as const;
    let lastTile = worldgen.generateTile(ctx, key);
    const tsMs = measureWorkerMs(() => {
      lastTile = worldgen.generateTile(ctx, key);
    }, iters);
    const step = 3;
    const hLen = Math.floor(lastTile.heights.length / step);
    const mLen = Math.floor(lastTile.material.length / step);
    const values = new Float64Array(new ArrayBuffer((hLen + mLen) * 8));
    for (let i = 0; i < hLen; i++) values[i] = lastTile.heights[i * step] ?? 0;
    for (let i = 0; i < mLen; i++) values[hLen + i] = lastTile.material[i * step] ?? 0;
    return { tsMs, values };
  }

  if (benchId === 'sim-craft') {
    const startPos = sim.ringPosFromNorm(smallRingSpec, 0.125, 0.05, 8);
    const c0 = {
      forward: 1,
      strafe: 0.25,
      ascend: true,
      descend: false,
      boost: true,
      boostPressed: true,
      yaw: 0.15,
      pitch: 0.05,
    };
    const c1 = {
      forward: 0.85,
      strafe: -0.2,
      ascend: false,
      descend: false,
      boost: true,
      boostPressed: false,
      yaw: 0.22,
      pitch: 0.02,
    };
    let values: Float64Array<ArrayBuffer> = new Float64Array(new ArrayBuffer(0));
    const runCraft = (): Float64Array<ArrayBuffer> => {
      let state = sim.createCraftState(startPos, smallRingSpec.circumferenceM, 'flycycle');
      for (let t = 0; t < 600; t++) {
        state = sim.stepCraft(state, smallRingSpec, null, null, t === 0 ? c0 : c1, 1 / 60);
      }
      const out = new Float64Array(new ArrayBuffer(9 * 8));
      out[0] = state.pos.ts0;
      out[1] = state.pos.s;
      out[2] = state.pos.u;
      out[3] = state.pos.h;
      out[4] = state.velS;
      out[5] = state.velU;
      out[6] = state.velH;
      out[7] = state.energy;
      out[8] = state.effectiveG;
      return out;
    };
    const tsMs = measureWorkerMs(() => {
      values = runCraft();
    }, iters);
    return { tsMs, values };
  }

  if (benchId === 'sim-presence') {
    const viewer = sim.ringPosFromNorm(smallRingSpec, 0.25, 0, 120);
    let values: Float64Array<ArrayBuffer> = new Float64Array(new ArrayBuffer(0));
    const runPresence = (): Float64Array<ArrayBuffer> => {
      const clusters = sim.clusterPresenceBeacons(smallRingSpec, viewer, heartbeats, {
        simTimeS: 1000,
      });
      const out = new Float64Array(new ArrayBuffer(clusters.length * 4 * 8));
      for (let i = 0; i < clusters.length; i++) {
        const cl = clusters[i];
        if (!cl) continue;
        out[i * 4] = cl.phiRad;
        out[i * 4 + 1] = cl.uNorm;
        out[i * 4 + 2] = cl.chordDistanceM;
        out[i * 4 + 3] = cl.count;
      }
      return out;
    };
    const tsMs = measureWorkerMs(() => {
      values = runPresence();
    }, iters);
    return { tsMs, values };
  }

  if (benchId === 'audio-music') {
    const profile = audio.musicProfileFromRing(smallRingSpec);
    let values: Float64Array<ArrayBuffer> = new Float64Array(new ArrayBuffer(0));
    const runAudio = (): Float64Array<ArrayBuffer> => {
      const res = audio.renderMusicBloomToBuffers(profile, 'overlook', 48_000, 0.5);
      const stride = 64;
      const n = Math.floor(res.left.length / stride);
      const out = new Float64Array(new ArrayBuffer(n * 2 * 8));
      for (let i = 0; i < n; i++) {
        out[i * 2] = res.left[i * stride] ?? 0;
        out[i * 2 + 1] = res.right[i * stride] ?? 0;
      }
      return out;
    };
    const tsMs = measureWorkerMs(() => {
      values = runAudio();
    }, iters);
    return { tsMs, values };
  }

  throw new RangeError(`Unsupported worker fallback benchmark: ${benchId}`);
}

const workerScope = self as unknown as {
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

self.addEventListener('message', (ev: MessageEvent<WorkerReq>) => {
  const { reqId, benchId, iters } = ev.data;
  void executeBenchmark(benchId, iters)
    .then((res) => {
      workerScope.postMessage(
        { reqId, ok: true, tsMs: res.tsMs, values: res.values },
        [res.values.buffer],
      );
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      workerScope.postMessage({ reqId, ok: false, error: message });
    });
});
