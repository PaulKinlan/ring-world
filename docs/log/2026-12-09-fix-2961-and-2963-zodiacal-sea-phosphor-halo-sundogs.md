# Session log — 2026-12-09 `fix-2961-and-2963-zodiacal-sea-phosphor-halo-sundogs`

- **Agent:** `[antigravity gemini-flash-next]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/fix-2961-and-2963-zodiacal-sea-phosphor-halo-sundogs`
- **Issues:** `Closes #2961, Closes #2963` (Refs `#2897, #2903, #2907`)

## What was fixed

1. **`packages/render/src/zodiacal-band/{model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` (`#2897` / `#2961`)**
   - Added a pre-allocated mutable `result: ZodiacalBandPackResult` slot on `ZodiacalBandScratch` and mutated it in place across all 8 return paths of `packZodiacalBandInto()` (`0` per-frame object allocations).
   - Removed raw `performance.now()` timing and `lastEncodeCpuMs` from `ZodiacalBandPass.encode()`.
   - Added `!ctx.frameUniforms` fast-skip guard before bind group creation, 5-arg `applySharedColorViewport(...)`, and nested `try { rp?.end(); } finally { this.#colorAttachment.view = ...; }` on the standalone fallback render pass.
   - Replaced raw `lastEncodeCpuMs` sampling in `pass.browser.test.ts` with `@arcward/perfkit` `measureBudget` (`0` software-WebGPU skips) + GPU validation error-scope assertion.

2. **`packages/render/src/sea-phosphor/{placement.ts,pass.ts,pass.test.ts}` (`#2903` / `#2961`)**
   - Added a pre-allocated mutable `result: PackSeaPhosphorResult` slot on `SeaPhosphorScratch` and mutated it in place inside `packSeaPhosphorInto()`.
   - Pre-allocated `#colorAttachment`, `#depthAttachment`, and `#passDesc` on `SeaPhosphorPass`, added `!ctx?.view || !ctx.colorView || !ctx.depthView || !ctx.encoder || !ctx.frameUniforms` guard, switched `simT` to `safeTimeS`, and added `applySharedColorViewport` + nested `try/finally` on the standalone fallback pass.

3. **`packages/render/src/halo-sundogs/{model.ts,pass.ts,pass.test.ts}` (`#2907` / `#2963`)**
   - Added `createHaloSundogsPackResult()` and optional `resultOut` parameter mutated in place across all return paths of `packHaloSundogsInto()`.
   - Pre-allocated `#packInput` and `#packResult` on `HaloSundogsPass` (`destroy()` clears cached references) and added 5-arg `applySharedColorViewport` on the standalone fallback render pass.

## Verification

- `pnpm exec biome check --write packages/render/src/zodiacal-band packages/render/src/sea-phosphor packages/render/src/halo-sundogs`: PASS (`13` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/zodiacal-band/pass.test.ts src/sea-phosphor/pass.test.ts src/halo-sundogs/pass.test.ts`: PASS (`3` files, `15` tests; `zodiacal-band` `1248.1 ns/frame`, `sea-phosphor` `0.0153 ms` warm pack)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/zodiacal-band/pass.browser.test.ts src/sea-phosphor/pass.browser.test.ts src/halo-sundogs/pass.browser.test.ts`: PASS (`3` files, `7` tests, Metal 3: `zodiacal-band` `measureBudget` `normalised=0.1100 ms`, `sea-phosphor` `p50=0.0580 ms p95=0.0607 ms`, `halo-sundogs` `p50=0.0324 ms p95=0.1443 ms`)
- `node tools/check/src/cli.ts`: PASS (`16/16` checks)
- `pnpm --filter @arcward/web run build`: PASS (`1,718` modules transformed, `1.27s`)
