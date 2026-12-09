# 2026-12-09 — `render-echo-stones` (`#1692`, `Refs #193`)

- **Tool / Model:** Antigravity `gemini-flash-next` (`[antigravity gemini-flash-next]`)
- **Branch / Issue:** `antigravity/feat-render-echo-stones` (`Closes #1692`, `Refs #193`)

## Summary

Implemented the auto-discovered WebGPU **Resonance Echo-Stones** pass (`?flags=echo-stones`, `flag = 'echo-stones'`, `ECHO_STONES_PASS_ORDER = 248`) strictly inside `packages/render/src/echo-stones/**` alongside `docs/tasks/render-echo-stones.md`. Each visible stone renders as an outward CW-wound faceted hexagonal plinth + etched brass collar + glowing crystalline crown paired with an additive HDR harmonic pulse ring colored per resonator timbre (`crystal`, `brass`, `basalt`, `reed`) and modulated by weathering `patina`, cadence pulse rate (`0.32–0.85 Hz`, `< 1 Hz` WCAG-safe, frozen when `reducedMotion` is enabled), and active playback `activation`.

## Architecture & Guardrails

- **Discovery & frame order:** Auto-discovered by `discoverPasses()` (`packages/render/src/frame/passes.ts`) behind `flag = 'echo-stones'` with zero edits to `packages/render/src/index.ts`, `packages/render/src/frame/**`, `packages/core`, or `pnpm-lock.yaml`. Runs at `PASS_ORDER.groundcover + 8 = 248` (strictly before `sceneCopy = 270`, `reflections = 275`, `water = 280`, `atmosphere = 300`, `resolve = 800`).
- **Dormant fast-skip & zero-alloc `encode()`:** Empty stone sets or out-of-range lists (`> 160 m`) exit immediately with `0` `queue.writeBuffer` calls and `0` `beginRenderPass` calls; nearby stones are packed via `Float64` `deltaPosS` great-ring wrapping into pre-allocated typed arrays (`MAX_VISIBLE_ECHO_STONES = 48`).
- **Render pass coalescing & cleanup:** Coalesces directly into `ctx.sharedColorPass` when writable depth is active (`!hifi.prepassRan && hifi.sharedColorPass?.hasDepth`), sizing viewport/scissor to internal TAA resolution, and falls back to one standalone depth+color `load/store` render pass inside `try/finally` clearing `#colorAttachment.view` and `#depthAttachment.view` on return or throw.
- **Lifecycle & WGSL UB guards:** Concurrently creates `#monolithPipeline` and `#ringPipeline` via `Promise.all` (with sync fallback), gates async completion behind `#initToken`, destroys partial buffers and releases `ShadowResources`/`AmbientResources` on OOM, and replaces unguarded `normalize()`/`pow(0, y)` with `inverseSqrt(max(len2, 1e-8))` and `pow(max(dot(N, H), 1e-4), specPow)`.

## Files Added

- `docs/tasks/render-echo-stones.md`
- `packages/render/src/echo-stones/types.ts`
- `packages/render/src/echo-stones/echo-stones.wgsl`
- `packages/render/src/echo-stones/pass.ts`
- `packages/render/src/echo-stones/pass.test.ts`
- `packages/render/src/echo-stones/pass.browser.test.ts`
- `docs/log/2026-12-09-render-echo-stones.md`

## Verification & Measurements

Run atop `origin/main@9856fa4f`:

- `pnpm -s biome check packages/render/src/echo-stones/` -> `Checked 4 files` (`0` issues)
- `node tools/check/src/cli.ts` -> `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
- `pnpm --filter @arcward/render typecheck` -> PASS
- `pnpm --filter @arcward/render lint` -> `Checked 450 files` (`0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node --reporter=dot` -> **`121 passed (121), 780 passed (780)` in `5.87s`**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/echo-stones/pass.browser.test.ts --reporter=dot` -> **`1 passed (1), 3 passed (3)` in `2.38s`**, measuring `48-instance frame best = 0.170 ms` (`0.170 ms` norm, `1.00x`, real budget `<= 0.30 ms`) with `0` WebGPU errors, reversed-Z rock occlusion verified, and `reducedMotion` frame parity (`maxDiff <= 1`)
- `pnpm --filter @arcward/web build` -> `✓ built in 1.49s`
