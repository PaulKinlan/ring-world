# 2026-12-15: Decouple `start-view-search` from `sim-shared`, pre-warm on `gen0`, and unblock `boot.started` (#6618, Refs #5374)

- **Issue:** #6618 (`Refs #5374`)
- **PR:** #6619
- **Branch:** `antigravity/perf-start-view-decouple` (from `origin/main@c7205522c`)
- **Role:** `[antigravity m4-mcp-key]`

## Summary of changes

1. **Decoupled `start-view-search` from `@arcward/sim` (`sim-shared` + transitive `audio-light-shared`):**
   - Added `@arcward/core`-only `canStandExactly` in `apps/web/src/integration/start-view-placement.ts`, matching `@arcward/sim`'s `resolvePlacement(ground, target, { circumferenceM, widthM, waterLevelM })` exact walkable check (`placed.exact && placed.mode === 'walk'`) bit-for-bit without pulling `@arcward/sim` into `start-view-search`'s worker chunk.
   - Short-circuits immediately on submerged/steep candidates instead of running `resolvePlacement`'s 16-ring concentric fallback search only to discard non-exact placements.
   - Updated `apps/web/src/integration/start-view-search.ts` to call `canStandExactly` instead of `resolvePlacement`.

2. **Frame-0 `gen0` sideband pre-warm while preserving `worldgen-boot <= 12,000 B` gz (`#6603`):**
   - Added `StartViewSidebandWarmRequest` (`{ __arcwardStartViewWarm: true, spec? }`) in `apps/web/src/integration/start-view-worker.ts`.
   - Updated `apps/web/src/workers/start-view-sideband.ts` to intercept `__arcwardStartViewWarm` (without leaking to `@arcward/worldgen` listeners), cache/deduplicate the dynamic `import('../integration/start-view-search.ts')` promise (resetting on rejection or `stop()`), and run `ensureGeneratorForSpec(spec)` in parallel with loading `start-view-search.ts`.
   - Added `startBareRingView` in `apps/web/src/skeleton/worldgen-pool-spawn.ts` (keeping `index.html` modulepreloads unchanged at `8 <= 10` in `boot-shell`) to post `__arcwardStartViewWarm` synchronously to `realGen0Host` on bare-ring boot before `import('../integration/start-view-client.ts')` resolves.

3. **Unblocked `app.started` / `boot.started` from bare-ring `start-view`:**
   - Added `readonly ringReady?: Promise<void>` to `App` in `apps/web/src/app.ts`, resolving when initial `setRing` is dispatched (synchronously on sector/altitude links, when `startBareRingView` settles on bare links, or immediately on `updateRing`, `!hasWebGPU`, or `stop()`).
   - Resolved `app.started` / `boot.started` on `Promise.all([extraGenWorkersReady, inputReady])` so HUD, onboarding, controls, and immediate flags no longer stall behind bare-ring `start-view` placement.
   - Awaited `app.ringReady` in `apps/web/src/flags/app-atlas-store.ts`, `apps/web/src/flags/first-light.ts` (also guarding against late arrival `teleport` via `skipArrivalFraming` in `apps/web/src/first-light/boot.ts` if the player already pressed a key or clicked before lazy mount completes), `apps/web/src/flags/web-first-lap.ts`, `apps/web/src/flags/app-sector-link-landing.ts` (which already returns early on bare links per `#6356`), `apps/web/src/bench/harness.ts` (`runBench`, abortable), `apps/web/src/bench/entry.ts` (before `freezeBenchShotClock`), and `apps/web/src/flags/instant-class-switch.browser.test.ts` (before direct `sim.send` `setMode`/`debugHop` on a bare ring) so boot-time consumers reading placed `lastView` or sending `loadAtlas` / `teleport` / `followPath` / `setTime` strictly follow initial `sim.setRing`.

## Measurements (`pnpm --filter @arcward/web build`, gzip level 9)

