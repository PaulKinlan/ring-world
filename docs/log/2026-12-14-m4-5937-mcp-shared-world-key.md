# 2026-12-14 — m4-5937-mcp-shared-world-key (#5937)

- Tool/Model: Antigravity (`m4-mcp-key`, `gemini-4-hydrogen`)
- Branch: `antigravity/m4-5937-mcp-shared-world-key` (from `origin/main` `ede57d626`)
- Issue: `#5937` (`[mcp-shared-world-key]`)

## What was wrong

- `apps/collector/src/mcp/world-session.ts` (`resolveRingRuntime`) built specs via `ringSpecFromName(key, mergedOverrides)` without `{ classAtmosphere: true }`, whereas `/w/` web clients build `app.spec` with `classAtmosphere: true` (default core flag in `apps/web/src/app.ts`). For `delvor-furraszen`, web produces `1-dev:06f9910c7bde3b8a:aeacd557f559f2a0` while MCP produced `1-dev:06f9910c7bde3b8a:43888c20ad3937f9`.
- `apps/collector/src/mcp/tools.ts` (`place_cairn`, `place_echo_stone`, `submit_shared_edit`, `get_shared_world_activity`, plus `observe_surroundings` / `move_to` presence emission) and `hydrateRegionOpsFromD1` in `world-session.ts` stored, queried, and emitted under the raw ring name (`rt.ringKey`) instead of the canonical `ringKey(spec)`.
- Passing an explicit canonical `gen:seed16:hash16` ring key to `resolveRingRuntime` fed the canonical string to `ringSpecFromName` as a ring name, generating an unrelated ring.
- `validateStrictRingKey` in `apps/collector/src/mcp/v9-orbital-shared-transit.ts` rejected every string containing `:`, hiding live canonical shared worlds stored in D1 from `list_active_shared_worlds`.

## What changed

- `apps/collector/src/mcp/shared-world-key.ts` (new, 117 LOC):
  - Shared canonical world key helper module exporting `SHARED_WORLD_RING_OPTIONS = { classAtmosphere: true }` matching `/w/` web players, `parseMcpRingKey` / `parseStrictMcpRingKey` (accepting ring names and valid canonical `gen:seed16:hash16` keys while rejecting malformed colon strings and `..` traversals), `resolveSpecForCanonicalKey` (recovering curated presets or `ringSpecFromSeed` across `classAtmosphere` / `terrainVersion` candidates while preserving explicit canonical keys), and `ringKeySqlFilter` (`ring_key IN (?1, ?2)` vs `ring_key = ?1`).
- `apps/collector/src/mcp/world-session.ts` (598 LOC):
  - Updated `resolveRingRuntime` to build named rings with `SHARED_WORLD_RING_OPTIONS`, resolve canonical keys via `resolveSpecForCanonicalKey`, and expose `canonicalRingKey` on `CachedRingRuntime`.
  - Updated `hydrateRegionOpsFromD1` to query `rt.canonicalRingKey` (plus legacy `rt.ringKey` via `ringKeySqlFilter` when different).
- `apps/collector/src/mcp/tools.ts`:
  - Updated `place_cairn`, `place_echo_stone`, and `submit_shared_edit` to read/write D1 (`world_ops`, `shared_edit_ops`, `shared_chunk_snapshots`) under `session.canonicalRingKey`.
  - Updated `get_shared_world_activity` (`querySharedWorldActivity`) to query `session.canonicalRingKey` (and legacy `ringKey` when different) and return `canonicalRingKey`.
  - Updated `observe_surroundings` and `move_to` to emit `RegionShardDO` presence poses under `session.canonicalRingKey`.
- `apps/collector/src/mcp/world-activity.ts`:
  - Updated `queryWorldActivityInternal` and `resolveSpec` to resolve canonical keys and query `ring_key IN (?1, ?2)` when a ring name maps to a distinct canonical key.
- `apps/collector/src/mcp/v9-orbital-shared-transit.ts`:
  - Updated `validateStrictRingKey` to accept valid canonical `gen:seed16:hash16` keys while still rejecting malformed colon strings (`bad:colon`) and `..` traversals; applied `SHARED_WORLD_RING_OPTIONS` in `resolveEffectiveSpec` and `buildActiveWorldItem`.
- Tests:
  - Added `apps/collector/src/mcp/mcp-shared-world-key.test.ts` (unit parity + real `workerd` & D1 E2E proving MCP `place_cairn`, `place_echo_stone`, `submit_shared_edit`, `observe_surroundings`, `get_shared_world_activity`, `list_world_activity`, and `list_active_shared_worlds` interoperate with `/_/w/<webKey>/region/...`, `/_/w/<webKey>/ops`, and `/_/w/<webKey>/edits` on `delvor-furraszen`).
  - Updated `apps/collector/src/mcp/mcp-v3.test.ts` presence `shardName` expectation to `v1:<canonicalKey>:0:0` and `apps/collector/src/mcp/world-activity.test.ts` mock D1 helper for `ring_key IN (...)`.

## Scope note

- Per coordinator wave boundary, changes stay strictly inside `apps/collector/src/mcp/**` and this log (`apps/web/src/shared-world/ring-spec-header.ts` and web boot callers of `ringKey(app.spec)` for `?flags=no-class-atmosphere` stability were not modified here; tracked as a separate web follow-up).

## Checks

- `pnpm --dir tools/check test`: `28/28` files (`219/219` tests) passed (`max-loc`, `ui-hygiene`, `test-hygiene`, `ip-hygiene`, `pr-quality-guards` clean).
- Stage 1 (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`):
  - `repo checks: passed in 2.7 s`
  - `typecheck, lint, Node tests, and build (affected): passed in 28.0 s` (`5/5` Turbo tasks: `@arcward/collector:lint` 233 files, `@arcward/collector:typecheck`, `@arcward/collector:test:node` 84/84 files / 599/599 tests incl. `mcp-shared-world-key.test.ts` 3/3 in real `workerd` + D1, `@arcward/collector:build`, `@arcward/web:build`)
  - `bundle-budget: passed`
  - `pnpm check passed on b46a7c49d in 31 s` (re-verified on final log commit).
