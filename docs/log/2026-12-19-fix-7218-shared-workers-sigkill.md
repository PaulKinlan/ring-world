# Fix Vitest fork SIGKILL in `apps/web/dev/shared-workers.test.ts` (#7218)

[antigravity] Diagnosed and fixed the OOM `SIGKILL` failure observed in `apps/web/dev/shared-workers.test.ts` during concurrent workspace `pnpm check` runs (#7218).

## Root cause

1. **Duplicate full multi-page + AudioWorklet production build with hidden sourcemaps:** Even after `#7147` isolated `dev/shared-workers.test.ts` and `dev/worklet-dist.test.ts` into serial disposable forks (`node-build`), `dev/shared-workers.test.ts` passed the full `vite.config.ts` production config (`index.html`, `bench/phone/index.html`, `benchmarks/index.html`, ~680 client chunks, and all 35 isolated AudioWorklet child builds) into `viteBuild` with `sourcemap: 'hidden'`, even though every assertion in the test targets only the shared ES worker graph (`SHARED_ES_WORKER_ENTRIES`), `--base` URL rewriting, hidden worker sourcemaps, `wgslStrip`, and worker TDZ probes. Full client + AudioWorklet integration is already verified by `dev/worklet-dist.test.ts` and the `apps/web/dist` test.
2. **8 concurrent Node ESM TDZ probe processes on top of the Rolldown build fork:** Immediately after `viteBuild`, the test launched 8 parallel `node --input-type=module` processes via `Promise.allSettled(probeTargets.map(execFileAsync(...)))` while the parent Vitest fork still retained peak native Rolldown + V8 memory (~2.42 GiB RSS), pushing total memory past host RAM + 4 GiB swap under concurrent workspace checks and triggering the kernel OOM killer (`SIGKILL`, leaving 509/510 files and 3026/3028 tests).
3. **Retained plugin output cache after build completion:** `apps/web/dev/shared-workers.ts` kept `builtPromise` (holding all 516 emitted chunk and sourcemap buffers) and `entryRefs` in plugin closure state without releasing them in `closeBundle()`.

## Fix

- `apps/web/dev/shared-workers.test.ts`:
  - Exercise the real `arcward-shared-workers` plugin from `vite.config.ts` (`define`, `worker`, `base: '/ring-world/'`, `sourcemap: 'hidden'`) using a minimal virtual parent harness entry that imports all 8 `SHARED_ES_WORKER_ENTRIES` via `?worker&url`. All `assertSharedWorkerDist`, `wgslStrip`, hidden sourcemap, `--base`, and `net` self-reference assertions stay intact.
  - Run the 8 worker ESM TDZ probes serially (`for ... of`) instead of spawning 8 concurrent Node processes simultaneously on top of the build fork.
  - Assert that `arcward-shared-workers` exposes `closeBundle`.
- `apps/web/dev/shared-workers.ts`:
  - Clear `builtPromise`, `entryRefs`, and `selfRefModules` in `closeBundle()` once the build finishes so emitted chunk and `.map` strings can be reclaimed immediately.

## Measurements

Measured locally on macOS Apple Silicon (`Node v25.3.0`) using `/usr/bin/time -l pnpm exec vitest run --project node-build dev/shared-workers.test.ts --logHeapUsage`:

- **Before:** `2,601,877,504 B` (`2,481 MiB`) max RSS, `252 MB` V8 heap used, 8 concurrent TDZ probe child processes, `2,619 ms` test (`3.86 s` wall), `7 passed (7)`.
- **After:** `1,251,983,360 B` (`1,194 MiB`) max RSS (**-51.9% / -1,287 MiB**), `171 MB` V8 heap used (**-32%**), 1 serial TDZ probe child process at a time, `1,297 ms` test (`2.53 s` wall, **2.0x faster**), `7 passed (7)`.
- `dev/worklet-dist.test.ts` verified unchanged and green (`1 passed (1)` in `1.64 s`).
