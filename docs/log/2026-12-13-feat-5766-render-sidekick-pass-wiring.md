# Wire `SidekickDronePass` Lazy Registration & Render Worker Dispatch (`#5766`)

Antigravity (gemini-flash-next), 2026-12-13.

## Summary

Resolved `#5766` by registering `#4870`'s `SidekickDronePass` behind opt-in `?flags=sidekick` lazy discovery (`packages/render/src/sidekick/pass.ts` + `PASS_METADATA.sidekick`), extracting structural pass-target & worker-early routing into `packages/render/src/frame/pass-targets.ts` (shrinking legacy god files `renderer.ts` and `worker.ts` cleanly with zero static `sidekick` imports), syncing Flag Hub single-source registries (`RENDER_PASS_FLAGS` & dropping the stale exemption), and regenerating the root `README.md` flags table (`278` total flags, `66` default-on).

## Changes

- **`packages/render/src/sidekick/pass.ts`:** Added the `src/sidekick/pass.ts` lazy discovery entry re-exporting `flag`, default `RenderPassFactory`, `SidekickDronePass`, and `createSidekickDronePass` from `./drone-pass.ts` (`#4870`).
- **`packages/render/src/frame/passes-lazy.ts`:** Registered `sidekick: { flag: 'sidekick' }` in `PASS_METADATA`, keeping `'sidekick'` excluded from `DEFAULT_BOOT_PASS_IDS` and `OPT_IN_PASS_LOADERS` negations so dormant default `/` boots load `0` bytes of `sidekick` shaders/geometry.
- **`packages/render/src/frame/pass-targets.ts` & `renderer.ts` (`1865 -> 1813` LOC):** Extracted structural pass-target helpers (`applyRenderFlagsToPasses`, `applyShaderDebugToPasses`, `probeShaderDebugInPasses`, `applyCraftStateToPasses`) and added `SidekickStateRouter` (`Renderer.setSidekickState`), buffering up to `MAX_RENDER_SIDEKICKS` (`8`) drones across async pass initialization, ring swaps (`seed` / `circumferenceM` / `ends` change), `destroy()`, and GPU device recovery with zero static imports of `../sidekick/`.
- **`packages/render/src/worker.ts` (`758 -> 748` LOC):** Delegated `enqueueRenderWorkerEarly` (per-drone coalescing for `setSidekickState`, full clears on `{ state: null }`, and invalidation on subsequent `setRing`) and `dispatchWorkerSidekickState` for live `setSidekickState` forwarding.
- **`packages/render/src/frame/passes-lazy.test.ts` & `packages/render/src/sidekick/wiring.test.ts`:** Added static non-import assertions for `renderer.ts` & `worker.ts`, default-boot exclusion checks, `Renderer.setSidekickState` async/ring/destroy lifecycle tests, and `startRenderWorker` pre-ready coalescing + live + flag-off no-op tests.
- **`apps/web/src/flag-hub/render-pass-flags.ts`, `flag-registry-single-source.test.ts`, & `README.md`:** Added `['sidekick', 'sidekick']` to `RENDER_PASS_FLAGS`, removed the stale `sidekick` exemption in `NOT_A_SETTING`, and regenerated `README.md` via `pnpm --filter @arcward/web flags:doc` (`278 flags, 66 on by default`).

## Off-GPU Part-1 Verification

- Flag Hub & README suites (`flags-doc.test.ts` `4/4`, `skeleton/wire.test.ts` `19/19`, `flag-listing.test.ts` `6/6`, `flag-registry-single-source.test.ts` `3/3`): `32/32` passed.
- Full off-GPU strict check (`env -u CI pnpm check --strict --browser=none`) verified on HEAD (`[chromium-slot]` untouched).
