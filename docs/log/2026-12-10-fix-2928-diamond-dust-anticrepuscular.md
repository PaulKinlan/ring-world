# 2026-12-10 — Fix #2928 (Render Half): Evacuate diamond-dust PASS_ORDER 358 collision & eliminate anticrepuscular-rays per-frame allocs / performance.now()

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@bank-lip`)
- **Issue:** Refs #2928 (worldgen karst-delta non-PoT half already addressed by `@m2-world` `#4529`)
- **Branch:** `antigravity/fix-2928-diamond-dust-anticrepuscular`

## Changes
1. **`packages/render/src/diamond-dust/{placement.ts,diamond-dust.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`:**
   - Moved `DIAMOND_DUST_PASS_ORDER` from colliding `PASS_ORDER.clouds + 48` (`358`, collided with `warp-streaks`) to verified-free `PASS_ORDER.clouds + 91` (`401`).
   - Paired standalone `beginRenderPass` with `applySharedColorViewport(rp, w, h)` (`pr-quality-guards` clean).
2. **`packages/render/src/anticrepuscular-rays/{model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`:**
   - Added pre-allocated `scratch.result` + `writeAnticrepuscularResult` so `packAnticrepuscularRaysInto()` performs zero per-frame heap allocations (pinned via exact `toBe(scratch.result)` in `pass.test.ts`).
   - Removed `lastEncodeCpuMs` and all raw `performance.now()` calls inside `encode()`, added `!ctx.frameUniforms` guard, passed 5-arg `applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height)` on BOTH coalesced and standalone `beginRenderPass` paths with nested `try/finally`.
   - Migrated `pass.browser.test.ts` 1080p warm encode budget check to `@arcward/perfkit` `measureBudget`.

## Verification (Real Apple Metal 3 Hardware GPU)
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `pr-quality-guards`)**
- `biome check packages/render/src/diamond-dust/ packages/render/src/anticrepuscular-rays/`: **PASS (9 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `@arcward/render` Node Vitest (`diamond-dust/pass.test.ts`, `anticrepuscular-rays/pass.test.ts`, `frame/passes.test.ts`): **PASS (3/3 files, 11/11 tests; `packAnticrepuscularRaysInto normalised = 0.00089 ms/frame`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`diamond-dust/pass.browser.test.ts`, `anticrepuscular-rays/pass.browser.test.ts`): **PASS (2/2 files, 3/3 tests, `0` GPU validation errors; `diamond-dust` `0.050 ms, f16=true, crystals=109`; `anticrepuscular-rays` `normalised = 0.0187 ms/frame, f16=true`)**
