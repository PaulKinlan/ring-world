# Fix `#721`: `apps/web/src/flags/**` Lifecycle, Seam-Wrap, and Non-Finite Guards

- **Agent / Model:** Antigravity (`gemini-4-neon`, swarm worker `contracts`)
- **Date:** 2026-12-08
- **Issue:** `#721` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-721-web-flags-guards`

## What changed

Proactive audit and hardening of `apps/web/src/flags/**` (strictly disjoint from all open PRs and from `#613`'s `mobile-shell.ts`/`mobile-quality-tier.ts`):

1. **`apps/web/src/flags/audio-ambience.ts`**
   - Hardened `computeSlabThicknessM` against non-finite `airThickness1GM`, `atmosphere.density`, `gravityG`, and `rimWallHeightM`.
   - Guarded `updateFromPose` and `onGesture` against non-finite `live.pos` / `density` / `airDensityScale` / `windStrength` outputs so `NaN` never enters `AudioWorklet` parameters.
   - Switched along-ring velocity delta to `deltaPosS(prevPos, live.pos, spec.circumferenceM)` when `spec.circumferenceM` is valid, eliminating wind-speed drops across `s = 0` seam crossings.
2. **`apps/web/src/flags/worldgen-notable-features.ts`**
   - Cleared module-level `hostCanvas` on `apply()` so detached `<canvas>` nodes are never retained across mounts, and added `.catch(...)` error reporting via `obs.error` on `import('@arcward/worldgen')`.
   - Hardened `clampFeatureLabelPos`, `computeBadgeRect`, `project()`, and `draw()` against non-finite inputs (`!Number.isFinite(fwd) || fwd <= 0.25`, finite `ndcX`/`ndcY`, finite positive `spec.radiusM`/`spec.circumferenceM`, finite `pose`), and cloned `lastQueryPos` instead of aliasing `pose.pos`.
3. **`apps/web/src/flags/ui-onboarding-and-privacy.ts`**
   - Added `Number.isFinite` guards to `setTimeScale`, `setTimeOfDay`, `adjustFlySpeedDecade`, and `offView` pose updates.
   - Wrapped `new URL(location.href)` in `setTelemetryConsent` in `try/catch` (falling back to `location.reload()` on opaque origins).
   - Added `if (stopped) return;` guards in `offView`/`offSurvey` and made `apply()` cleanup idempotent by clearing `teardown` on invocation.
4. **`apps/web/src/flags/shader-debug.ts` & `apps/web/src/flags/arch-sightlines.ts`**
   - Cleared module-level `hostCanvas` / `configuredCanvas` on `apply()` so detached `<canvas>` nodes cannot leak into future mounts; made `shader-debug.ts` cleanup idempotent.
5. **`apps/web/src/flags/app-sector-link-landing.ts`**
   - Removed both `keydown` and `pointerdown` listeners immediately inside `onUserInput` so the companion listener does not linger until the async promise settles.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web run typecheck`: PASS (`tsc --noEmit` both tsconfigs)
- `pnpm --filter @arcward/web run lint`: PASS (`biome check .`, 140 files, 0 issues)
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/`: PASS (`5/5` files, `17/17` tests)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/`: PASS (`3/3` files, `11/11` tests)
