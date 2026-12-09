# 2026-12-08 — Fix #1018: Transport & Address Guards

- **Agent:** `antigravity render-taa` (`gemini-4-neon-xhigh`)
- **Issue:** `#1018`
- **Branch:** `antigravity/fix-1018-transport-address-guards` (branched off `origin/main@3dba95ab`)

## What Was Done

Audited `packages/transport/src/` and `packages/address/src/` for overflow, lifecycle, error-isolation, and round-trip defects, filed `#1018`, wrote TDD failing tests first (`4/4` files RED), and implemented minimal fixes inside `@arcward/transport` and `@arcward/address`:

1. **`packages/transport/src/channel.ts` (`Channel.request`):** Clamped `setTimeout` delay to `MAX_TIMEOUT_MS = 2_147_483_647` so finite `timeoutMs > 2^31 - 1` never overflows Node/Chromium's 32-bit timer limit into an immediate 1 ms spurious `TimeoutError`.
2. **`packages/transport/src/heap.ts` (`IndexedHeap.push`):** Delegated to `this.update(item)` when `this.has(item)` is already true so re-pushing an item in the heap cannot create a duplicate ghost entry or corrupt `heapIndex`.
3. **`packages/transport/src/snapshot.ts` (`SnapshotReader` & `SnapshotWriter.publish`):**
   - Validated `source.byteLength === safeBytes` when constructing `SnapshotReader` with a `SharedArrayBuffer`, matching copy mode's strict size check.
   - Delivered snapshot copies to all remaining healthy ports before rethrowing the first port error in `SnapshotWriter.publish()`.
4. **`packages/transport/src/job-pool.ts` (`JobPool.broadcast`):** Delivered broadcast messages (such as `setRing`) to all remaining healthy worker ports before rethrowing the first port error.
5. **`packages/address/src/address.ts` (`formatAddress`):** Validated `decodeSector(rawSector) !== null` before emitting `sector` (and its dependent `x,y`), matching `gen`/`class`/`star`/`light`/`flags` so invalid sectors never produce unparseable or query-injecting URLs.
6. **`packages/address/src/syllables.ts` (`wordToNumber`):** Checked `Number.isSafeInteger` during base-375 accumulation and offset addition so words decoding above `Number.MAX_SAFE_INTEGER` (for `maxSyllables >= 7`) return `null` instead of losing integer precision.

## Verification (Post-Final-Edit)

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm exec biome check packages/transport packages/address`: **PASS** (`39` files, `0` warnings/errors)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: **PASS** (`18/18` across all 9 affected packages in `1.37 s`)
- `pnpm --filter @arcward/transport test`: **PASS**
  - Isolated (`node` + `chromium-isolated`): `8/8` files, `39/39` tests in `2.06 s` (`stress shared=true`: `3131` reads, `0` torn)
  - Copy fallback (`vitest.copy.config.ts` `chromium`): `4/4` files, `25/25` tests in `1.20 s` (`stress shared=false`: `5000` reads, `0` torn)
- `pnpm --filter @arcward/address exec vitest run`: **PASS** (`5/5` files, `91/91` tests in `530 ms`; `20k` round-trips PASS, `featureName` `1,000` names `0.57 ms` < `5 ms`)
- `pnpm --filter @arcward/web build`: **PASS** (`434` modules transformed, built in `342 ms`)
