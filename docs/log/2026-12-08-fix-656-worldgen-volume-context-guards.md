# 2026-12-08 — Fix `aabbTouchesEdits` long-sweep scan & volume/ringContext input guards (#656)

Tool/model: Antigravity (Gemini 4 Neon) (`testkit-fix` swarm worker)
Issue: #656
Branch: `antigravity/fix-656-worldgen-volume-context-guards`

## Summary

Completed the proactive `#291` audit of `packages/worldgen/src/{volume,context,life}/**` (with `life/**` clean and `volume/field.ts` already addressed in PR #654 for #640), fixing five concrete edge-case & algorithmic issues in `volume/{ground,raycast,codec,store}.ts` and `context/ring-context.ts`:

1. **`packages/worldgen/src/volume/ground.ts`**:
   - Short-circuited `aabbTouchesEdits` to iterate `store.listEditedChunks()` with wrapped circumferential interval checks whenever `Math.min(sSpan, totalChunks) * uSpan > store.editedChunkCount`, and capped the grid-scan path to `totalChunks` so long sweeps/teleports on large rings run in `O(min(aabbCells, editedChunks))` instead of hanging.
   - Added finite guards for `from`/`to`/`radiusM`/`heightM` in `sweepCapsule` and `ts0`/`s`/`u`/`padM` in `columnHasEdit`.
2. **`packages/worldgen/src/volume/raycast.ts`**:
   - Guarded non-finite `start.{ts0,s,u,h}` at entry of `raycastVolume` so `NaN` start coordinates return a clean miss immediately instead of spinning `200,000` iterations.
3. **`packages/worldgen/src/volume/codec.ts` & `packages/worldgen/src/volume/store.ts`**:
   - Validated `Number.isSafeInteger(cs)` and signed 32-bit integer bounds on `cu`/`ch` in `encodeVolumeChunk` (throwing `RangeError`).
   - Rejected non-finite `op.material` for `op.kind === 'fill'` in `isBrushValid`.
4. **`packages/worldgen/src/context/ring-context.ts`**:
   - Rejected non-finite `spec.widthM` and `spec.oceanFraction` in `ringContext` (`RangeError`).
5. **Regression tests**:
   - Added `packages/worldgen/src/volume/guards.test.ts` (500,000 km great-ring `sweepCapsule` non-hang, wrapped `ts0 = 0` seam hit on long sweep, non-finite `sweepCapsule`/`raycastVolume`/`fill`, and `encodeVolumeChunk` header bounds).
   - Extended `packages/worldgen/src/context/ring-context.test.ts` for non-finite `widthM` and `oceanFraction`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen run typecheck && lint`: PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/volume/ src/context/`: PASS
