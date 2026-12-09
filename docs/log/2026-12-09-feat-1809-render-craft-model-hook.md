# 2026-12-09 — `feat(render/craft)`: opt-in external 3D craft model placeholder hook (`?flags=models,craft`) & teardown hardening (#1809)

- **Tool / model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Issue:** #1809 (`docs/tasks/models-integration.md` Produces item 2 follow-up after PR #1621 merged)
- **Branch:** `antigravity/feat-1809-render-craft-model-hook`

## What changed
1. **`packages/render/src/craft/pass.ts`**
   - Added zero-allocation bitmask hook `setExternalModelTier(tier, active)`, `setExternalModelTiers(tiers)`, and `hasExternalModelTier(tier)` plus `CraftPassStats.externalModelReplaced`.
   - When active for the currently mounted craft tier (default off -> zero behavior change when `?flags=models` is off), `CraftPass` suppresses its procedural perimeter cockpit/cowl silhouette (`drawnFrameVerts = 0`) while retaining boost plumes, Mach shimmer, skim trails, ground wash, and orbital wake particles (`drawnTrails > 0`), and early-returns before `writeBuffer`/`createBindGroup`/`beginRenderPass` when `trailCount === 0`.
   - Nested `try { rp?.end(); } finally { clear #colorAttachment.view }` on standalone passes and cleared state before isolated `try/catch` blocks around `paramsBuffer?.destroy()` / `trailBuffer?.destroy()` inside `destroy()`.
2. **`packages/render/src/craft/craft.test.ts`**
   - Added unit regression test verifying default behavior, external-model hover zero-GPU-work early-out, external-model boost trail preservation without procedural frame draw, clearing back to procedural frame, `rp.end()` throw view cleanup, and isolated throwing `destroy()`.

## Checks
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec biome check .`: PASS (`458` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/craft/`: PASS (`3/3` files, `18/18` tests, `1.54 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft/pass.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `379 ms`, `best=0.0350 ms` vs `0.250 ms` budget, `0` validation errors)
