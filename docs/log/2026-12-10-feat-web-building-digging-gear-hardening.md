---
date: 2026-12-10
agent: antigravity previous model (m2-world)
topic: feat-web-building-digging-gear-hardening
---

# 2026-12-10 — Harden `apps/web/src/{building,digging,gear}/**` (PR #133)

## Summary
Hardened the cohesive 3-module M5 player-tool & world-modification bridges (`apps/web/src/building/`, `apps/web/src/digging/`, and `apps/web/src/gear/`) against prototype pollution, null-pass / non-array runtime crashes, `ts0 = 1e305` wrapping overflow, unbounded storage payloads, NaN enclosure bypasses, and uncaught worker-hook / telemetry throws.

## Root Causes Fixed
1. **`apps/web/src/gear/{biome-tuning,storage,render-bridge,bridge}.ts`:**
   - Fixed prototype-pollution function leak in `resolveGearBiomeTuning` (`GEAR_BIOME_TUNINGS['toString']` returned `Object.prototype.toString`!) via `Object.hasOwn`, case-insensitive trimmed lookup, C0/DEL/C1 control-char stripping, `128`-char slug cap, array `spec` guard, and new `hasCuratedGearBiomeTuning` helper.
   - Hardened `gear/storage.ts`: exported `MAX_GEAR_STORAGE_BYTES = 262_144`, `MAX_GEAR_RING_KEY_LEN = 256`, and `MAX_REPAIRED_TRANSIT_SEGMENTS = 256`; enforced UTF-8 byte budget BEFORE `JSON.parse` in both `read()` and `readOpfs()`; enforced `Object.hasOwn` and `!Array.isArray` across `normalizeGearSnapshot`; sanitized control chars and guarded non-string `gearStorageKey`, array `gearRingKey`, and nullish `write()`.
   - Hardened `gear/render-bridge.ts`: fixed `takesSurveyLens(null)` `TypeError` crash, guarded non-array `passes`, enforced `!Array.isArray` + `Object.hasOwn` + `MAX_GEAR_RING_KEY_CHARS = 256` across `sanitizeRingPos`/`sanitizeMarkers`/`sanitizeSurveyLensRenderState`/`isGearPortMessage`/`onPortMessage`, added `safeRingKey` + nullish `port` + `try/catch` isolation on `bindPort`/`baseHooks`/`obs.error`.
   - Hardened `gear/bridge.ts`: added overflow-safe `wrapGearAbsS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`), capped `resolveGearOptionBStripCount` at `24` strips with case-insensitive `'oneill-banded-v1'` matching and array `spec` guard.
2. **`apps/web/src/building/{render-bridge,store,enclosure,biome-hints,audio}.ts`:**
   - Fixed `takesBuildingBatch(null)` `TypeError` crash in `building/render-bridge.ts`; guarded nullish `port`, malformed `snapshot.parts` typed-array views, `MAX_RENDER_BATCH_PARTS` & `ringKey` length cap, and isolated `bindPort`/`scope`/`baseHooks`/`obs.error` throws.
   - Hardened `building/store.ts`: rejected array `record` in `save()`, used `Object.hasOwn` for `record.ringKey`, stripped control chars in `normalizeRingKey`, and enforced `MAX_BUILDING_SAVE_BYTES` before `localStorage.setItem`.
   - Fixed NaN bypass in `building/enclosure.ts`: parts with `NaN` coordinates previously satisfied `!(NaN > 14)` and counted toward shelter enclosure; now validates `Array.isArray(parts)`, finite `RingPos` on `refPos` and every part, `!Number.isFinite(d)`, `validateBuildingPlacement` finite `currentCount`/`maxParts`, and nullish `wrapBuildingAbsS`.
   - Hardened `building/biome-hints.ts` (control-char stripping, `128`-char cap, array `spec` guard) and `building/audio.ts` (nullish/non-array/NaN guards in `computeBuildingPartPan`, `computeBuildingAcoustics`, and `createBuildingAudioBridge`).
3. **`apps/web/src/digging/{render-bridge,store,excavation-bridge}.ts`:**
   - Fixed `takesDiggingPass(null)` and non-array `passes` `TypeError` crashes in `digging/render-bridge.ts`; enforced `!Array.isArray` + `Object.hasOwn` + `256`-char ringKey/chunkKey caps in `isDiggingRenderPortMessage`/`onPortMessage`/`sanitizeChunkPayload`; replaced raw `ringKey(spec)` with `safeRingKey`; hardened `createDiggingRenderSender` (`port`, `upserts`, `removals`) and isolated `bindPort`/`scope`/`baseHooks`/`obs.error`.
   - Hardened `digging/store.ts`: guarded non-string `diggingFileNameForRingKey`, enforced `!Array.isArray` + `Object.hasOwn` across `sanitizeBrushOp`/`sanitizeToolPatch`/`sanitizeDiggingSave`, added UTF-8 byte-length cap in `load()`, rejected array `save()` with finite `updatedAtMs` clamping, and isolated `eventTarget` & `reportRejected`.
   - Hardened `digging/excavation-bridge.ts`: guarded non-string `hasCuratedWebDigStrataProfile`, control chars / `128`-char slug cap / array `spec` in `resolveWebDigStrataProfile`, nullish `pos` & `NaN` `margin` in `isWebDigPosOnOptionBWindow`, and nullish `spec`/`pos` + `-0 -> 0` in `evaluateWebDigSalvageYield`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/building/ apps/web/src/digging/ apps/web/src/gear/`: 28 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/building/ src/digging/ src/gear/ src/skeleton/bundle-diet.test.ts`): 9/9 files, 55/55 PASS
- `./node_modules/.bin/vite build apps/web`: PASS
