# 2026-12-09 — Guard DebugGridPass and AtmospherePass render-pass cleanup and attachment view release (#1333)

Tool/model: `antigravity gemini-4-neon` (`terrain-fix`)
Branch: `antigravity/fix-1333-depthprobe-debug-atmo`
Issue: `#1333`

## What changed

*(Scoped to `debug/` and `atmosphere/`; `terrain/depth-probe` yielded to earlier `#1331` / PR `#1344`.)*

1. **`packages/render/src/debug/pass.ts` (`DebugGridPass`):**
   - Wrapped `ctx.encoder.beginRenderPass(this.#desc)` in `try/finally` calling `pass.end()` and clearing `#color.view` and `#depth.view`.
2. **`packages/render/src/atmosphere/pass.ts` (`AtmospherePass`):**
   - Cleared `#color.view` and `#depth.view` in the existing `finally` block after `pass.end()`.
3. **Tests (`packages/render/src/debug/pass.test.ts`, `packages/render/src/atmosphere/pass.test.ts`):**
   - Added Node unit tests verifying `DebugGridPass` `try/finally` pass closure and attachment view clearing on draw throw, and `AtmospherePass` attachment view clearing on draw throw.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint` (`biome check .`, 385 files): PASS (`0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/debug/pass.test.ts src/atmosphere/pass.test.ts`: **2/2 files, 4/4 tests PASS**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/debug/pass.browser.test.ts src/atmosphere/pass.browser.test.ts`: **2/2 files, 8/8 tests PASS** (`atmos-seam-128x72.json: 0.00%` diff)
