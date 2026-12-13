# Wire `SidekickDronePass` Lazy Registration & Render Worker Dispatch (`#5766`)

Antigravity (gemini-flash-next), 2026-12-13.

## Summary

Resolved `#5766` by registering `#4870`'s `SidekickDronePass` behind opt-in `?flags=sidekick` lazy discovery (`packages/render/src/sidekick/pass.ts` + `PASS_METADATA.sidekick`), structurally routing `MainToRender` `setSidekickState` messages through `startRenderWorker` and `Renderer` with zero static `sidekick` imports, and regenerating the root `README.md` flags table (`278` total flags, `66` default-on).

## Changes

- **`packages/render/src/sidekick/pass.ts`:** Added the `src/sidekick/pass.ts` lazy discovery entry re-exporting `flag`, default `RenderPassFactory`, `SidekickDronePass`, and `createSidekickDronePass` from `./drone-pass.ts` (`#4870`).
- **`packages/render/src/frame/passes-lazy.ts`:** Registered `'sidekick': { flag: 'sidekick' }` in `PASS_METADATA`, keeping `'sidekick'` excluded from `DEFAULT_BOOT_PASS_IDS` and `OPT_IN_PASS_LOADERS` negations so dormant default `/` boots load `0` bytes of `sidekick` shaders/geometry.
- **`packages/render/src/frame/renderer.ts`:** Added `Renderer.setSidekickState(update: SidekickRenderUpdate)` using `@arcward/core` types + a structural `isSidekickPass` duck-type guard (`name === 'sidekick'`, no static import of `../sidekick/`), buffering up to `MAX_RENDER_SIDEKICKS` (`8`) drones across async pass initialization (`#initPasses`, `#mountAdditionalPasses`) and GPU device recovery (`#onLost`), clearing on ring swaps (`seed` / `circumferenceM` / `ends` change) and `destroy()`.
- **`packages/render/src/worker.ts`:** Added `setSidekickState` handling in `startRenderWorker`:
  - `enqueueEarly` coalesces `setSidekickState` per drone id without dropping concurrent drones, honors `{ state: null }` full clears, and clears stale pre-ring sidekick messages on subsequent `setRing`.
  - `apply` forwards live `setSidekickState` updates directly to `renderer.setSidekickState(...)`.
- **`packages/render/src/frame/passes-lazy.test.ts` & `packages/render/src/sidekick/wiring.test.ts`:** Added static non-import assertions for `renderer.ts` & `worker.ts`, default-boot exclusion checks, `Renderer.setSidekickState` async/ring/destroy lifecycle tests, and `startRenderWorker` pre-ready coalescing + live + flag-off no-op tests.
- **`README.md`:** Regenerated via `pnpm --filter @arcward/web flags:doc` (`278 flags, 66 on by default`; adds opt-in `sidekick` render flag row).

## Off-GPU Part-1 Verification

- `packages/render` Node suites (`src/frame/passes-lazy.test.ts` `9/9`, `src/sidekick/wiring.test.ts` `4/4`, `src/sidekick/sidekick.test.ts` `6/6`): `19/19` passed.
- `apps/web` `pnpm --filter @arcward/web flags:doc`: `4/4` passed, `README.md` snapshot updated cleanly.
- Full off-GPU strict check (`env -u CI pnpm check --strict --browser=none`) verified on HEAD prior to requesting Part-1 audit (`[chromium-slot]` untouched).
