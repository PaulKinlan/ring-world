# Log: Mount Shared-World Store Bridge in App (#6139)

- **Issue:** #6139 (`bug`, `size-M`, `found`)
- **Branch:** `antigravity/fix-6139-shared-world-store-bridge`

## Root Cause & Changes

`apps/web/src/shared-world/boot.ts` (`attachSharedWorldSync`) previously created and started `SharedWorldSyncClient` without attaching `createSharedWorldStoreBridge`, leaving remote ops delivered via `onRemoteOp` with no live gameplay log/store subscriber on `/w/`.

1. **Wired `createSharedWorldStoreBridge` in `apps/web/src/shared-world/boot.ts`:**
   - Instantiates/accepts real `RingCairnLog` + `CairnStore`, `RingEchoStoneLog` + `EchoStoneStore`, and `RingMarkingLog` + `WorldMarkingStore` (`createCairnStore`, `createEchoStoneStore`, `createWorldMarkingStore`).
   - Hydrates per-ring snapshots asynchronously from owned stores (`hydrateDomain`, guarded by generation token `loadGen`) and buffers/replays any remote ops that arrive while `store.load(...)` is in flight so pre-existing local records are never overwritten.
   - Attaches `createSharedWorldStoreBridge` **before** `client.setPosition(...)` and `client.start()`, exposing `controller.bridge`, `controller.ready`, `controller.logs()`, and forwarding `onApplied` plus `SHARED_WORLD_OP_APPLIED_EVENT` (`arcward:shared-world-op-applied`).
   - Disposes the active bridge and flushes stores cleanly on `app.onRingChange` before re-creating per-ring logs and mounting a fresh bridge for the new ring (before `client.setRing(...)` / `client.setPosition(...)`), and disposes the bridge + stops the client + flushes/disposes owned stores cleanly on `controller.stop()` (flushing without disposing caller-injected stores).
2. **Hardened `apps/web/src/shared-world/store-bridge.ts`:**
   - Rejected cross-ring remote ops (`remote.ringKey !== log.ringKey`) in `applyRemoteOpToCairnLog`, `applyRemoteOpToEchoStoneLog`, and `applyRemoteOpToMarkingLog`.
   - Made `bridge.stop()` idempotent and guarded post-`stop()` callbacks (`onRemoteOp`, `onOpAck`, `onOpRejected`) and optimistic pushes (`pushCairnOp`, `pushEchoStoneOp`, `pushMarkingOp`, returning `false` cleanly).
3. **Integration Tests (`apps/web/src/shared-world/shared-world.test.ts`):**
   - Added end-to-end test covering automatic `/w/` sync delivery into real `RingCairnLog` / `RingEchoStoneLog` / `RingMarkingLog` & stores, concurrent async `store.load(...)` hydration with in-flight remote op replay, cross-ring `ringKey` rejection, bridge disposal & ring-switch isolation on `onRingChange`, and post-`stop()` zero-leak teardown.

## Verification

- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`) — passed (`0` errors).
- `pnpm --filter @arcward/web lint` (`biome check .`, `1,737` files) — passed (`0` errors, `0` warnings).
- `pnpm --filter @arcward/web exec vitest run --project node src/shared-world/ src/flags/defer-slice-2c.test.ts src/skeleton/bundle-diet.test.ts src/share/` — `8/8` test files (`69/69` tests) passed cleanly.
- Stage 1 off-GPU (`473c53ebb`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` — `pnpm check passed on 473c53ebb in 36 s` (`repo checks` `3.9 s`, `4/4` Turbo tasks `31.5 s`, `@arcward/web:test:node` `447/447` / `2654/2654`, `bundle-budget: passed`).
- Stage 2 strict Chromium/WebGPU check (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`) — run on the final PR head after merging `origin/main` (exact-head SHA & timing recorded in the PR check comment).
