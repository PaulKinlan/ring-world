# 2026-12-09 — `fix-1425-craft-dynres-cleanup` (`CraftPass` TAA dynres WGSL AA & partial-targets fallback)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1425  
**Branch:** `antigravity/fix-1425-craft-dynres-cleanup`

## What changed

Note: `#1307` (`9f1be24a`) already landed internal-target viewport sizing and `#colorAttachment.view` release on `CraftPass.encode()`; this follow-up closes the remaining TAA dynamic-resolution shader and fallback gaps in `packages/render/src/craft/`:

1. **Internal-resolution WGSL anti-aliasing step (`packages/render/src/craft/craft.wgsl`):** Replaced `frame.viewport.w` with `let invH = select(frame.viewport.w, frame.internalSize.w, frame.internalSize.y > 0.5);` in `fsFrame` so cockpit cowl/strut AA edges stay 1.45 internal pixels wide under TAA dynamic resolution (matching `water.wgsl` and `weather-terminator`).
2. **Nullish fallback for partial `targets` (`packages/render/src/craft/pass.ts`):** Changed `targets ? targets.internalWidth : ctx.width` to `targets?.internalWidth ?? ctx.width` (and height) so callers passing a partial `targets` object without `internalWidth`/`internalHeight` still fall back to `ctx.width`/`ctx.height`.
3. **Regression tests (`packages/render/src/craft/craft.test.ts`):** Added assertions covering `CRAFT_SHADER_WGSL` `internalSize` AA, `960×540` internal viewport/scissor under `2×` TAA dynres, and `rp.end()` + `#colorAttachment.view === undefined` on draw throw.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render lint`: PASS (`408` files, `0` issues)
- Node `packages/render/src/craft/{craft,lookahead,wiring}.test.ts`: **3/3 files, 17/17 tests PASS** (`1.21 s`)
- Chromium WebGPU `packages/render/src/craft/pass.browser.test.ts`: **1/1 file, 3/3 tests PASS** (`551 ms`, worst-case encode `0.1100 ms` vs `0.250 ms` budget)
