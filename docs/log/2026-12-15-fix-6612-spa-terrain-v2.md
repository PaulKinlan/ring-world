# 2026-12-15 — Fix #6612: Forward `terrainVersion` into `buildRing` during SPA New World hops (Refs #5375)

- **Role:** `[antigravity light]`
- **Issue:** #6612 (Refs #5375)
- **Branch:** `antigravity/fix-6612-spa-terrain-v2` (from `origin/main@b4c59d946`)

## Root Cause
When clicking **New world** in-app, `apps/web/src/flags/ui-onboarding-and-privacy/spa.ts` sets `?terrainVersion=2` on the destination URL and delegates to `navigateRingUrl` (`apps/web/src/skeleton/spa-ring-nav.ts`). `spa-ring-nav.ts:buildUpdate` called `buildRing(parsed.ring, overrides, ...)` without forwarding `terrainVersion`, so `ringspec` ran v1 generation rules and `spa.ts` only post-patched `spec.terrainVersion = 2` afterward — bypassing `terrainVersion: 2`-gated generation rules (such as the 5-star procedural spectrum and star-coupled sky scatter in `#6609`) until a full page reload.

## Summary of Changes
1. **`apps/web/src/skeleton/spa-ring-nav.ts` (`318` LOC <= `600`):**
   - Parsed `dest.searchParams.get('terrainVersion')` with `parseTerrainVersionParam` from `@arcward/ringspec`.
   - Resolved `resolvedTerrainVersion = explicitTerrainVersion ?? (destPath === '/' ? 2 : undefined)`, matching cold-load `apps/web/src/app.ts:816-830` (explicit `?terrainVersion=1|2` always wins; fresh bare `/` defaults to `2`; legacy direct `/r/<ring>` stays `undefined` / v1).
   - Forwarded `terrainVersion: 2` directly into `buildRing(parsed.ring, overrides, buildOpts)` alongside `classAtmosphere: true` when active.
   - Appended `terrainVersion=<1|2>` to `canonicalUrl` on bare `/` SPA hops (`appendTerrainVersion`) while preserving hash fragments and avoiding duplicates.
2. **`apps/web/src/skeleton/spa-ring-nav.test.ts`:**
   - Added unit coverage verifying exact `RingSpec` parity with cold-load `buildRing` for `?terrainVersion=2` (with and without `class-atmosphere`), bare `/` default to `2` (including hash preservation), explicit `?terrainVersion=1` overrides on `/` and `/r/<ring>`, invalid `?terrainVersion=9` fallback behavior, and Back/Forward `popstate` transitions between v1 and v2 worlds.

## Verification
- Stage 1 (`0` Chromium, `9d0d10944`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` — **`pnpm check passed on 9d0d10944 in 30 s`** (`repo checks` `24/24` in `4.3 s`, `@arcward/web` `4/4` uncached in `25.5 s`: `lint` `1808` clean, `typecheck`, `build`, `test:node` `471/471` files / `2861/2861` tests, `bundle-budget: passed`).
- Stage 2 (full browser `pnpm check --strict`, merged onto `origin/main@ceac33547`): recorded in the exact-head PR receipt comment on `PR #6617`.
