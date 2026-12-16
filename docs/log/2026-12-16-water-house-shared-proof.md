# Water-House Shared-World Authority & Two-Client Proof (#6500, Refs #6487)

[antigravity worker] Audited whether the existing shared protocol (`apps/collector` + `apps/web/src/shared-world/`) can represent Sill Weir water-house repairs (`ls-8`, `#6499`) before lifting the `/w/` shared-world gate.

## Verdict: `NO-GO` for `/w/` shared activation

`/w/` stays gated via `isWaterHouseEligibleEnv` (`apps/web/src/ring-repairs/water-house.ts`, rejecting `shared === true`, `shared-worlds`, and `/w/*`). Releasing water-house repair authority on `/w/` requires three prerequisite fixes, filed unassigned as `found` issues:

- **`#6766`** (`collector(ring-repairs)`): `apps/collector/src/ring-repairs/ring.ts:43` (`resolveRingFaultCatalog`) parses `/r/:ring/repairs` and calls `ringSpecFromName(parsed.ring, parsed.overrides)` without `terrainVersion=2`, `classAtmosphere`, or `x-arcward-ring-spec` (`verifyRingSpecHeader`), resolving Sill Weir `ls-8` to the wrong `ringKey`; `validate.ts:42` refuses `clientOpId` (causing duplicate retries/offline reconnects to double-credit work and double-charge quota); and no endpoint validates doorway threshold (`!insideWalls`) or step order (`Isolate bus -> Replace emitter -> Rebalance rail -> Restore power`).
- **`#6767`** (`collector(ring-repairs)`): `apps/collector/src/ring-repairs/route.ts:290` auto-mints an anonymous contributor `arcward_id` cookie without shared-world ownership/membership or read-only spectator (`403`) enforcement, and `notices.ts:18` (`subscribersByRing`) broadcasts only within one Worker isolate upon completion rather than pushing multi-step progress across PoPs/isolates.
- **`#6768`** (`web(ring-repairs,shared-world)`): `apps/web/src/ring-repairs/boot.ts` & `apps/web/src/shared-world/client.ts` have no shared fault sync adapter reconciling server snapshots, idempotent work submissions, read-only spectator state, or cross-region sky/water-house state onto `/w/` (while `/_/w/:ringKey/ops` remains bounded to region-local cairns/echo-stones/markings/craft-ghosts and must not be overloaded).

## Write Trace Comparison

- **Local `/r/` (`apps/web/src/ring-repairs/`):** `onWorkStep` -> `createRingRepairsController.performWorkStep` -> `localStorage('arcward.ring-repairs.v1:<ringKey>')` + local `app.sim` (`repairArtificialSegment`) + `app.render` (`setArtificialRepairs`, `setWaterHouseSite`). Zero network traffic; blocked on `/w/`.
- **Existing collector (`apps/collector/src/ring-repairs/`):** `GET /r/:ring/repairs` -> `GET /r/:ring/repairs/events` -> `POST /r/:ring/repairs/:fault/work { amount }` -> D1 (`ring_repair_faults`, `ring_repair_work_log`, `ring_repair_notices`). Atomic completion (`WHERE completed = 0 RETURNING ...` + `UNIQUE (ring_key, fault_id)`), but unwired in `apps/web`, lacking V2 spec proof, `clientOpId`, step/threshold checks, membership/spectator ACL, and cross-isolate progress propagation.
- **Target `/w/` contract (`shared-proof.ts` reference):** Canonical `ringKey` + `x-arcward-ring-spec`, `clientOpId` idempotency, contributor vs `403` spectator/visitor ACL, `!insideWalls && inSiteRadius` validation, ordered step index, single atomic completion (`seq`), and region-independent lighting (`ls-8` segment `#9` + water-house shutter).

## Changes

- [shared-proof.ts](../../apps/web/src/ring-repairs/shared-proof.ts): Added the structured `WATER_HOUSE_SHARED_AUDIT` (`NO-GO`), deterministic `probeLegacyRepairSpecMismatch()` reproducing `ring.ts:43` V2 `ringKey` divergence vs `sharedWorldRing` (`x-arcward-ring-spec`), and a zero-prod-write authoritative reference contract & two-client proof harness (`createSharedRepairAuthority`, `createSharedProofClient`).
- [shared-proof.test.ts](../../apps/web/src/ring-repairs/shared-proof.test.ts): Verifies `NO-GO` verdict & `/w/` gating, V2 vs legacy `ringKey` mismatch (`1-dev:d1257431e23b586d:31e89f3b6ec5d7af`), simultaneous A+B race (1 logical completion + `409`), duplicate `clientOpId` retry idempotency, offline reconnect/stale cursor reload, `403` visitor/spectator refusal, `422` inside-wall/out-of-range refusal, cross-ring isolation, `2,048 m` region-boundary visibility, atmosphere preference parity (`default` vs `atmo-hifi`), and sub-50 ms ack-to-readback latency.
- [shared-proof.browser.test.ts](../../apps/web/src/ring-repairs/shared-proof.browser.test.ts): Real-DOM two-client proof (Client A `default`, Client B `atmo-hifi`, read-only Spectator C) + `/w/` gating & zero flags-off HUD verification.

## Verification

- **Stage 1 (`--browser=none`, `0` Chromium, code commit `346c04135`):**
  - `biome check apps/web/src/ring-repairs/`: `13/13` files clean.
  - `pnpm --filter @arcward/web exec vitest run --project node src/ring-repairs/shared-proof.test.ts src/ring-repairs/water-house.test.ts src/ring-repairs/model.test.ts`: `3/3` files, `13/13` tests passed in `3.22 s`.
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`: `pnpm check passed on 346c04135 in 30 s` (`repo checks: 2.9 s` all `24` checks, `typecheck/lint/Node tests/build (affected): 26.8 s`, `@arcward/web:test:node`: `479/479` files / `2,920` tests, `bundle-budget: passed`).
  - `pnpm --filter @arcward/tool-check test`: `31/31` files, `233/233` tests passed.
- **Stage 2 (browser verification, deployed preview gate check, & final `pnpm check`):**
  - **Device / browser / preview environment:** `Darwin arm64`, Chromium headless WebGPU (`vendor: apple`, `architecture: metal-3`), Cloudflare preview URL `https://5bd881fb-arcward.kinlan-test.workers.dev` (`0` production writes).
  - **Live preview checks:**
    - Bare `/` (flags off): `0` `.aw-water-house` DOM nodes, `0` console/page errors.
    - Shared world `/w/sill-weir?flags=hero-landmarks,ring-repairs`: `0` `.aw-water-house` DOM nodes, `0` `/repairs` network requests, `0` console/page errors (`/w/` strictly gated per `NO-GO` verdict).
  - **Targeted browser proof:** `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/ring-repairs/shared-proof.browser.test.ts` -> `1/1` file, `2/2` tests passed in `2.57 s` (`465 ms` test run).
  - **Reproduction commands:**
    - `pnpm --filter @arcward/web exec vitest run --project node src/ring-repairs/shared-proof.test.ts`
    - `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/ring-repairs/shared-proof.browser.test.ts`
    - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check`
  - **Full `pnpm check` on final merged head:** pending completion on final commit.
