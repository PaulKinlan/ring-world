# 2026-12-14 — Cut `csResolveQuarter` checker bandwidth & collapse `traceSsr` `refineSsrHit` sites (#6237)

- **Issue:** `#6237` (`Closes #6237`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/perf-6237-reflections-gpu`

## Root Cause

1. **`csResolveQuarter` (`packages/render/src/reflections/ssr-resolve-wgsl.ts`, `ssr.ts`):** At hero resolutions (`reflW >= 1920`, e.g., `2429x1518` and `2880x1800`), `csWaterSsrChecker` traces 50% of `rawTex` in a checkerboard and explicitly zeroes the skipped texels. Yet `csResolveQuarter` still loaded all 4 axial `curTex` neighbors (all zero) on interior traced texels (`50%` of threads), and for every `!anyNeighbor` quad still executed 4 bilinear `prevTex` fetches only to blend scalar confidence while writing identical `cur.rgb` to all 4 texels.
2. **`traceSsr` (`packages/render/src/reflections/ssr.wgsl`):** Both the 4-wide `hizMip1` loop and 4-wide `!useHiZ` loop inlined `refineSsrHit(...)` 4 separate times inside the loop body (5 total with the scalar tail) and kept edge-fade, distance-fade, and perspective `uHit`/`hitT` variables live across the raymarch and binary-search loops.

## Fix

- **`packages/render/src/reflections/ssr.ts` & `ssr-resolve-wgsl.ts`:**
  - Encoded `ResolveParams.quarterTrace` as `2` when `checkerTrace` is active (`1` for quarter-only, `0` otherwise) with zero uniform buffer layout change.
  - Added `checkerInterior` fast-path in `csResolveQuarter` (`curHas && rp.quarterTrace > 1.5 && cq.x > 0 && cq.y > 0 && cq.x < curMax.x && cq.y < curMax.y`) to skip all 4 guaranteed-zero axial `curTex` neighbor loads.
  - Extracted `resolveQuarterCenter` so `!anyNeighbor` interior quads sample `prevTex` once at `qUv - motion` instead of 4 times in both `allWater` and `!allWater` branches.
- **`packages/render/src/reflections/ssr.wgsl`:**
  - Narrowed `refineSsrHit` to return `vec3<f32>(hitS.xy, 1.0)` (depth + thickness refinement only).
  - Collapsed the 4-site `refineSsrHit` cascade inside `useHiZ` and `!useHiZ` 4-wide loops into one masked `for (var k = 0; k < 4; k++)` block (`4 -> 1` inlined sites inside the loop), preserving exact 4-wide parallel `hizMip1` prefetch and `A -> B -> C -> D` hit order.
  - Hoisted `calcEdgeFade`, perspective `hitT`, and `distFade` into a single post-loop epilogue in `traceSsr`.
- **`packages/render/src/reflections/ssr.test.ts` & `pass.test.ts`:** Added WGSL structure and `ResolveParams.quarterTrace` mode encoding assertions (`0` / `1` / `2`).

## Verification

- Pending Stage 1 off-GPU `pnpm check --strict --browser=none`, Draft PR, Part-1 audit, and `[chromium-slot]` Stage 2 live Metal 3 ABBA + `visual.test.ts` + full `pnpm check --strict`.
