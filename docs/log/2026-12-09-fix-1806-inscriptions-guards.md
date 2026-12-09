# 2026-12-09 — Fix #1806: `render/inscriptions` WGSL shift/smoothstep guards, zero-alloc finite basis packing, prototype-key safety, and isolated cleanup

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1806-inscriptions-guards`
**Issue:** `#1806`

## What changed
- **`packages/render/src/inscriptions/inscriptions.wgsl`**:
  - Clamped `glyphCount = clamp(floor(d.glyphMeta.x + 0.5), 1.0, 4.0)` so `cellIdx <= 3u` and both `(packed >> (cellIdx * 5u))` and `(maskInt >> cellIdx)` stay strictly `< 32u` (eliminating WGSL shift UB).
  - Guarded `smoothstep(fadeStart, drawDist, camDist)` with `fadeStart = max(passParams.info.z, 0.0); drawDist = max(passParams.info.w, fadeStart + 1.0);` against `low >= high` WGSL UB on zeroed/degenerate `passParams`.
- **`packages/render/src/inscriptions/batch.ts`**:
  - Replaced allocating `normalize3()`/`buildBasis()` and inline `[0.88, 0.64, 0.24]` fallback with zero-allocation `buildBasisInto()` and `DEFAULT_INLAY`, while adding `Number.isFinite(...)` checks on normal, tangent, fallback, and bitangent norms so `NaN`/`Infinity` inputs produce valid orthonormal axes.
  - Guarded `!Number.isFinite(circumferenceM)` / `!Number.isFinite(maxDistM)`, `!item || !item.pos || !Array.isArray(item.concepts)`, `!(dSq <= maxDistSq)`, `clamp(motionScale, 0, 1)`, and `Object.hasOwn(LORE_CONCEPT_INDEX, concept)` so prototype keys (`'toString'`) never emit `NaN` `packedSlots`.
- **`packages/render/src/inscriptions/pass.ts`**:
  - Isolated all 4 `.destroy()` calls in independent `try/catch` blocks inside `init()`'s cancellation branch.
  - Nested `try { pass?.end(); } finally { this.#colorAttachment.view = ... }` in `encode()` so a throwing `end()` still clears the cached attachment view.
- **`packages/render/src/inscriptions/inscriptions.test.ts`**:
  - Added regression test covering WGSL shift/smoothstep guards, `NaN`/`Infinity` normal/tangent/motionScale/maxDistM/prototype-key packing, and throwing `pass.end()` view cleanup.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec biome check .`: PASS (`458` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/inscriptions/inscriptions.test.ts`: PASS (`1/1` file, `8/8` tests, `pack 256->64 OBBs = 0.0998 ms` vs `0.250 ms` budget)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/inscriptions/pass.browser.test.ts`: PASS (`1/1` file, `2/2` tests, `970 ms`, `laptop p50=0.0453 ms`, `hero p50=0.0639 ms`, `0` WebGPU validation errors)
