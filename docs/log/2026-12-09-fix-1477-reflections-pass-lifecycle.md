# 2026-12-09 — `fix(render/reflections)` pass `try/finally` closure, handle cleanup, copy bounds & wetComposite pipeline (`#1477`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@water-border`)
- **Issue:** `#1477` (`found,bug,size-S`)
- **Branch:** `antigravity/fix-1477-reflections-pass-lifecycle`

## What changed

Strictly inside `packages/render/src/reflections/`:

1. **`packages/render/src/reflections/pass.ts`**:
   - Wraps all 3 `beginComputePass(...)` calls in `encodeReflections()` (early probe-only return, `classifyPass`, and SSR compute `pass`) in `try/finally { pass.end(); }` so an exception never leaves `GPUCommandEncoder` locked in an unclosed compute pass.
   - Guards `copyTextureToTexture` with finite `>= 1` `Math.floor` bounds checks on `Math.min(srcTex.width, dstTex.width)` / `Math.min(srcTex.height, dstTex.height)`, and clears `this.#copySrc.texture` / `this.#copyDst.texture` unconditionally in `finally` and `destroy()`.
   - Clears transient GPU handles in `#standaloneOpts` and `#ssrOpts` in `finally` and `destroy()` so destroyed textures/views/buffers/encoders are never retained across TAA dynamic-resolution resizes or pass teardown.
2. **`packages/render/src/reflections/ssr.ts`**:
   - Extracts `#wetCompositePipeline(format, indirect)` and resolves the expected wet-composite render pipeline **before** `encoder.beginRenderPass(this.#compPassDesc)` so pipeline creation errors never leave an active `GPURenderPassEncoder` open or `#compAttachment.view` pinned.
   - Wraps `encodeWetComposite()`'s render pass in `try/finally` calling `pass?.end()` and unconditionally clearing `this.#compAttachment.view` on exit, throw, and `destroy()`.
3. **`packages/render/src/reflections/pass.test.ts`**:
   - Adds regression unit test covering `finally` compute-pass closure on all 3 dispatch sites, `copyTextureToTexture` zero-extent skip and `#copySrc`/`#copyDst` cleanup on throw, and `SsrEngine.encodeWetComposite()` pre-pass pipeline creation failure (`0` render passes opened), draw throw, and normal exit `#compAttachment.view` cleanup.

## Checks (`apple · metal-3`)

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`)
- `pnpm --filter @arcward/render typecheck` & `lint`: **PASS** (`426` files, `0` issues)
- Node `src/reflections/`: **3/3 files, 19/19 tests PASS** (`probe.test.ts` 4/4, `ssr.test.ts` 6/6, `pass.test.ts` 9/9)
- Chromium WebGPU `src/reflections/pass.browser.test.ts`: **1/1 file, 4/4 tests PASS** (`332 ms`, `0` WebGPU validation errors)
