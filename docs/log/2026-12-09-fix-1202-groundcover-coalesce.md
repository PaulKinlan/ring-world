# 2026-12-09 — `groundcover`: coalesce `GroundCoverPass` into M1.5 `sharedColorPass` (`#1202`)

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1202-groundcover-coalesce`
**Issue:** `#1202` (`Refs #736`)

## What was done

1. **M1.5 `sharedColorPass` TBDR coalescing (`packages/render/src/groundcover/pass.ts`):**
   - Extracted `#recordDraws(...)` helper shared by both coalesced and standalone draw paths.
   - In `GroundCoverPass.encode()`, when `reused && useEqual && shared?.hasDepth` (`preparePrepass` already ran `#dispatchScatter` compute before `PrepassPass`, so `encode()` issues zero compute passes on `ctx.encoder`, and both `#renderPipelineEqual` and `#rockRenderPipelineEqual` use `depthWriteEnabled: false, depthCompare: 'equal'`), reset viewport & scissor to `(fbW, fbH)` and record grass + rock indirect draws directly into `shared.encoder` with `0` extra `beginRenderPass` calls.
   - Cleared `#color.view`, `#depth.view`, and `#depthReadOnly.view` in `finally` on the standalone fallback path.

2. **Tests (`packages/render/src/groundcover/pass.test.ts`):**
   - Added unit test verifying coalescing (`0` `beginRenderPass` calls, viewport/scissor reset, grass + rock indirect draws, no `.end()`), `!reused` standalone fallback (when compute scatter ran on `ctx.encoder`), `!shared.hasDepth` fallback, and `try/finally` pass cleanup on draw throw.

## Verification & Real Apple Metal 3 Measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `typecheck` & `lint` (`353` files, `0` issues): **PASS**
- `@arcward/render` Node Vitest (`src/groundcover/`): **4/4 files, 20/20 tests PASS**
- `@arcward/render` Chromium WebGPU (`src/groundcover/pass.browser.test.ts`, `src/frame/hifi.browser.test.ts`): **2/2 files, 12/12 tests PASS** (`rockCount=751`, golden PASS)
- Real Chrome Apple Metal 3 live capture (`/r/kulnon-berosrus/ba-bil?t=0.435`, `1440×900 high`, all 16 M1.5 passes, `0` console/page errors):
  - **`gpu.groundcover`: `0.73 ms` -> `0.00 ms` ✓ OK** (coalesced directly into the shared opaque+sky TBDR render pass)
  - `Main thread 16.7 ms avg, 60 fps, worst 16.7 ms`
