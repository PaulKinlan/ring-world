# Log — Physical world artifacts v1 (`#194` PR 1/2: deterministic sim + procedural wind chimes)

- **Date:** 2026-12-08
- **Tool / Model:** `antigravity hydrogen-l-tf-xhigh`
- **Issue:** `#194` (`docs/tasks/physical-artifacts.md`)
- **PR:** `#962` (`Refs #194`, branch `antigravity/physical-artifacts-p1`)
- **Scope:**
  - `packages/sim/src/artifacts/{types,advect,log,state,system,artifacts.test}.ts` + additive re-exports in `packages/sim/src/index.ts`
  - `packages/audio/src/chimes/{params,shared,protocol,voice,worklet,start,chimes.test,start.browser.test}.ts` + additive re-exports in `packages/audio/src/index.ts`

## What Was Built

1. **Deterministic river bottles & wind chimes op-log + sim system (`packages/sim/src/artifacts/**`):**
   - `types.ts`: Closed Tier 1 finite vocabularies (`CHIME_SCALES`, `CHIME_MATERIALS`), per-ring caps (`MAX_BOTTLES_PER_RING = 32`, `MAX_CHIMES_PER_RING = 32`), protected radius (`ARTIFACT_PROTECTED_RADIUS_M = 35`), placement reach (`12 m`), visibility/audibility ranges (`4_000 m` / `6_000 m` / `180 m`), advection constants, and op-log/snapshot contracts (`ARTIFACT_AUTHOR_LOCAL = 'local'`, `ARTIFACT_SNAPSHOT_VERSION = 1`). Zero free-text fields and zero wall-clock calls.
   - `advect.ts`: Allocation-free RK2 midpoint `stepRiverBottle` across `@arcward/core` `Water` flow fields (`flowS`, `flowU`), clamped to `BOTTLE_MAX_STEP_SPEED_MPS = 6.0`, sub-stepped across up to `BOTTLE_CATCHUP_MAX_S = 3_600` sim-seconds in `<= 2 s` steps, seam-wrapped via `normalisePos`, clamped inside `[-widthM/2, widthM/2]`, with deterministic `'beached'` transitions on dry/shallow bars (`< 0.05 m`, preserving last finite surface height when shore `surfaceM` is `NaN`), `'sea'`, or two consecutive still steps (`< 0.05 m/s`).
   - `log.ts` / `state.ts` / `system.ts`: `validateBottlePlacement`, `validateChimePlacement`, `RingArtifactLog`, `replayArtifactOps`, `computeArtifactPatina`, `computeChimeSeed`, `queryVisible`, `queryAudibleChimes` (camera-frame stereo pan using `right = (-sin(yaw), cos(yaw))` and quadratic attenuation over `180 m`), atomic `importSnapshot`, telemetry (`artifacts.place`, `artifacts.remove`, `artifacts.bottle.settle`, `artifacts.rejected`, `artifacts.store.rejected`), and auto-discovered `artifacts` system (`order: 216`, behind `?flags=physical-artifacts`, `O(1)` zero-allocation no-op when disabled or 0 drifting bottles exist).

2. **Procedural modal wind-chime AudioWorklet synthesizer (`packages/audio/src/chimes/**`):**
   - `params.ts` / `shared.ts`: `CHIME_SNAPSHOT_BYTES = 64` lock-free `SharedArrayBuffer` seqlock (`SEQ_INDEX`, ARM64 `Atomics.add` + wrap skip + `Atomics.or` release-acquire fence, exact int32 `seed` slot, `postMessage` fallback), deterministic 5-tube `scaleFrequenciesHz` in `[330, 1480] Hz`, 4 material timbres (`brass`, `glass`, `stone`, `reed`), and sanitization.
   - `voice.ts` / `protocol.ts` / `worklet.ts` / `start.ts`: Zero-allocation 5 fundamental + 5 overtone 2-pole modal resonators excited by deterministic `XorShift32` wind gusts, exact `0.0` silence when `gain === 0` or `windStrength < 0.03`, equal-power stereo panning and mono collapse, rational soft-clip peak ceiling (`<= 0.5`), and lifecycle teardown reusing `safeTeardownWorklet` / `nextUnderrunDelta` in `packages/audio/src/lifecycle.ts`.

## Verification & Measurements

- **TDD red runs confirmed first** (`artifacts.test.ts` & `chimes.test.ts` failed prior to implementation).
- **`pnpm -s biome check packages/sim/src/artifacts/ packages/sim/src/index.ts packages/audio/src/chimes/ packages/audio/src/index.ts`:** PASS (`16` files, `0` errors, `0` warnings).
- **`node tools/check/src/cli.ts`:** PASS (`layers, imports, determinism, task files, wgsl`).
- **`pnpm -s turbo run typecheck --affected` (`@arcward/sim`, `@arcward/audio`, `@arcward/web`):** PASS (`3/3`).
- **`pnpm --filter @arcward/sim exec vitest run --project node`:** `22 passed | 1 skipped (23)` files, `193 passed | 1 skipped (194)` tests (`src/water/capture.test.ts` skipped without `DIR`; `src/artifacts/artifacts.test.ts` `9/9` PASS including real `@arcward/worldgen` river channel advection).
  - **Sim CPU budgets (`artifacts.test.ts`):** `idle = 0.505 us/tick` (budget `< 5 us/tick`), `active(32 drifting) = 35.61 us/tick` (budget `< 100 us/tick`).
- **`pnpm --filter @arcward/audio exec vitest run --project node`:** `13 passed (13)` files, `67 passed (67)` tests (`src/chimes/chimes.test.ts` `8/8` PASS including cross-thread `SharedArrayBuffer` seqlock contention & worker readiness handshake).
  - **Audio CPU budget (`chimes.test.ts`):** `ChimeVoice quantum(128) = 9.08 us` (budget `< 150 us`).
- **`pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/chimes/start.browser.test.ts`:** `1 passed (1)` file, `2 passed (2)` tests (`2.56 s`, headless Chromium `OfflineAudioContext` + live `AudioContext` SAB & `postMessage` worklet streaming).

## Next

- Follow-up PR 2/2 (`Refs` -> `Closes #194`): `packages/ui/src/panels/artifacts/**`, `apps/web/src/artifacts/**`, `apps/web/src/flags/physical-artifacts*`, and live Cloudflare Preview verification behind `?flags=physical-artifacts`.