Baseline measured on clean `origin/main@b4c59d946` (`worldgen-boot` and `start-view-search` untouched by `#6611`); post-edit measured on `antigravity/perf-start-view-decouple` from `origin/main@c7205522c`.

| Metric / Chunk | Before | After | Delta / Ratchet |
| --- | --- | --- | --- |
| `start-view-search` worker closure | `9` chunks, `661,234 B` raw / `255,022 B` gz | `7` chunks, `478,651 B` raw / `187,888 B` gz | **`-182,583 B` raw / `-67,134 B` gz** |
| Extra chunks loaded on `gen0` over `worldgen-boot` | `4` chunks, `221,048 B` raw / `82,864 B` gz | `2` chunks, `38,465 B` raw / `15,730 B` gz | **`-182,583 B` raw / `-67,134 B` gz (`-81.0%` gz)** |
| `sim-shared` in `start-view-search` closure | `139,033 B` raw / `50,714 B` gz | **`0 B`** | **Eliminated** |
| `audio-light-shared` in `start-view-search` closure | `50,347 B` raw / `18,683 B` gz | **`0 B`** | **Eliminated** |
| `worldgen-boot` entry | `21,629 B` raw / `7,268 B` gz | `21,909 B` raw / `7,340 B` gz | `+72 B` gz (`<= 12,000 B` ratchet, `#6603`) |
| `boot-features` entry | `280,576 B` raw / `90,744 B` gz | `280,634 B` raw / `90,766 B` gz | `+22 B` gz (`<= 102,000 B` ratchet) |
| `default-passes` entry | `643,759 B` raw / `178,749 B` gz | `643,759 B` raw / `178,749 B` gz | `0 B` (`<= 198,000 B` ratchet) |
| `jsAssets` (`worklet-dist`) | `668` | `670` | `<= 700` ratchet |
| `index.html` preloads (`worklet-dist`) | `8` | `8` | `<= 10` ratchet |
| `bootClosure` (`worklet-dist`) | `71` | `71` | `<= 75` ratchet |
| `apps/web/src/app.ts` LOC | `1372` | `1372` | `<= 1374` god-file cap |

## Verification

- Added `apps/web/src/integration/start-view-decouple.test.ts` (11 tests):
  - `canStandExactly` sweep geometry & synthetic edge-case parity vs `@arcward/sim` `resolvePlacement`
  - Submerged short-circuit check (`1` `heightAt`, `0` `sweepCapsule` vs `> 50` in `resolvePlacement`)
  - 245 procedural terrain sample parity check across `amber-hollow` (`small`, `great`, `bishop`), `tavu-mirel` (`tuned`), and `oneill-banded-v1` (capped cylinder)
  - `withStartViewSidebandScope` `__arcwardStartViewWarm` non-leakage, lazy generator pre-warm, identical search result, and `stop()` cleanup
  - `startBareRingView` synchronous frame-0 warm dispatch and error tolerance
  - `startApp` non-blocking `app.started` / `boot.started`, `app.ringReady` synchronization, zero warm hints on sector links, `updateRing` cancellation of late `gen0` replies, `stop()` cleanup, and `app-atlas-store` / `first-light` (including early-input `skipArrivalFraming`) / `web-first-lap` / `app-sector-link-landing` / `bench/harness` `ringReady` ordering
- Ran targeted Node tests (`start-view-decouple.test.ts`, `start-view.test.ts`, `app.test.ts`, `app-atlas-store.test.ts`, `shot-clock.test.ts`, `dev/worklet-dist.test.ts`): all passed.
- Stage 1 off-GPU `pnpm check --strict --browser=none` (`0` Chromium): passed on `30d3a3756` in `30 s` (`24/24` repo checks, `4/4` uncached affected tasks, `@arcward/web:test:node` `473/473` files / `2877/2877` tests, `bundle-budget` passed).
- Stage 2 full `pnpm check --strict` (default `maxWorkersCap: 1`, merged onto `origin/main@e37f7a85a`): exact-head receipt recorded on PR #6619.
