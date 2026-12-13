# Sidekick render-state contract channel (`#5765`)

Antigravity (gemini-flash-next), 2026-12-13.

## Summary

Additive `packages/core` contract closing `#5765` so main can project a bounded sidekick drone state to the render worker (`MainToRender`), unblocking `#4870` (`render-sidekick-drone`) and `#4881` (`web-sidekick-integration`) without touching runtime worker code outside `packages/core/**`.

## What changed

- [`packages/core/src/sidekick.ts`](../../packages/core/src/sidekick.ts):
  - Added `MAX_RENDER_SIDEKICKS = 8`, `SIDEKICK_RENDER_WORKS = ['idle', 'travel', 'dig', 'survey']`, `SidekickRenderWork`, and `isSidekickRenderWork`.
  - Added `SidekickRenderState` (`sidekick`, `pose`, `mode`, `work`, optional `status`, `workPos`, `reducedMotion`), deliberately excluding `ownerId`, `queue`, `commandId`, `areaEdits`, and raw prompt/ref text.
  - Added discriminated `SidekickRenderUpdate` (`{ state, sidekick?: never } | { state: null; sidekick?: SidekickId }`) supporting drone upsert, targeted single-drone clear by `sidekick`, and clear-all (`state: null` without `sidekick`), while preventing mismatched `sidekick` + `state` combinations at compile time.
- [`packages/core/src/messages.ts`](../../packages/core/src/messages.ts):
  - Added `| M<'setSidekickState', SidekickRenderUpdate>` to `MainToRender` and registered `setSidekickState: true` in `MESSAGE_TYPES` (`v: 1`).
  - Existing exports in `packages/core/src/index.ts` re-export all new types/constants via `export * from './sidekick.ts'`.
- [`packages/core/src/sidekick.test.ts`](../../packages/core/src/sidekick.test.ts):
  - Updated `toRender` (`captureForSidekick`, `setSidekickState`), envelope recognition (`14` message types at `v: 1` only), directional channel separation (`MainToRender` only; `never` on `RenderToMain`, `MainToSim`, `SimToMain`), discriminated narrowing on `setSidekickState` (`upsert`, `clear:<id>`, `clear:all`), closed-enum `isSidekickRenderWork`, and compile-time checks rejecting sensitive/unbounded fields (`ownerId`, `queue`, `commandId`, `prompt`, `areaEdits`) on `SidekickRenderState`.

## Verification

- `pnpm --filter @arcward/core typecheck` passed (`tsc --noEmit -p tsconfig.json`).
- `pnpm --filter @arcward/core lint` passed (`biome check .`, 59 files).
- `pnpm test core` passed (`23/23` files, `161/161` tests in Vitest).
- Full workspace off-GPU `pnpm check --strict --browser=none` result recorded on the pull request against the final commit SHA.
- Contract-only package change: zero frame-loop or GPU execution introduced (all consumers remain behind `?flags=sidekick`).
