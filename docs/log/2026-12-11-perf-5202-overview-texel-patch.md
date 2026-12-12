# 2026-12-11 — Overview partial texel patching (`#5202`)

- **Agent / Model:** Antigravity (`gemini-4-neon-high`)
- **Branch:** `antigravity/perf-5202-overview-texel-patch`
- **Issue:** `#5202` ("Overview passes: patch a few texels without re-uploading a whole band")

## What was built

- [`packages/render/src/sky/overview.ts`](../../packages/render/src/sky/overview.ts):
  - Added `OverviewTexelPatch` (`{ x, y, rgb }`) and `OverviewAlbedoMipLevel`.
  - Added `patchOverviewAlbedoMips(...)` and `writeOverviewTexelPatches(...)`: writes individual RGB mip-0 texels into the CPU shadow buffer (preserving the alpha water mask), walks only their ancestor texels through mip levels `1..maxMip` using the exact 2×2 box filter of `buildAlbedoMipLevelsTs` (horizontal wrap mod `pw`, vertical clamp, odd-dimension edge handling), and issues `1×1` `queue.writeTexture` uploads per dirty texel per level.
- Added `patchOverview(patches: readonly OverviewTexelPatch[]): boolean` to all three overview takers:
  - [`packages/render/src/sky/pass.ts`](../../packages/render/src/sky/pass.ts) (`SkyPass`)
  - [`packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`](../../packages/render/src/atmosphere-hifi/hifi-sky-pass.ts) (`HifiSkyPass`)
  - [`packages/render/src/horizon-skirt/pass.ts`](../../packages/render/src/horizon-skirt/pass.ts) (`OverviewSkirtPass`)
  - Each pass retains its CPU mip pyramid (`#albedoMips`) and source overview width (`#sourceOverviewWidth`) from `uploadOverview`, clearing both on `destroy()` / ring reset. Returns `false` when uninitialized, before full overview arrival (`OverviewSkirtPass`), or when the overview was horizontally downsampled (`sourceWidth !== overviewWidth`), so callers fall back cleanly to `uploadOverview(band)`.
- [`apps/web/src/integration/worldgen-link.ts`](../../apps/web/src/integration/worldgen-link.ts):
  - Added optional `patchOverview?(patches: readonly OverviewTexelPatch[]): boolean` to `OverviewTaker`, internal `safePatchOverview`, and `WorldgenLink.patchOverview(patches)` which dispatches only when every registered overview taker implements `patchOverview` and isolates throwing/declining takers (returning `false` for clean fallback).
- Tests:
  - [`packages/render/src/sky/overview-patch.test.ts`](../../packages/render/src/sky/overview-patch.test.ts): bit-exact mip parity against `buildAlbedoMipLevelsTs` across `256×32`, odd `15×7`, `1×1`, duplicate last-write-wins, out-of-bounds/non-finite rejection, alpha preservation; mock-GPU `1×1` `writeTexture` verification on `SkyPass`, `HifiSkyPass`, and `OverviewSkirtPass`; partial-band & horizontally-downsampled fallback; `measureBudget` timing.
  - [`apps/web/src/integration/worldgen-link.test.ts`](../../apps/web/src/integration/worldgen-link.test.ts): all-takers dispatch, mixed-taker fallback without partial dispatch, and throwing-taker isolation.

## Measurements & verification

- `patchOverviewAlbedoMips` (`2048×64`, 1 texel, `1,000` calls × 5 rounds via `measureBudget`): **`0.93 µs/patch` raw (`0.83 µs` normalized, runner `1.12`)** — updates 12 texels (48 bytes total across all 12 mip levels) instead of rebuilding 174,762 texels and re-uploading full row bands.
- Targeted Node tests: `packages/render` `5/5` files (`46/46` tests), `apps/web/src/integration/worldgen-link.test.ts` `28/28` tests.
- Full `pnpm check --strict` (including Chromium browser suites in `@arcward/render` and `@arcward/web`) queued on `[chromium-slot]`.
