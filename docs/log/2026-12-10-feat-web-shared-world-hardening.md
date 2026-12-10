# Client-Side Shared-World Sync & Store-Bridge Hardening (`?flags=shared-world-sync`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-web-shared-world-hardening`
- **Scope:** `apps/web/src/shared-world/{types.ts,client.ts,store-bridge.ts,shared-world.test.ts}`

## Summary

Hardened the Phase-1 `/w/` shared-world sync client and store bridge (`apps/web/src/shared-world/**`) to align with our hardened collector endpoints (`#3892` + `#3907`):

1. **Defaulted Option B & Region Bounds (`types.ts`):**
   - Fixed `resolveSharedWorldOptionBPairCount` to treat non-finite `bands` (e.g. `NaN`) on `ends === 'caps'` + `oneill-banded-v1` identically to omitted `bands` (`3` pairs = `3L+3W`), while honoring explicit finite Option A (`bands < 2 -> 0`).
   - Exported `SHARED_WORLD_MAX_REGION_COORD = 1_000_000_000` and `isBoundedRegionCoord` matching collector `WORLD_MAX_REGION_COORD`.
2. **Mid-Flight `flushQueue` Eviction/Stop Safety & `Object.hasOwn` Remote Op Guards (`client.ts`):**
   - Fixed a concurrency race in `flushQueue()`: when `enqueueOp` evicted `pending[0]` while it was in flight (or `stop()` ran mid-flight), `this.#pending.splice(i, 1)` previously spliced the wrong surviving op! Now re-resolves `liveIdx = this.#pending.indexOf(entry)` after every `await`, checks `this.#stopped`, and scopes `#seenClientOpIds` insertion to `this.#ringKey === entry.ringKey`.
   - Guarded `enqueueOp` and `pullRegion` with `isBoundedRegionCoord(rs)` / `isBoundedRegionCoord(ru)`.
   - Hardened `isValidRemoteOp` with `Object.hasOwn` lookups, bounded `rs`/`ru`, and non-empty `action`/`entityId`/`clientOpId`/`authorId`.
3. **Store-Bridge Collector Parity (`store-bridge.ts`):**
   - Hardened `isValidPos` with `Object.hasOwn`, signed int32 `ts0` (`[-0x80000000, 0x7fffffff]`), and physical coordinate bounds (`|s| <= 1e6`, `|u| <= 1e10`, `|h| <= 1e7`).
   - Hardened `isValidVec3` to reject degenerate zero-length / huge vectors (`magSq in [1e-6, 4]`) and bounded `marking` `radiusM` to `[0.2, 1.5]` (matching `apps/collector/src/routes/world-validate.ts`).

## Verification

- `biome check apps/web/src/shared-world/`: PASS (0 issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/shared-world/shared-world.test.ts` + `src/skeleton/bundle-diet.test.ts`): PASS
- `vite build apps/web`: PASS
