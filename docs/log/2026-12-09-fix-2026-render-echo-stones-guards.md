# 2026-12-09 — Fix `#2026`: `render/echo-stones` WGSL `smoothstep`/specular guards, non-finite packer/scratch hardening, and isolated GPU teardown

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** `#2026`
- **Branch:** `antigravity/fix-2026-render-echo-stones-guards`

## Summary of Changes

1. **`packages/render/src/echo-stones/echo-stones.wgsl`**
   - Bounded `fadeStart = min(max(20.0, echoParams.config.y), drawDist - 1.0)` in both `vsMonolith` and `vsPulseRing` so `smoothstep(drawDist, fadeStart, camDist)` never receives `low == high` or inverted edges when `drawDist` is small or `fadeStart >= drawDist`.
   - Gated `shadowAt(...)` and Blinn-Phong `specAmt` behind `if (ndotl > 0.0 && sunVis > 1e-5)` in `fsMonolith`, eliminating back-facing specular bleed and skipping shadow taps on shadow-side faces.

2. **`packages/render/src/echo-stones/types.ts`**
   - Guarded non-finite / negative `maxVisible` in `createEchoStonePackScratch()` (falling back to `DEFAULT_MAX_VISIBLE_ECHO_STONES` and clamping to `>= 1`).
   - Guarded non-finite `maxVisible`, `maxDistM`, nullish/malformed `item.pos`, and non-finite `rawPhase` (`seedPhase`) in `packVisibleEchoStonesInto()`, ensuring zero `NaN` instance payloads or `RangeError` allocations.

3. **`packages/render/src/echo-stones/pass.ts`**
   - Added `safeDestroy()` and `safeRelease()` helpers so `init()` cancellation/error cleanup and `destroy()` isolate individual GPU resource teardown failures without leaking subsequent resources.
   - Guarded `setEchoStones()` against non-array inputs (`Array.isArray(items)`) and normalized `setReducedMotion()` via `Boolean(reduced)`.
   - Nested `try { pass?.end(); } finally { clear #colorAttachment.view & #depthAttachment.view }` in `encode()` so throwing `pass.end()` never retains stale `GPUTextureView` references.

4. **`packages/render/src/echo-stones/pass.test.ts`**
   - Added regression tests (`#2026`) covering non-finite scratch/packer inputs, malformed items, non-array `setEchoStones()`, isolated teardown across throwing `.destroy()`/`release()`, and throwing `pass.end()` view cleanup.

## Verification

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS**
- `pnpm --filter @arcward/render exec biome check .`: **PASS** (`467` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/echo-stones/`: **PASS** (`1/1` file, `9/9` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/echo-stones/pass.browser.test.ts`: **PASS** (`1/1` file, `3/3` tests, `1.81 s`, `48-instance frame best=0.135 ms`, real budget `0.30 ms`)
