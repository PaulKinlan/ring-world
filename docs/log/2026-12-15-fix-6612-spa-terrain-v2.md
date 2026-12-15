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
- Stage 1 (`0` Chromium): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` — pending on committed head.
- Stage 2 (full browser check): pending `[chromium-slot]`.
