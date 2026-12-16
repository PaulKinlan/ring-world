# 2026-12-16: Isolate Stage-0 Worker `render-core-shared` Helpers Under Downstream Splits (#6920)

Fixed a Rolldown 1.2.19 `sharedWorkers` worker code-splitting collapse where splitting unrelated worker submodules (such as modularizing `packages/worldgen/src/life/placement/density.ts` in #6903) caused `RENDER_CORE_SHARED_GROUP`, `packages/obs/src/gpu.ts`, and Stage-0 light WGSL sources to lose `minShareCount: 2` across `render-boot` and `default-passes` and collapse directly into `render-boot` (`defaultPassesClosureGz=384579 > 375000`, `apps/web/dev/worklet-dist.test.ts` failure).

## Change

Updated `RENDER_CORE_SHARED_GROUP` in `apps/web/dev/rolldown-chunks.ts` (used only by `createRolldownChunkConfig('worker')`, never `main` and never AudioWorklets):
- Set `minShareCount: 1` (and `priority: 26` above `WORKER_CORE_SHARED_GROUP`'s `25`) so Stage-0 `render-boot` helpers stay isolated in `render-core-shared`.
- Included `packages/obs/src/gpu.ts` and the Stage-0 `packages/light/src/` WGSL modules (`artificial/artificial-wgsl.ts`, `shader/cylinder-sources-wgsl.ts`, `shader/light-wgsl.ts`) in `RENDER_CORE_SHARED_GROUP`, while keeping `WORKER_CORE_SHARED_GROUP` and `WORKER_AUDIO_LIGHT_SHARED_GROUP` at `minShareCount: 2` so the 34 AudioWorklets do not emit extra chunks (`jsAssets=673 <= 700`).

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node vite.config.test.ts dev/worklet-dist.test.ts` on `origin/main`:
  - `10/10` passed (`jsAssets=673`, `bootClosure=53`, `renderClosureGz=124858`, `defaultPassesClosureGz=339879`, `bootFeaturesGz=51425`).
- Verified against #6903 (`origin/antigravity/worldgen-density-split-6903` placement split):
  - `dev/worklet-dist.test.ts`: passed (`jsAssets=674`, `bootClosure=53`, `renderClosureGz=124194`, `defaultPassesClosureGz=339219`).
- Stage-1 full non-browser workspace check (`env -u CI pnpm check --strict --browser=none`) run cleanly on the pushed commit.
