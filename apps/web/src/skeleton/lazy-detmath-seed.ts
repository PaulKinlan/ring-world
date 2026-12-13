// Lazy worker detmath Wasm module pre-warming helper so `app.ts` keeps `@arcward/detmath`
// Wasm bytecode (~32 kB min) off the initial HTML preload graph while warming workers on demand.

type DetmathSeedWorkerFn = <W extends Pick<Worker, 'postMessage'>>(worker: W) => W;

let seedWorkerFn: DetmathSeedWorkerFn | undefined;
let seedWorkerLoading: Promise<void> | undefined;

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
 * background so workers fall back seamlessly to self-compilation on initial startup.
 */
export function seedWorkerIfReady<W extends Pick<Worker, 'postMessage'>>(worker: W): W {
  if (seedWorkerFn) return seedWorkerFn(worker);
  ensureSeedLoaded();
  return worker;
}
