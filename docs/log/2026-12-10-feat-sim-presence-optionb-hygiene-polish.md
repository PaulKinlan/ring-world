# 2026-12-10 — `packages/sim/src/presence`: Option B skylight snapping, overflow-safe `ts0` delta wrap & sector control-char hygiene

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-presence-optionb-hygiene-polish`
- **Scope:** `packages/sim/src/presence/{option-b.ts,cluster.ts,demo-feed.ts,public.ts,presence.test.ts}`

## What changed
1. **Pure Option B skylight exclusion, overflow-safe wrap & sector hygiene (`option-b.ts`, `public.ts`):**
   - Added pure `@arcward/core`-only leaf `option-b.ts` exporting `resolvePresenceOptionBBandPairs`, `isPresenceSNormOnOptionBWindow`, `snapPresenceSNormToLandStrip`, `wrapPresenceAbsS`, `wrapPresenceDeltaS`, `isPresencePosOnOptionBWindow`, and `isValidPresenceSector`.
   - `resolvePresenceOptionBBandPairs` normalizes `ends === 'caps'` explicit even/odd `bands >= 2` (clamped `[1, 12]`) and defaulted/non-finite `bands` on trimmed case-insensitive `'oneill-banded-v1'` to `3` pairs (`3L+3W`), while open rings and Option A (`bands < 2`) return `0`.
   - `wrapPresenceDeltaS` uses `@arcward/core`'s `deltaPosS` directly on normal-range coordinates for bit-exact `0-ULP` parity and falls back to modular `wrapPresenceAbsS` (`TILE_BASE_M`) on extreme `ts0`/`s` magnitudes (`1e308`) or non-quantized circumferences.
2. **Overflow-safe clustering, own-property pose validation & control-char rejection (`cluster.ts`):**
   - Switched `angularOffsetAndChordM` and BOTH the WASM pre-pass and TS clustering paths for `exactPos` rally beacons to `wrapPresenceDeltaS`, preventing extreme `viewerPos.ts0` (`1e308`) from returning `NaN` or silently dropping rally beacons.
   - Tightened `isFinitePos` with `!Array.isArray` and `Object.hasOwn` on `ts0`/`s`/`u`/`h`.
   - Hardened `aggregateHeartbeats` to skip non-object entries and reject whitespace-only or C0/DEL control-byte (`< 0x20` / `0x7f`) sector labels while preserving prototype-key strings (`'__proto__'`, `'constructor'`, `'toString'`).
3. **Option B land-strip demo explorer placement & feed hardening (`demo-feed.ts`):**
   - Snapped `buildDemoHeartbeats` explorer `sNorm` positions via `snapPresenceSNormToLandStrip` so explicit and defaulted Option B cylinders never spawn demo explorers over transparent glass skylight bays.
   - Hardened `publishHeartbeat` to reject C0/DEL control bytes via `isValidPresenceSector`, trim stored sector labels, and enforce own-property finite checks on `exactPos`.
   - Isolated `obs.count`/`obs.event` in `setVisibility` with `try/catch` so telemetry errors cannot abort visibility transitions or subscriber notifications.
4. **Regression tests (`presence.test.ts`):**
   - Added end-to-end tests covering explicit & defaulted `oneill-banded-v1` Option B land-strip snapping, Option A preservation, overflow-safe `ts0 = 1e308` wrapping & `exactPos` rally clustering, prototype-inherited `RingPos` rejection, and C0/DEL control-char sector filtering.

## Verification & measurements
- `./node_modules/.bin/biome check packages/sim/src/presence/`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/presence/`: **2/2 files, 13/13 PASS**
  - `clusterPresenceBeacons(256)`: `0.0145 ms/call` (budget `< 0.050 ms`)
  - `batchOffsetsAndChords(2048)`: `wasm=0.0341 ms vs ts=0.0824 ms (2.42x)`
- `./node_modules/.bin/vitest run --root apps/web --project node src/presence/`: **2/2 files, 8/8 PASS**
- `node tools/check/src/cli.ts`: **17/17 PASS**
