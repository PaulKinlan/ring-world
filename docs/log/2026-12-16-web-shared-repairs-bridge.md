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

## Stage-1 Verification (Off-GPU, Zero Chromium)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`: passed on `964228fe8` in `38 s` (`repo checks` all 24 checks passed in `5.7 s`; `@arcward/web:test:node` `480/480` files, `2,924/2,924` tests; `@arcward/web:lint` `1,837` files clean; `@arcward/web:build` + `bundle-budget: passed`).
- `pnpm --filter @arcward/web exec vitest run --project node src/ring-repairs/shared-bridge.test.ts src/ring-repairs/water-house.test.ts src/ring-repairs/model.test.ts`: `3/3` files, `14/14` tests passed in `3.26 s`.
- `pnpm --filter @arcward/tool-check test`: `32/32` files, `234/234` tests passed in `8.46 s`.
- Waiting on upstream `PR #6770` (`#6766`) and `PR #6771` (`#6767`) to land on `main` before Stage-2 `[chromium-slot]` full browser `pnpm check` and preview verification (Draft PR stays draft until then).

## Unpark after `#6771` landed (`origin/main@0e9c409da`)

Both prerequisites are on `main` (`#6766` via `PR #6770`; `#6767` via `PR #6771`, "Authorize shared repair writers and broadcast progress across isolates"). Merged `origin/main@0e9c409da` into this branch with `git merge` (no conflicts, no rebase).

### Contract audit against the merged collector (`apps/collector/src/ring-repairs/`)

| Collector behaviour (`route.ts`, `notices.ts`, `store.ts`, `validate.ts`) | Web bridge (`shared-bridge*.ts`) |
| --- | --- |
| `GET/HEAD /_/w/:ring/repairs` → `RingRepairsDocument` (`ring.ringKey`, `repaired`, `faults[]`, `latestSeq`, `notices`) | Hydrates from it, rejects `ring.ringKey` mismatch; unchanged |
| `x-arcward-ring-spec` read by `requestCatalog` on GET, SSE, POST | Sent on all three via `ring-spec-header.ts`; unchanged |
| `GET .../repairs/events?sinceSeq=` served by the per-ring `RingRepairsDO` (subscribe-then-read, folds racing completions into `snapshot`, `repairComplete` with `id: seq`, id-less monotone `repairProgress`, closes slow readers) | `fetch` SSE loop resumes from `latestSeq` on close; folds `snapshot` `faults[].completed`, ignores stale progress; unchanged |
| `POST .../:fault/work` closed body `{ amount, clientOpId, stepIndex, playerPos }` on `/_/w/` | Sends exactly those four keys; unchanged |
| `201` accepted / `200` replay (`workAdded: 0`) with `notice` | Handled; unchanged |
| `401 invalid_identity` (tampered identity cookie) | **New:** `identity_invalid` outcome, asks for a reload, does **not** latch read-only (not a membership verdict) |
| `403 read_only` for identities without an `owner` / `collaborator` ring grant, including freshly minted anonymous identities (no cookie returned) | Latches read-only spectator mode; SSE keeps following; no further POSTs; unchanged |
| `409 already_repaired` / `step_conflict` / `op_conflict`, `422 outside_site`, `400`/`413`/`415` validation | Handled; unchanged |
| `429 work_cap_exceeded` (per-fault hourly cap, body `retryAfterS`) vs **`429 rate_limited`** (edge per-identity / per-IP limiter, `Retry-After: 60`) | **New:** `rate_limited` outcome with its own "Too many shared repair requests" message; the cap keeps the hourly-limit message |
| `503 repairs_unavailable` / `identity_unconfigured` | Bounded retry with the same `clientOpId`, then `network_error`; unchanged |

No temporary local mirrors were used in this PR; all wire types stay local to `apps/web` and match the merged collector shapes. No `packages/core` edits.

### Changes in this pass
- `apps/web/src/ring-repairs/shared-bridge.ts` (`592` LOC): `401 invalid_identity` and `429 rate_limited` handling; header comment updated for the `#6771` authority model.
- `apps/web/src/ring-repairs/shared-bridge-sse.ts`: `SharedWorkStepOutcome['code']` gains `rate_limited` and `identity_invalid` (consumers only log the code and show `message`).
- `apps/web/src/ring-repairs/shared-bridge-auth.test.ts` (new): `401` without read-only latch; `429 rate_limited` (`Retry-After: 60`) vs `work_cap_exceeded` (`retryAfterS: 900`); spectator `403` latch with exactly one POST; DO-folded `snapshot` + `repairComplete` (`id: 7`) completing once.
- Targeted: `vitest --project node src/ring-repairs` `5/5` files, `19/19` tests.

### Stage-1 after unpark (`--strict --browser=none`, `0` Chromium)
- Merged `origin/main` again (`b18e52218`, `MAIN_AHEAD=0`).
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` on `b18e52218`: `repo checks` passed in `4.6 s`; `4/4` affected tasks passed in `31.2 s` (`@arcward/web:test:node` `501` files / `2,985` tests, including `shared-bridge.test.ts`, `shared-bridge-auth.test.ts`, `shared-proof.test.ts`, `water-house.test.ts`); `bundle-budget` passed; `pnpm check passed on b18e52218 in 36 s`.
- Stage-2 (`[chromium-slot]`) still to run `shared-bridge.browser.test.ts` and the full browser suite.

## Stage-2 (`[chromium-slot]`, merged `origin/main@42a083d34`)
- Merged `origin/main@42a083d34` with `git merge` (`543fa1dbd`, no conflicts).
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on `543fa1dbd` (default browser workers, `ARCWARD_BROWSER_WORKERS` unset):
  - `repo checks`: passed in `5.9 s`.
  - `typecheck, lint, Node tests, and build (affected)`: `4/4` tasks passed in `35.2 s` (`@arcward/web:test:node` `501` files / `2,985` tests, incl. `shared-bridge.test.ts` `4/4` and `shared-bridge-auth.test.ts` `2/2`).
  - `bundle-budget ratchet (post-build)`: passed.
  - `browser tests (full: @arcward/collector)`: `2/2` tasks passed in `7.0 s`.
  - `browser tests (targeted: @arcward/web, 5 affected + 3 smoke)`: `7` files / `33` tests passed in `11.0 s`, incl. `src/ring-repairs/shared-bridge.browser.test.ts`.
  - `browser tests (targeted copy fallback: @arcward/web)`: `1` file / `11` tests passed in `3.9 s`.
  - `pnpm check passed on 543fa1dbd in 64 s` (`CHROMIUM_PROCS=0` afterwards).
- Re-verified exact-head `pnpm check` on the final commit before marking `PR #6780` ready.
