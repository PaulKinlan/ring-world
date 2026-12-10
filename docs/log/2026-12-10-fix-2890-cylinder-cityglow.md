# 2026-12-10 — Fix #2890 (Render Half): Eliminate per-frame heap allocations in cylinder-cityglow/model.ts

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@bank-lip`)
- **Issue:** Refs #2890 (Note: `#3216` already removed `performance.now()` and hardened `pass.ts`/`pass.browser.test.ts`; this completes the zero-allocation `model.ts` half of `#2890`.)
- **Branch:** `antigravity/fix-2890-cylinder-cityglow`

## Changes
- `packages/render/src/cylinder-cityglow/model.ts`:
  - Added pre-allocated `scratch.result` and `scratch.skyUniforms` (`Float32Array(16)`) to `CylinderCityglowScratch`.
  - Replaced per-frame `makeSkyCameraSetup(...)` object allocation with zero-allocation `writeSkyCameraUniforms(...)` and replaced all 9 `return { ... }` object literals with `writeCylinderCityglowResult(scratch.result, ...)`.
- `packages/render/src/cylinder-cityglow/pass.test.ts`:
  - Pinned exact `scratch.result` object reference reuse across repeated `packCylinderCityglowInto()` calls.

## Verification (Real Apple Metal 3 Hardware GPU)
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `pr-quality-guards`)**
- `biome check packages/render/src/cylinder-cityglow/`: **PASS (5 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `@arcward/render` Node Vitest (`src/cylinder-cityglow/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (2/2 files, 8/8 tests)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/cylinder-cityglow/pass.browser.test.ts`): **PASS (1/1 file, 2/2 tests, `242 ms`, `0` GPU validation errors; `1080p high normalised = 0.0550 ms, f16=true`)**
