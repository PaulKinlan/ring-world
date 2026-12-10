---
date: 2026-12-10
agent: antigravity gemini-4-neon (m2-world)
topic: feat-web-fauna-ecology-journal-hardening
---

# 2026-12-10 — Harden `apps/web/src/{fauna,ecology,journal}/**` (PR #134)

## Summary
Hardened the cohesive 3-module M3/M4 living-world & field-journal bridges (`apps/web/src/fauna/`, `apps/web/src/ecology/`, and `apps/web/src/journal/`) against prototype-pollution function leaks, null-pass / non-array worker crashes, NaN creature-distance inclusion bugs, unvalidated render-batch payloads, unbounded OPFS/IDB JSON reads, and hung IndexedDB promises.

## Root Causes Fixed
1. **`apps/web/src/fauna/{habitat-flavor,calls,render-bridge}.ts`:**
   - Fixed prototype-pollution function leak in `resolveFaunaBiomeFlavor` (`FAUNA_BIOME_FLAVORS['toString']` returned `Object.prototype.toString`!) via `Object.hasOwn`, control-char stripping, `128`-char slug cap, array `spec` guard, and new `hasCuratedFaunaBiomeFlavor` helper.
   - Hardened `fauna/calls.ts`: fixed **NaN creature distance bypass** in `evaluateSpatialCallResponse` (`!(NaN > r2)` previously counted corrupt NaN creatures as within call radius!), bounded `creatureCount` against typed-array lengths, guarded nullish `spec`/`pos` in `normalizeRingPosSNorm`/`sNormToTileCoords`, enforced `Object.hasOwn` + control-char stripping + `ringKey`/`seasonKind` length caps in `ingestEcologySnapshotInto`, and made `optionBFaunaWindowPairCount` case-insensitive & array-safe.
   - Hardened `fauna/render-bridge.ts`: fixed `takesFaunaBatch(null)` & non-array `passes` `TypeError` crashes; added `isValidFaunaBatch` validation (bounded `count <= 8192`, typed-array length checks, `Array.isArray(species)`, `256`-char `ringKey` cap) + `Object.hasOwn` & `!Array.isArray` on `isFaunaPortMessage` and `onPortMessage`; guarded nullish `port`, nullish `src`/missing typed arrays in `createFaunaBatchPacker`, and isolated `bindPort`/`scope`/`baseHooks`/`obs.error`.
2. **`apps/web/src/ecology/{render-bridge,flavor,migration-bridge}.ts`:**
   - Fixed `takesEcology(null)` `TypeError` crash in `ecology/render-bridge.ts`; enforced `Object.hasOwn` across `sanitizeEcologyFieldState`, `isEcologyPortMessage`, and `onPortMessage` with `256`-char `ringKey` cap; guarded nullish `port` and isolated `bindPort`/`scope`/`baseHooks`/`obs.error`.
   - Hardened `ecology/flavor.ts` (control-char stripping, `128`-char slug cap, array `spec` guard, `-0 -> 0` in `classifyEcologyOptionBStrip`) and `ecology/migration-bridge.ts` (nullish `summary` in `formatMigrationHudText`, nullish `spec`/`grid`/`flowScratch`/`out` and non-finite `uNorm`/`activeCorridorCount` in `sampleWebEcologyMigrationInto`).
3. **`apps/web/src/journal/store.ts`:**
   - Exported `MAX_JOURNAL_SAVE_BYTES = 1_048_576` and `MAX_JOURNAL_RING_KEY_LEN = 256`; enforced UTF-8 byte budget BEFORE `JSON.parse` in `parseSnapshotText` and before writes in `save()` / `drainPending()`.
   - Enforced `Object.hasOwn` on parsed journal snapshot records, guarded non-string `hashRingKey` and nullish/array `opts`, clamped `debounceMs` to 32-bit timer max, added `req.onblocked` (in `openIdb`) and `tx.onabort` (in `idbGet`) to prevent hung promises, and isolated `window` `pagehide` listener errors.

## Verification
- `./node_modules/.bin/biome check apps/web/src/fauna/ apps/web/src/ecology/ apps/web/src/journal/`: 22 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/fauna/ src/ecology/ src/journal/ src/skeleton/bundle-diet.test.ts`): 10/10 files, 41/41 PASS
- `./node_modules/.bin/vite build apps/web`: PASS
