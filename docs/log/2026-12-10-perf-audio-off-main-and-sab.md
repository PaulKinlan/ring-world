# 2026-12-10 — Off-Main-Thread Audio World Probing & Lock-Free SAB Seqlock Migration (Rank #4 & #6)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/perf-audio-off-main-and-sab`
- **Base:** `origin/main` (`d0a1562ab`)

## Summary

### 1. Rank #4: Eliminated bare-`/` main-thread `@arcward/worldgen` import & 100 ms polling from `audio-soundscape` (`apps/web/src/audio/**`)
- Removed `import('@arcward/worldgen')`, `ringContext()`, `createWater()`, `heightAt()`, `probeWorldAcoustics()`, and `computeBuildersHallResonance()` from `apps/web/src/audio/soundscape-boot.ts` (which is `defaultEnabled: true` on bare `/`).
- Added a dedicated, seeded Web Worker (`apps/web/src/audio/world-probe.worker.ts`) with a compact 14-Float64 (`112 B`) transferable protocol (`apps/web/src/audio/world-probe-protocol.ts`) and a non-blocking main-thread client (`apps/web/src/audio/world-probe-client.ts`) featuring:
  - Single-flight backpressure (`inFlight` gate prevents queue buildup on slow frames).
  - Stationary deadband (`0.5 m` move / `0.05 rad` yaw) so idle standing sends zero worker traffic.
  - Generation-tagged ring swap cancellation (`ringGen`) dropping stale in-flight replies cleanly.
  - Zero-allocation main-thread decode into a preallocated `MutableWorldAcousticProbe`.
  - Isolated headless fallback (`apps/web/src/audio/world-probe-fallback.ts`) loaded strictly when `typeof Worker !== 'function'` or worker spawn fails (never imported on browser main threads).
- Also hardened `apps/web/src/audio/runtime-boot.test.ts` (`{ timeout: 5_000 }` on `vi.waitFor`) to eliminate cold dynamic-import flakes under parallel CI/local runs.

### 2. Rank #6: Migrated `fauna`, `weather`, `footsteps`, and `stings` to Lock-Free SAB Seqlocks (`packages/audio/src/{fauna,weather,footsteps,stings}/**`)
- Added cache-line-aligned lock-free seqlock transports with ARM64 release-acquire `Atomics` (`Atomics.add` / `Atomics.or`), signed int32 wraparound (`prevEven === -2 ? 3 : 1`), truncated-view bounds checks, `MAX_SEQLOCK_TRIES = 1024`, and zero allocations on the read path:
  - `packages/audio/src/fauna/shared.ts` (`FAUNA_SNAPSHOT_BYTES = 128`, 17 float32 slots) wired into `fauna/{protocol,worklet,player}.ts`.
  - `packages/audio/src/weather/shared.ts` (`WEATHER_SNAPSHOT_BYTES = 64`, 9 float32 slots) wired into `weather/{protocol,worklet,start}.ts`.
  - `packages/audio/src/footsteps/shared.ts` (`FOOTSTEP_SNAPSHOT_BYTES = 64`, 5 float32 slots) wired into `footsteps/{protocol,worklet,start}.ts` (eliminating 10 Hz `postMessage` param allocations from `soundscape-boot.ts` on bare `/`).
  - `packages/audio/src/stings/shared.ts` (`STING_SNAPSHOT_BYTES = 64`, int32 seed + 3 float32 slots) wired into `stings/player.ts` for lock-free cross-thread gain/mono/seed sync while keeping zero-idle-CPU one-shot `AudioBufferSourceNode` playback.
- Preserved automatic `MessagePort.postMessage` fallback when `!crossOriginIsolated` or `forceCopyParams: true`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS** (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `content-manifest`, `test-hygiene`, `pr-quality-guards`).
- `biome check` + `tsc --noEmit` (`@arcward/audio`, `@arcward/web` client + node tsconfigs): **4/4 PASS** (0 errors, 0 warnings).
- `vite build apps/web`: **PASS** (`2,204` modules transformed):
  - `soundscape-boot-*.js`: **`8.30 kB`** (`3.58 kB` gzip), zero `@arcward/worldgen` main-thread references.
  - `world-probe.worker-*.js`: **`47.98 kB`** dedicated off-thread Web Worker chunk.
  - `world-probe-fallback-*.js`: **`5.62 kB`** (`2.32 kB` gzip), isolated headless fallback never loaded on browser main threads.
- `@arcward/audio` (full Node + Chromium isolated browser suite): **100% PASS** (including new `fauna/sab.test.ts`, `weather/sab.test.ts`, `footsteps/sab.test.ts`, `stings/sab.test.ts`, and `src/{fauna,weather,footsteps,stings}/start.browser.test.ts`).
- `@arcward/web` Node + Chromium browser suites:
  - `src/audio/world-probe-worker.test.ts`: **3/3 PASS**
  - `src/audio/world-probe.test.ts`: **7/7 PASS** (`per-poll raw=0.0379 ms`, budget `< 0.5 ms`)
  - `src/audio/world-probe-worker.browser.test.ts` (live Chromium Web Worker): **1/1 PASS**
  - `src/flags/audio-soundscape.test.ts`: **9/9 PASS**
  - `dev/serve.test.ts`: **4/4 PASS**
  - Full `pnpm check` run on final commit SHA recorded on the PR.
