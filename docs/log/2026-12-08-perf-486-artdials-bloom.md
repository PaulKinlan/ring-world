# 2026-12-08 — perf(render/frame): forward CPU artDials onto HifiFrameContext (#486)

- **Tool / model:** `[antigravity gemini-4-neon]`
- **Issue:** #486 (`found`, `size-S`)
- **Branch:** `antigravity/perf-486-artdials-bloom`

## What changed

1. **`packages/render/src/frame/hifi-hooks.ts`**
   - Added optional `artDials?: readonly [number, number, number, number]` to `HifiFrameContext` so passes such as `PostPass` (order 850) and `AtmosphereHifiPass` can inspect the current frame's `[hazeScale, archBrightness, bloom, grain]` multipliers on the CPU without reading back the GPU uniform buffer.
2. **`packages/render/src/frame/uniforms.ts`**
   - Exposed `get artDials(): readonly [number, number, number, number]` on `FrameUniformWriter`, returning its preallocated, in-place-updated `#values.artDials` 4-tuple (zero per-frame allocation) matching the exact floats written to `FrameUniforms.artDials`.
3. **`packages/render/src/frame/renderer.ts`**
   - Added optional `artDials?: readonly [number, number, number, number]` to `RendererOptions` (defaults to `ART_DIAL_DEFAULTS`).
   - Added preallocated `#artDials: [number, number, number, number]` state, read-only `get artDials()`, and zero-allocation `setArtDials(dials | null)` (sanitizing non-finite lanes back to `ART_DIAL_DEFAULTS`).
   - Forwarded `this.#artDials` into `this.#uniformInputs.artDials` before `this.uniforms.write(...)` and assigned `ctx.artDials = this.uniforms.artDials` on `HifiFrameContext` each frame (reused reference, zero per-frame allocation).
   - When bloom starts disabled (`artDials[ART_DIAL.bloom] <= 0`), `PostPass.encode(ctx)` sees `ctx.artDials` on frame 0 and skips lazily allocating the 6-level `rgba16float` bloom pyramid as well as its compute dispatches.
4. **Tests**
   - `packages/render/src/frame/uniforms.test.ts`: verified `FrameUniformWriter.artDials` defaults, updates, reset on omission, GPU uniform buffer parity, and reference stability (`===`).
   - `packages/render/src/frame/hifi.browser.test.ts`: verified `Renderer` forwards `ctx.artDials` on frame 0 (allowing bloom-off startup to skip frame-0 allocation), updates in place via `setArtDials` with the same array reference, isolates caller tuple mutation, sanitizes non-finite lanes, and resets to `ART_DIAL_DEFAULTS` on `null`.

## Checks run

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render typecheck`: passed.
- `pnpm --filter @arcward/render lint`: passed (148 files, 0 issues).
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/uniforms.test.ts`: 3/3 passed.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/hifi.browser.test.ts`: 4/4 passed.
- `TURBO_SCM_BASE=origin/main pnpm check`: 6/6 Turbo tasks succeeded in 39.2 s (`@arcward/render` 45/45 files, 210/210 tests; `@arcward/web` isolated + copy-fallback passed).
