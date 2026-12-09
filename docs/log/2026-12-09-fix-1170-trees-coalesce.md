# 2026-12-09 — `trees`: coalesce `TreePass` into M1.5 `sharedColorPass` (`#1170`)

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1170-trees-coalesce`
**Issue:** `#1170` (`Refs #736`)

## What was done

1. **M1.5 `sharedColorPass` TBDR coalescing (`packages/render/src/trees/pass.ts`):**
   - When `TreePass.encode()` runs with `reused === true` (`preparePrepass` already ran compute culling before `PrepassPass` opened its encoder, so `encode()` touches zero compute passes on `ctx.encoder`), `useEqual === true` (`ctx.prepassRan === true`, using `depthWriteEnabled: false` equal-depth pipelines), and `ctx.sharedColorPass?.hasDepth === true`, reset viewport and scissor to `(fbW, fbH)` and record all mesh/impostor draws directly into `shared.encoder` with `0` extra `beginRenderPass` calls.
   - Wrapped the standalone fallback (`!reused`, `!useEqual`, or `!shared?.hasDepth`) in `try/finally` clearing `#color.view`, `#depth.view`, and `#depthReadOnly.view`.

2. **Tests (`packages/render/src/trees/lifecycle.test.ts`):**
   - Added unit test verifying `TreePass` coalesces with `0` `beginRenderPass` calls when `reused && prepassRan && sharedColorPass.hasDepth`, falls back safely to a standalone `depthReadOnly: true` pass when `!reused` (compute culling ran on `ctx.encoder`) or when `sharedColorPass.hasDepth === false`, and closes the standalone pass via `try/finally` even when drawing throws.

## Verification & Real Apple Metal 3 Measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render` `typecheck` & `lint` (`353` files, `0` issues): **PASS**
- `@arcward/render` Node Vitest (`src/trees/{lifecycle,shadow-caster,residency}.test.ts`): **3/3 files, 17/17 tests PASS**
- `@arcward/render` Chromium WebGPU (`src/trees/pass.browser.test.ts`, `src/frame/hifi.browser.test.ts`): **2/2 files, 12/12 tests PASS** (`warm encode CPU max=0.110 ms`)
- `pnpm --filter @arcward/tool-bench run bench --visual --hardware` (**Apple Metal 3**, `1920×1080`): **4/4 PASS**
- Real Chrome Apple Metal 3 live capture (`/r/kulnon-berosrus/ba-bil?t=0.435`, `1440×900 high`, all 16 M1.5 passes, `138` resident tree tiles, `0` console/page errors):
  - **`gpu.trees`: `0.40–1.68 ms` -> `0.00 ms` ✓ OK** (coalesced directly into the shared opaque+sky TBDR render pass)
  - `Main thread 16.7 ms avg, 60 fps, worst 16.7 ms`
