// Lazy worker detmath Wasm module pre-warming helper so `app.ts` keeps `@arcward/detmath`
// Wasm bytecode (~32 kB min) off the initial HTML preload graph while warming workers on demand.

type DetmathSeedWorkerFn = <W extends Pick<Worker, 'postMessage'>>(worker: W) => W;

let seedWorkerFn: DetmathSeedWorkerFn | undefined;
let seedWorkerLoading: Promise<void> | undefined;
const realGen0Workers = new WeakSet<object>();

/** Returns `worker` iff it was created by `defaultWorkers('worldgen', 0)`, else `undefined` (#6371). */
export function realGen0Host(worker: Worker | undefined): Worker | undefined {
  return worker && realGen0Workers.has(worker) ? worker : undefined;
}

function ensureSeedLoaded(): void {
  if (seedWorkerFn || seedWorkerLoading) return;
  seedWorkerLoading = import('../integration/detmath-seed.ts').then(
    ({ seedWorkerDetmath }) => {
      seedWorkerFn = seedWorkerDetmath;
    },
    () => {
      seedWorkerLoading = undefined;
    },
  );
}

/**
 * Seeds `worker` synchronously once `detmath-seed.ts` has loaded, or starts loading it in the
 * background so workers fall back seamlessly to self-compilation on initial startup. When
 * `markGen0Host` is true, records the worker as eligible for start-view sideband hosting (#6371).
 */
export function seedWorkerIfReady<W extends Pick<Worker, 'postMessage'>>(
  worker: W,
  markGen0Host = false,
): W {
  if (markGen0Host) realGen0Workers.add(worker);
  if (seedWorkerFn) return seedWorkerFn(worker);
  ensureSeedLoaded();
  return worker;
}
