# 2026-12-16 — Web Shared Repairs Bridge (`#6768`)

- **Issue:** `#6768` (`Refs #6500, #6487`)
- **Role:** `[antigravity worker]`
- **Branch:** `antigravity/web-shared-repairs-bridge-6768`
- **Upstream prerequisites (in flight while staging):** `PR #6770` (`#6766`) and `PR #6771` (`#6767`)
- **Decision / Scope:** Keep `/w/` Water House activation strictly gated until the authoritative bridge connects cleanly to `/_/w/:ringKey/repairs` (never faking local writes as shared or persisting `/w/` fault progress in `localStorage`). Bare `/` and local `/r/` single-player repairs remain untouched.

## What Was Built

1. **Authoritative `/w/` Bridge & Wire Protocol (`apps/web/src/ring-repairs/shared-bridge*.ts`):**
   - `apps/web/src/ring-repairs/shared-bridge-sse.ts` (`246` LOC): Wire types, origin normalization, abortable sleep/retry helpers, and `fetch`-backed SSE stream + reconnect loop (`GET /_/w/:ringKey/repairs/events?sinceSeq=...`) carrying the required `x-arcward-ring-spec` proof header (`EventSource` cannot send custom headers).
   - `apps/web/src/ring-repairs/shared-bridge-view.ts` (`200` LOC): Shared-mode `RingRepairsController` view adapter delegating lighting masks, site proximity, and step labels to `@arcward/sim`'s `RingRepairLog` while disabling unconfirmed synchronous local mutations.
   - `apps/web/src/ring-repairs/shared-bridge.ts` (`566` LOC):
     - Hydrates strictly from `GET /_/w/:ringKey/repairs` (verifying `ring.ringKey === ringKey`) with zero `localStorage` usage on `/w/`.
     - Submits strictly closed 4-field `POST /_/w/:ringKey/repairs/:faultId/work` bodies `{ clientOpId, stepIndex, amount, playerPos }` (sanitized 4-key `RingPos`) with bounded retries using the same `clientOpId` so transient post-commit `5xx`/network drops replay idempotently as `200` (`workAdded: 0`).
     - Handles `403 read_only` by latching read-only spectator mode while preserving live SSE updates; refreshes authoritative snapshot on `409 step_conflict` / `already_repaired`; leaves progress intact on `422 outside_site` and `429 work_cap_exceeded`.
     - Monotonically folds live `snapshot`, `repairProgress`, and `repairComplete` SSE frames across regions/isolates and emits completion notices strictly once per fault.
2. **Minimal Runtime & Encounter Wiring (`boot.ts`, `water-house.ts`, `water-house-ui.ts`):**
   - Added `authoritativeShared?: boolean` to `isWaterHouseEligibleEnv` (`water-house.ts`), keeping `/w/` and `shared: true` strictly blocked unless `authoritativeShared === true`.
   - Updated `attachRingRepairs` (`boot.ts`) to use `createSharedRepairBridge` on `/w/` / `shared: true`, mounting the Water House encounter and sending `setWaterHouseSite` / artificial light masks only after authoritative snapshot connection succeeds, without re-firing completion audio cues on already-completed reloads.
   - Added `Read-only spectator` / `Syncing step...` disabled action states and `data-shared` / `data-read-only` attributes cleanly (`water-house.ts`, `water-house-ui.ts`).
3. **Unit & Browser Tests:**
   - `apps/web/src/ring-repairs/shared-bridge.test.ts` (`507` LOC): Node verification of `x-arcward-ring-spec` headers, closed 4-field `POST` body, idempotent `clientOpId` `503 -> 200` replay, `409 step_conflict` snapshot refresh, `403 read_only` latch, `422` / `429` handling, cross-region SSE reconnect (`sinceSeq`), and fail-closed offline/`ringKey` mismatch gating.
   - `apps/web/src/ring-repairs/shared-bridge.browser.test.ts` (`374` LOC): Browser integration coverage (to execute in Stage-2) for spectator `403` UX, cross-region SSE shutter/sky completion, and reload hydration with zero `localStorage` writes.
