# 2026-12-13 — Wave 20: `SidekickDO` Server Continuation (`#4878`)

- Agent: `[antigravity gemini-flash-next]`
- Branch: `antigravity/feat-4878-collector-sidekick-do`
- Issue: `Refs #4878` (`docs/tasks/collector-sidekick-do.md`, Design 39 §7 & §9)
- Draft PR: `#5795`

## What Was Built (Strictly inside `apps/collector/src/sidekick-do/**`)

Implemented the complete offline sidekick Durable Object continuation runtime, gateway router, binary/wire codecs, deterministic runner, and Miniflare integration test suite strictly inside `apps/collector/src/sidekick-do/**` (zero edits to `worker.ts`, `router.ts`, `env.ts`, `wrangler.jsonc`, `packages/core/**`, or `packages/sim/**`, ready for final wiring once `#4868` and root `wrangler.jsonc` binding follow-ups land):

- `apps/collector/src/sidekick-do/types.ts` (`183 <= 600` LOC): canonical `v1:sidekick:<ownerId>:<n>` naming (`sidekickDoId`, `resolveSidekickIdentity`), owner ID validation, lease/op-log contracts, caps (`500 ms` 2 Hz alarm interval, `8 h` wall cap, `30 s/UTC-day` CPU budget, `25 ms`/`4 ops` slice guard, `30 d` private retention purge), and metrics constants (`sidekick.do.cpu_ms`, `sidekick.do.alarms`, `sidekick.do.active`).
- `apps/collector/src/sidekick-do/auth.ts` (`78 <= 600` LOC): fail-closed owner authentication using `#4859` server-issued identity (`verifyAgentToken` / existing signed `arcward_id` cookie with no unauthenticated cookie minting).
- `apps/collector/src/sidekick-do/codec.ts` (`457 <= 600` LOC): validated wire/binary framing (`encodeSidekickSnapshotWire`, `decodeSidekickSnapshotWire`, `packAreaEditsBinary`, `unpackAreaEditsBinary`, `parseResolvedRefsMap`). Validates `RingSpec.seed` strictly as uint64 `bigint` (no raw casts), checks owner matching on `state` and every `SidekickTask`, rejects prototype-pollution keys and `placeMemory`/`prompts`/`memory`, and validates packed `DigSnapshot` buffers.
- `apps/collector/src/sidekick-do/runner.ts` (`515 <= 600` LOC): deterministic server stepping (`SidekickRunner`) and exact client replay (`replaySidekickOpLog`, `bytesEqualArrayBuffer`) using only public `@arcward/core`, `@arcward/worldgen`, and `@arcward/sim` exports (`createVolumeStore`, `ringContext`, `groundFor`, `groundWithVolume`, `DigEditLog`, `importDigSnapshot`, `exportDigSnapshot`, `isDigPosOnOptionBWindow`). Refuses Option-B glass window zones (`protected`), blocks on unresolved `@place:`/`feature:` refs (`unresolved`), stops on foundation bedrock, and authors edits `agent:sidekick:<ownerId>:<n>`.
- `apps/collector/src/sidekick-do/http.ts` (`156 <= 600` LOC) & `apps/collector/src/sidekick-do/sidekick-do.ts` (`559 <= 600` LOC): `SidekickDO` enforcing single-writer versioned leases (`409 stale_lease` / `lease_conflict`), `worldScope: 'private'` scoping (`403 shared_world_disabled`), alarm-sliced execution across cold restarts, take-back lease revocation before returning replay ops, explicit `/ack` payload purge, 30-day retention auto-purge, and cost metrics emission (`onMetric` + optional `OBS_AE`).
- `apps/collector/src/sidekick-do/route.ts` (`128 <= 600` LOC), `public.ts` (`27 <= 600` LOC), & `dev-harness.ts` (`25 <= 600` LOC): authenticated `/_/sidekick/:sidekickId/{handoff,take-back,ack,status}` gateway with same-origin checks, dual per-identity + per-IP rate limiting (`RL_WORLD_WRITE_ID` / `RL_WORLD_WRITE_IP`), owner-bound DO ID derivation, plus an isolated `unstable_startWorker` DO harness for Miniflare verification without altering `apps/collector/wrangler.jsonc`.
- `apps/collector/src/sidekick-do/sidekick-do.test.ts` & `sidekick-do.worker.test.ts`: comprehensive unit, restart, cap, security, rate-limit, deterministic parity, and real Miniflare/`workerd` Durable Object alarm integration tests.

## Measurements

- **Server slice CPU cost (`@arcward/perfkit` `measureBudget`, 3 rounds / 1 warmup, 2-op `flatten` slice on `small` ring):**
  - Best: **`7.48 ms`**, normalised: **`2.62 ms`** (runner factor `4.04`, well within the `25 ms` slice ceiling / `250 ms` 10x test guard).
  - Cost metrics verified: `sidekick.do.cpu_ms` (measured separately from wall-clock elapsed time via `cpuNow`), `sidekick.do.alarms`, and `sidekick.do.active`.
- **Deterministic replay & Miniflare verification (`pnpm --filter @arcward/collector exec vitest run ...`):**
  - `src/sidekick-do/sidekick-do.test.ts`: `6/6` tests passed (`482 ms`), confirming byte-for-byte chunk parity (`bytesEqualArrayBuffer`) between multi-alarm restarted `SidekickDO` + client `replaySidekickOpLog` and uninterrupted local client `SidekickRunner`.
  - `src/sidekick-do/sidekick-do.worker.test.ts` (real `workerd`/Miniflare Durable Object via `unstable_startWorker`): `1/1` integration test passed (`2.67–3.61 s`), proving real DO storage, scheduled alarms, stale lease rejection (`409`), cross-owner denial (`403`), replay parity, and `/ack` purge.
- **Full off-GPU verification (`pnpm check --strict --browser=none`):** recorded on Draft `PR #5795`.
