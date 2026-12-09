# 2026-12-09 — Phase-1 Shared-World Client Sync (`?flags=shared-world-sync`)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-web-shared-world-sync`

## What changed

Implemented Phase-1 browser shared-world sync adapter (`docs/design/22-multiplayer.md`, `#2885`) strictly inside `apps/web/src/shared-world/` and `apps/web/src/flags/shared-world-sync.ts`:

1. **Level-5 (`2,048 m`) Region Geometry & Untouched `/r/` Isolation (`apps/web/src/shared-world/types.ts`):**
   - `regionCoordForPos()` and `neighborRegionCoords()` compute exact Level-5 (`2,048 m`) `(rs, ru)` region keys wrapped modulo `circumferenceM` using component-wise tile wrapping (zero seam at `s = 0 / C`, overflow-safe at extreme `ts0 = 1e307`).
   - `isSharedWorldPathname()` enforces strict `/w/` vs `/r/` separation.
2. **Async HTTP Sync Client (`apps/web/src/shared-world/client.ts`):**
   - Cursor-based `GET /_/w/:ringKey/region/:rs/:ru?since=&limit=&hideAgents=1` pagination draining `hasMore` pages cleanly with per-region monotonic cursors and `seq`/`clientOpId` deduplication (skipping self-echoed outgoing ops cleanly).
   - Bounded idempotent `clientOpId` outgoing retry queue to `POST /_/w/:ringKey/ops` with capped exponential backoff on `429`/`5xx`/network faults, immediate permanent-rejection cleanup on `400`/`403`/`409`/`413`/`415`, optional `readPos` sampler before every sync pass, and `online`/`visibilitychange` pause/resume.
   - Zero network traffic on `/r/` untouched worlds unless explicitly opted in.
   - `setHideAgents(hide)` human-sovereignty AI explorer filter with clean cursor reset on re-enable.
3. **Sim Op-Log & Local Store Bridge (`apps/web/src/shared-world/store-bridge.ts`):**
   - Bidirectional encoders & validators connecting `SharedWorldSyncClient` to real `@arcward/sim` `RingCairnLog`, `RingEchoStoneLog`, and `RingMarkingLog` plus optional `CairnStore` / `EchoStoneStore` / `WorldMarkingStore` persistence.
4. **App Lifecycle & Lazy Flag (`apps/web/src/shared-world/boot.ts`, `apps/web/src/flags/shared-world-sync.ts`):**
   - Lazy dynamic-imported `?flags=shared-world-sync` flag (auto-discovered by `skeleton/flags.ts` and `flag-hub/presets.ts`, zero `flag-hub` edits), sampling `app.readLiveView()` / `app.readCurrentView()` and subscribing to `app.onRingChange()` while dispatching `arcward:shared-world-sync` status events.
5. **Tests (`apps/web/src/shared-world/shared-world.test.ts`):**
   - 9 unit + integration tests covering wrap-seam geometry, extreme `ts0`, `/r/` zero-fetch silence, paginated cursor polling + `hideAgents`, backoff/dedupe/permanent-rejection retry queue, real sim op-log + store bridging (`place`/`stamp`/`recharge`/`remove`/`erase` + self-echo dedupe), offline/online resume with `readPos`, and `attachSharedWorldSync` lifecycle teardown.

## Verification

- `node tools/check/src/cli.ts`: PASS (all 13 repo checks)
- `pnpm exec biome check apps/web/src/shared-world apps/web/src/flags/shared-world-sync.ts`: PASS (`6` files, `0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/web exec tsc -p tsconfig.node.json --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/shared-world/shared-world.test.ts src/flag-hub/ src/skeleton/flags.test.ts`: PASS (`5/5` files, `28/28` tests, `1.22 s`)
- `pnpm --filter @arcward/web exec vite build`: PASS (`942` modules, `1.38 s`)
