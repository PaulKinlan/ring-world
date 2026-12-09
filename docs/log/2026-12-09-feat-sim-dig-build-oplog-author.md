# 2026-12-09 — Multiplayer Phase-1/3 Sim Prerequisite: Author Attribution, Op-Log & Rollback-by-Author for `sim/digging` and `sim/building`

- **Author:** `[antigravity gemini-4-neon]` (swarm worker `m2-audio`, implementing handoff spec `#2844`/`#2851`)
- **Branch:** `antigravity/feat-sim-dig-build-oplog-author`
- **Design reference:** `docs/design/22-multiplayer.md` (every op records author from v1; one-action moderator rollback-by-author; human & AI-agent attribution).

## What was done

1. **`packages/sim/src/digging/{edit-log,system,public,digging.test}.ts`:**
   - Added `DIG_AUTHOR_LOCAL = 'local'`, `DIG_MAX_AUTHOR_LEN = 64`, `DigAuthorKind = 'human' | 'agent'`, `sanitizeDigAuthor`, `sanitizeDigAuthorKind` (trims, strips ASCII control characters, caps to 64 chars, rejects `__proto__`/`constructor`/`prototype`), and optional `author?: string` / `authorKind?: DigAuthorKind` fields on `DigEditEntry` and `ApplyDigOptions`.
   - Extended `DigEditLog.applyEdit(ctx, store, op, tick, opts?)`, added `entriesByAuthor(author)`, and implemented exact `rollbackByAuthor(ctx, store, author)` (unwinds `before` snapshots in reverse back to the earliest matching edit, partitions removed vs surviving entries, replays surviving entries with refreshed pre-edit snapshots preserving `seq`/`tick`/`author`/`authorKind`, and prunes fully reverted chunks back to 0 B).
   - Extended `replayEdits(ctx, entries, { excludeAuthor })` and added `rollbackWorldDigByAuthor(world, author)` syncing dirty chunks and player volume ground.

2. **`packages/sim/src/building/{types,log,system,index,public,building.test}.ts`:**
   - Added `BUILDING_AUTHOR_LOCAL = 'local'`, `BUILDING_MAX_AUTHOR_LEN = 64`, `BUILDING_DEFAULT_MAX_OPS = 1024`, `BuildingAuthorKind = 'human' | 'agent'`, `BuildingOp` (`place` | `remove`), `BuildingRemoveOptions`, `BuildingRollbackResult`, `ReplayBuildingOpsOptions`, and optional `author?`/`authorKind?`/`seq?` on `BuildingPartRecord` & `BuildingSerializedPart` plus optional `nextSeq?`/`ops?` on v1 `BuildingSnapshot` (100% backward-compatible with legacy v1 snapshots and `apps/web/src/building/`).
   - Updated `RingBuildingLog` to maintain a bounded monotonic op-log (`maxOps`) backed by compacted `#baselineParts` (evicted ops fold cleanly into `#baselineParts`), added `ops`, `opsByAuthor`, `partsByAuthor`, and `rollbackByAuthor(author)` (which both removes parts placed by `author` — including evicted/legacy parts — and restores other authors' parts that `author` removed).
   - Hardened `importSnapshot()` so optional `snap.ops` are validated against `snap.parts` and `maxAbsUM`; tampered/inconsistent `ops` fall back cleanly to `#baselineParts = clone(imported), #ops = []` so tampered ops can never resurrect phantom or out-of-bounds parts.
   - Added standalone `replayBuildingOps(ops, circumferenceM, opts?)`, updated `removeWorldBuildingPart(world, partId, opts?)`, and added `rollbackWorldBuildingByAuthor(world, author)`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (all 13 checks).
- `biome check packages/sim/src/digging packages/sim/src/building` (`17` files): **0 issues**.
- `tsc --noEmit` on `packages/sim` and `apps/web`: **PASS** (`0` errors).
- `packages/sim` Node Vitest `src/digging/ src/building/`: **3/3 files, 34/34 tests PASS** (`2.59 s`; `digging.tick idle = 0.03 us/tick`, `building tick(64 parts) = 0.00003 ms/call`, `evaluateShelter(512 parts) WASM = 0.0221 ms`).
- `apps/web` Node Vitest `src/digging/ src/building/`: **4/4 files, 21/21 tests PASS** (`1.95 s`, 100% backward-compatible).
