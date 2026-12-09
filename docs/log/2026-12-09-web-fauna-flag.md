# 2026-12-09 — `web-fauna-flag` (Wave M3-B, `#1356` / `PR #1372`)

**Tool / Model:** `[antigravity gemini-flash-next]`  
**Issue:** `#1356` (`[web-fauna-flag]`)  
**Task Spec:** `docs/tasks/web-fauna-flag.md`

## What Was Built

Implemented lazy-loaded `?flags=fauna` end-to-end wildlife wiring (`OFF` by default) across `apps/web/src/flags/fauna{.ts,.test.ts}` and `apps/web/src/fauna/**`, initially staged with a temporary `mirror.ts` and now cleanly swapped to direct workspace imports after `#1286` (`worldgen-fauna`), `#1316` (`sim-fauna`), `#1338` (`render-fauna`), and `#1368` (`audio-fauna`) all landed on `main` (`mirror.ts` deleted, `0` temporary mirrors):

- **`apps/web/src/flags/fauna.ts` & `apps/web/src/flags/fauna.test.ts`:**
  - Auto-discovered `FeatureFlag` (`name: 'fauna'`, `task: 'web-fauna-flag'`).
  - Strictly dormant unless `?flags=fauna` is requested (`configure()` transfers a private `__arcwardFaunaPort` `MessageChannel` to `render` worker only when active; `apply()` dynamically imports `../fauna/boot.ts` into its own lazy chunk, keeping bare `/` at zero runtime/worker overhead).
- **`apps/web/src/fauna/render-bridge.ts`:**
  - Zero-`@arcward/core` `MessagePort` sender + `FaunaBatchPacker` copying SoA creature arrays (`ts0`, `s`, `u`, `h`, `yawRad`, `velS`, `velU`, `gaitPhase`, `speciesId`, `species`) compatible with `@arcward/render`'s `FaunaPass.setFaunaBatch(...)`, plus composable `attachFaunaRenderBridge(scope, hooks)` ready for worker wiring (leaving `apps/web/src/workers/render.ts` untouched to stay disjoint from `PR #1378`).
- **`apps/web/src/fauna/boot.ts` & `apps/web/src/fauna/boot.test.ts`:**
  - Connects live `@arcward/sim` (`createWorld([SIM_FAUNA_FLAG])`, `setRing`, `teleport`, `stepFauna`, `getFaunaState`, `triggerFaunaScatter`) + `@arcward/worldgen` (`ringContext`) + `@arcward/audio` (`createFaunaAudioController`, `AUDIO_FAUNA_CUE_EVENT`) with preallocated scratch buffers.
  - Derives stereo `gliderPan` / `herdPan` relative to camera yaw, reads `state.sunDotUp` for daylight weighting, computes air-density/submersion modulation, gates audio unlock strictly on first user gesture (`pointerdown`/`keydown`), dispatches `arcward:audio-fauna-cue` accessibility captions & `arcward:fauna` state updates, handles `app.onRingChange` swaps and non-finite poses cleanly, and releases all listeners/timers/ports/audio on `stop()`.

## Verification & Measurements (`antigravity/feat-1356-web-fauna-flag`)

- **Biome:** `pnpm exec biome check --write apps/web/src/flags/fauna.ts apps/web/src/flags/fauna.test.ts apps/web/src/fauna/` — `Checked 5 files`, PASS.
- **Repo invariants:** `node tools/check/src/cli.ts` — `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions`.
- **Workspace typecheck & lint:** `pnpm turbo run typecheck lint --affected` — `2/2` (`@arcward/web` typecheck + biome `260` files `0` issues) PASS.
- **Full `@arcward/web` Node suite:** `pnpm --filter @arcward/web exec vitest run --project node` — **`74 passed (74)` files, `349 passed (349)` tests** (`src/flags/fauna.test.ts` `2/2`, `src/fauna/boot.test.ts` `2/2`; `measureBudget` combined `stepNow()` on Great Ring `amber-arc` `= 0.8205 ms` / `norm 0.5236 ms` vs `5.0 ms` CI 10× cap, `runnerFactor = 2.47`, `0` raw `performance.now()`).
- **Production build:** `pnpm --filter @arcward/web build` — succeeded cleanly (`588ms`).

## Unfinished / Follow-Up

- Awaiting automated Copilot review (or 15-minute review window) and CI `check` pass on Ready `PR #1372` before squash-merging (`Closes #1356`).
