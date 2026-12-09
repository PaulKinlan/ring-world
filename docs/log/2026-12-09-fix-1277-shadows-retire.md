# 2026-12-09 — Defer CascadeShadowPart map retirement, guard shadow passes in try/finally, and clear heightfield copy refs (#1277)

Tool/model: `antigravity gemini-4-neon` (`terrain-fix`)
Branch: `antigravity/fix-1277-shadows-retire`
Issue: `#1277`

## What changed

1. **`packages/render/src/shadows/cascade-part.ts`:**
   - Replaced synchronous `prevTexture?.destroy()` in `#makeMaps()` on live quality toggle (`high <-> low`) with a zero-allocation 2-slot deferred retirement queue (`#retirePrev` / `#retireNow`, matching `ContactShadowPass`), flushed once per frame at the top of `encode()` and drained immediately in `destroy()`.
   - Wrapped `ctx.encoder.beginRenderPass(this.#passes[i])` in `try/finally` so `pass.end()` always runs even if `setBindGroup` or a caster throws.
2. **`packages/render/src/shadows/heightfield.ts`:**
   - Wrapped `blitEncoder.beginRenderPass(this.#blitPass)` and `ctx.encoder.beginComputePass(this.#marchPassDesc)` (`{ label: 'hf march' }`) in `try/finally` so passes always close on throw.
   - Cleared `#copySrc.texture` and `#copyDst.texture` in a `finally` block after `copyTextureToTexture` and in `destroy()` so destroyed `GPUTexture` handles are never retained on reusable descriptor objects.
3. **`packages/render/src/shadows/contact.ts`:**
   - Wrapped `encoder.beginComputePass(this.#passDesc)` in `try/finally` so `pass.end()` always runs on throw.
4. **Tests (`packages/render/src/shadows/lifecycle.test.ts`, `packages/render/src/shadows/pass.browser.test.ts`):**
   - Added Node unit tests for 2-frame deferred `CascadeShadowPart` map reclamation across `high -> low -> high` toggles, immediate reclamation on `destroy()`, and `try/finally` pass cleanup on throw in `CascadeShadowPart` and `ContactShadowPass`.
   - Added live Chromium WebGPU same-encoder regression coverage in `pass.browser.test.ts` binding `ShadowResources.bindGroup` before `ShadowsPass.encode(...)` switches quality across `high -> low -> high -> low` with `0` WebGPU validation errors.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint` (`biome check .`, 383 files): PASS (`0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/shadows/`: 6/6 files, 62/62 tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadows/{pass,cascade-part,heightfield,contact}.browser.test.ts`: 4/4 files, 18/18 tests PASS (`6.01 s`, `0` WebGPU validation errors across 4 consecutive same-encoder `ShadowsPass` `high -> low -> high -> low` live quality toggles)
