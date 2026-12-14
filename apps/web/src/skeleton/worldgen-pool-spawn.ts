// Yields secondary worldgen worker instantiation across micro-slices so initial boot never
// blocks frame 0 spawning up to 16 module workers in one tight synchronous loop (#6249).
import type { MainToGen } from '@arcward/core';
import { yieldToMain } from './frame-yield.ts';

const SECONDARY_WORLDGEN_SPAWN_BATCH = 2;

interface SecondaryWorldgenSpawnOptions {
  readonly genCount: number;
  readonly isStopped: () => boolean;
  readonly spawnOne: (index: number) => void;
  readonly onCancelled?: (nextIndex: number) => void;
  readonly batchSize?: number;
}

function spawnSecondaryWorldgenWorkers(opts: SecondaryWorldgenSpawnOptions): Promise<void> {
  if (opts.genCount <= 1 || opts.isStopped()) {
    if (opts.genCount > 1 && opts.isStopped()) {
      opts.onCancelled?.(1);
    }
    return Promise.resolve();
  }
  const batchSize = Math.max(1, Math.floor(opts.batchSize ?? SECONDARY_WORLDGEN_SPAWN_BATCH));
  return (async () => {
    for (let i = 1; i < opts.genCount; ) {
      await yieldToMain();
      if (opts.isStopped()) {
        opts.onCancelled?.(i);
        return;
      }
      const end = Math.min(opts.genCount, i + batchSize);
      for (; i < end; i++) {
        if (opts.isStopped()) {
          opts.onCancelled?.(i);
          return;
        }
        opts.spawnOne(i);
      }
    }
  })();
}

interface WorldgenPoolSpawnOptions {
  readonly genCount: number;
  readonly spawnWorker: (index: number) => Worker;
  readonly live: Worker[];
  readonly stops: Array<() => void>;
  readonly gens: readonly MessageChannel[];
  readonly obsPorts: readonly MessageChannel[];
  readonly flags: readonly string[];
  readonly isStopped: () => boolean;
  readonly onWorkerError: (name: string) => (ev: ErrorEvent) => void;
  readonly onAsyncError?: (err: unknown) => void;
}

function closePortSafe(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore close errors on already-transferred or closed ports.
  }
}

/**
 * Spawns worldgen worker `0` synchronously for immediate frame-0 terrain work, then yields
 * remaining pool workers (`1..genCount-1`) across short main-thread slices.
 */
export function spawnWorldgenPool(opts: WorldgenPoolSpawnOptions): Promise<void> {
  let spawnedCount = 0;

  const spawnOne = (i: number): void => {
    const w = opts.spawnWorker(i);
    opts.live.push(w);
    const onGenError = opts.onWorkerError(`gen${i}`);
    w.addEventListener('error', onGenError);
    opts.stops.push(() => w.removeEventListener('error', onGenError));
    const jobs = (opts.gens[i] as MessageChannel).port2;
    const genObs = (opts.obsPorts[i + 2] as MessageChannel).port2;
    const init: MainToGen = {
      v: 1,
      type: 'init',
      index: i,
      flags: [...opts.flags],
      jobs,
      obs: genObs,
    };
    w.postMessage(init, [jobs, genObs]);
    spawnedCount = i + 1;
  };

  const closeUnspawned = (): void => {
    for (let i = spawnedCount; i < opts.genCount; i++) {
      closePortSafe((opts.gens[i] as MessageChannel).port2);
      closePortSafe((opts.obsPorts[i + 2] as MessageChannel).port2);
    }
  };

  opts.stops.push(closeUnspawned);
  spawnOne(0);

  return spawnSecondaryWorldgenWorkers({
    genCount: opts.genCount,
    isStopped: opts.isStopped,
    spawnOne: (i) => {
      try {
        spawnOne(i);
      } catch (err) {
        opts.onAsyncError?.(err);
      }
    },
    onCancelled: closeUnspawned,
  });
}
