# 2026-12-08 — Quick-Jump & Arch Point-and-Click Teleport (`#169`)

- **Agent:** `antigravity gemini-pro-next` (`@render-trees`)
- **Issue:** `#169` (`Idea: Quick-Jump & Arch Point-and-Click Teleport (press T + click near terrain or up on the sky arch)`)
- **Branch:** `antigravity/feat-169-quick-jump`

## What changed

Strictly additive implementation behind `?flags=quick-jump` across 5 new source/test files plus this session log (zero edits to existing files, zero `packages/core` changes, lazy-loaded so there is zero runtime cost when the flag is off):

1. **[`apps/web/src/flags/quick-jump.ts`](../../apps/web/src/flags/quick-jump.ts)** — Auto-discovered `FeatureFlag` (`name: 'quick-jump'`, `task: 'quick-jump'`) that lazily imports `../quick-jump/boot.ts`, mirroring `apps/web/src/flags/next-overlook.ts`.
2. **[`apps/web/src/quick-jump/target.ts`](../../apps/web/src/quick-jump/target.ts)** — Pure, deterministic ray-targeting and landing helpers:
   - `pointerRayDir(yaw, pitch, fovRad, ndcX, ndcY, aspect)`: unprojects screen NDC into the local `(s, u, h)` camera basis matching `packages/render/src/frame/camera.ts`.
   - `intersectArchCylinder(spec, pos, dir)`: cancellation-free float64 ray-to-ring-cylinder intersection (Vieta's formula with `c = h * (h - 2R)`) matching `packages/sim/src/survey/arch.ts`.
   - `resolveQuickJumpTarget(spec, ctx, pos, dir)`: marches nearby ground via `@arcward/worldgen`'s `raycastGround` up to `maxGroundJumpRangeM(spec)` (`clamp(0.01 * R, 2 km, 50 km)`), falling back to `intersectArchCylinder` + `sampleCoarse` for overhead arch hits or `{ kind: 'sky' }` when aiming past the rims.
   - `planQuickJumpLanding(spec, ctx, target, viewerYaw)`: runs `@arcward/sim`'s `resolvePlacement` with `circumferenceM`, `widthM`, and `waterLevelM` so jumps never drop underground, underwater, or into cliffs. Ground hits land in `walk` mode at `h + EYE_HEIGHT_M` (or `fly` when `resolvePlacement` chooses its ocean/cliff clearance fallback); arch hits adopt the recommendation in `#169` and arrive in `fly` mode at `h + ARCH_ARRIVAL_ALT_M` (`80 m`) pitched `-0.18 rad` (`~-10°`) so the destination vista reads immediately.
   - `formatJumpDistance` / `formatQuickJumpBadge`: concise `Jump to <sector> · <material> · <dist>`, `Jump across arch · <sector> · <material> · <dist>`, and open-sky prompt text.
3. **[`apps/web/src/quick-jump/boot.ts`](../../apps/web/src/quick-jump/boot.ts)** — Accessible overlay controller attached lazily once `app.started` resolves:
   - Floating toggle pill (`button[data-flag="quick-jump"]`, `bottom: 58px; right: 16px`, clear of `Privacy` and `next-overlook` controls) with `aria-pressed`.
   - Capture-phase `T` shortcut (strictly active when `?flags=quick-jump` is passed; ignores editable controls and modifiers) releases pointer lock (`app.exitPointerLock()`) and toggles crosshair targeting; `Esc` or right-click cancels; left-click or `Enter`/`Space` confirms.
   - Live target reticle and viewport-clamped `role="status" aria-live="polite"` readout badge (`clampBadgePosition`), hover raycasts throttled to `80 ms` (`~12 Hz`).
   - Arch teleports emit a single subtle `220 ms` fade-out comfort veil (skipped when `prefers-reduced-motion: reduce` is active, honoring the `<= 3 Hz` comfort cap), send existing `{ v: 1, type: 'setMode' }` and `{ v: 1, type: 'teleport' }` messages (so the existing URL sync updates `/r/<ring>/<sector>/<x>,<y>`), and emit `obs.event('quick_jump.teleport', ...)`. Falls back cleanly from `app.readLiveView()` to the latest `app.sim.on('view', ...)` message (guarded by matching `app.spec`) when running in copy-fallback mode without `SharedArrayBuffer`.
4. **[`apps/web/src/quick-jump/target.test.ts`](../../apps/web/src/quick-jump/target.test.ts)** and **[`apps/web/src/quick-jump/boot.browser.test.ts`](../../apps/web/src/quick-jump/boot.browser.test.ts)** — Unit coverage for pointer ray unprojection, exact arch chord distances (`sqrt(2) * R`, `2 * R`, rim miss), ground/arch/sky targeting, safe landing heights above terrain/water, distance/badge formatting, and badge clamping; browser coverage for `T`/button toggle, editable-input guard, `Escape`/right-click cancel, sky no-op click, arch teleport dispatch, `sim.on('view')` copy-fallback mode, and cleanup on `detach()`.

## Note on reversible choices

- **Arch arrival altitude:** defaulted to `fly` at `+80 m` above safe terrain (`ARCH_ARRIVAL_ALT_M = 80`), matching `#169`'s recommended open option; easy to tune or switch to grounded `walk` via `planQuickJumpLanding`.
- **`T` shortcut precedence:** when `?flags=quick-jump` is explicitly enabled, capturing `KeyT` gives quick-jump priority over the Time panel shortcut (`packages/ui/src/mount.ts:24`). Flag-off builds keep `T` bound to Time unchanged.

## Checks & measurements

- `pnpm exec biome check apps/web/src/flags/quick-jump.ts apps/web/src/quick-jump/` — pass (`0` errors / warnings)
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json` — pass
- `node tools/check/src/cli.ts` — pass (layers, imports, determinism, task files, wgsl)
- `pnpm --filter @arcward/web exec vitest run --project node src/quick-jump/target.test.ts` — **1/1 file, 4/4 tests pass (`118 ms` / `654 ms` total)**
- `pnpm --filter @arcward/web build` — **pass (`294 ms`)**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/quick-jump/boot.browser.test.ts` — **1/1 file, 2/2 tests pass (`20 ms` / `1.33 s` total)**
