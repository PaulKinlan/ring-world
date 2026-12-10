# Session Log: Fix Non-PoT Cylinder Coarse-LOD `wrappedTs` Across All 7 Remaining World Generators (`#2840`, `#2967`, `#2928`, `#3000`)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-2840-2967-worldgen-nonpot-wrapped-ts`
- **Issues:** `Closes #2840`, `Closes #2967`, `Refs #2928`, `Refs #3000`
- **Scope:** Strictly inside `packages/worldgen/src/generators/**` + this log (zero edits to `registry.ts`, `public.ts`, `packages/core`, `packages/render/`, `apps/`, or `pnpm-lock.yaml`).

## Problem

Seven built-in world generators still wrapped coarse-LOD tile indices via `Math.floor(ctx.tilesAround0 / step)`:
1. `packages/worldgen/src/generators/desert-dunes-v1.ts` (`#2840`)
2. `packages/worldgen/src/generators/glacial-icecap-v1.ts` (`#2840`)
3. `packages/worldgen/src/generators/oneill-habitat-v1.ts` (`#2967`)
4. `packages/worldgen/src/generators/braided-delta-v1.ts` (`#2928`)
5. `packages/worldgen/src/generators/karst-towers-v1.ts` (`#2928`)
6. `packages/worldgen/src/generators/basalt-columns-v1.ts` (`#3000`)
7. `packages/worldgen/src/generators/mesa-buttes-v1.ts` (`#3000`)

On non-power-of-two closed O'Neill cylinders such as `cylinderPresets.islandThree` (`tilesAround0 = 320`) at `level = 7` (`step = 128`), `Math.floor(320 / 128) = 2` falsely aliased tile `ts = 2` (`baseSM = 16,384 m`) back onto `ts = 0` (`baseSM = 0 m`).

## Fix

Switched all 7 generators to the exact divisibility-guarded wrap formula:

```ts
const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;
```

(Both `braided-delta-wasm` and `karst-towers-wasm` receive `wrappedTs` directly from their TypeScript entry points, so their WASM fast-paths automatically inherit the fix.)

Added a future-proof regression test file `packages/worldgen/src/generators/nonpot-coarse-lod.test.ts` iterating over all live `listWorldGenerators()` (`>= 20`) to verify on `cylinderPresets.islandThree` (`tilesAround0 = 320`):
- `level = 7`, `ts = 2` (`step = 128`, `320 % 128 !== 0`) matches pointwise height queries at `ts0 = 256..304` (`< 0.05 m`) and is genuinely distinct from `ts = 0`;
- `level = 6`, `ts = 5` (`step = 64`, `320 % 64 === 0`) wraps identically to `ts = 0`.

## Verification

- `./node_modules/.bin/biome check` (`8` touched files): **PASS (0 issues)**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/worldgen src/generators/`: **PASS (17/17 files, 85/85 tests, `3.25 s`, including all 20/20 built-in generators + 4 WASM kernels)**
- `node tools/check/src/cli.ts`: **0 errors across all touched files**
