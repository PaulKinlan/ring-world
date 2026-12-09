# 2026-12-09 — Fix #1833: `render/world-markings` WGSL smoothstep & conditional `shadowAt()`, non-finite pack guards, and isolated cancel/end view cleanup

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1833-world-markings-guards`
**Issue:** `#1833`

## What changed
- **`packages/render/src/world-markings/decal.wgsl`**:
  - Guarded `smoothstep(fadeStart, drawDist, camDist)` with `fadeStart = max(passParams.info.z, 0.0); drawDist = max(passParams.info.w, fadeStart + 1.0);` against `low >= high` WGSL UB on zeroed/degenerate `passParams`.
  - Replaced eager `select(1.0, shadowAt(posCam, surfN), ndotl > 0.0 && sunVis > 0.001)` with a conditional `if (ndotl > 0.0 && sunVis > 0.001)` so night, back-facing, and sheltered decal fragments skip 4-tap PCF shadow-map sampling completely.
- **`packages/render/src/world-markings/pass.ts`**:
  - Required `Number.isFinite(maxVisible)` and `Number.isFinite(maxDistM)` and guarded `!item?.pos || !item.normal || !item.tangent` in `packVisibleMarkingsInto()`.
  - Isolated all `.destroy()` / `.release()` calls in independent `try/catch` blocks inside both `init()` cancellation branches.
  - Nested `try { pass?.end(); } finally { this.#colorAttachment.view = ... }` in `encode()` so a throwing `end()` cannot leave `#colorAttachment.view` pinned.
- **`packages/render/src/world-markings/pass.test.ts`**:
  - Added regression test covering WGSL guards, non-finite pack bounds, malformed items, and throwing `pass.end()` view cleanup.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec biome check .`: PASS (`458` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/world-markings/`: PASS (`2/2` files, `10/10` tests, `391 ms`, `512x512 atlas build = 1.81 ms` vs `4 ms` budget)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/world-markings/pass.browser.test.ts`: PASS (`1/1` file, `2/2` tests, `632 ms`, `1280x720 p50=0.054 ms`, `1920x1080 p50=0.088 ms`, `0` WebGPU validation errors)
