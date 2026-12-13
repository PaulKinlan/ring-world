# 2026-12-12: Track C Design 65 Phase A.3 — `< 50 ms` Client-Side SPA Ring Hopping (`Refs #5377, Refs #5374`)

- **Branch:** `antigravity/feat-5377-spa-ring-hopping` (from `origin/main` `a5f443d63`)
- **Design Doc:** `docs/design/65-client-first-layering-and-transport.md` (Section 2.2, Phase A.3)
- **Owner:** `[antigravity gemini-flash-next]` (`player-controller`)

## Summary of Changes

1. **Client-Side SPA Solo-Ring Navigator (`apps/web/src/skeleton/spa-ring-nav.ts`, `apps/web/src/skeleton/spa-ring-nav.test.ts`):**
   - Exports `canSpaNavigateRing(targetUrl, currentLocation)`, `navigateRingUrl(targetUrl, opts)`, and `installSpaPopstateSync(app, win)`.
   - Allows instant `< 50 ms` offline-safe hot-swapping ONLY on same-origin solo ring routes (`/` or `/r/...`, excluding `/w/*`, `/admin`, `/bench/`, `/_/`, `/api/`, `/mcp`, `/obs`, `/day/`) when runtime-topology query params (`flags`, `q`, `telemetry`, `dev`, `mode`) match; rejects unsafe schemes (`javascript:`, `data:`, control chars, `//...`) without calling `assign`, and falls back to `win.location.assign` cleanly when topology or origin differs or before `app.spec` / `app.updateRing` is ready.
   - Calls `win.history.pushState(null, '', canonicalUrl)` strictly BEFORE `app.updateRing(update)` when `pushHistory !== false` so `app.updateRing`'s internal `safeReplaceState` preserves Back/Forward history intact, installs an idempotent `WeakSet`-guarded `popstate` sync listener (calling `app.updateRing` without duplicate `pushState`, or reloading when crossing topology boundaries), and records `nav.spa_ring_hop_ms` via `@arcward/obs` (`app.hub`).
2. **UI Booter Wiring (keeping all `god-files-allowlist.json` LOC caps intact):**
   - `apps/web/src/ring-atlas/boot.ts`
   - `apps/web/src/world-lab/boot.ts`
   - `apps/web/src/options-drawer/boot.ts`
   - `apps/web/src/offline-cache/boot.ts`
   - `apps/web/src/ui/onboarding-boot.ts`
   - `apps/web/src/tool-dock/boot.ts`
   - `apps/web/src/shared-directory/boot.ts`

## Checks & Measurements

- Initial targeted checks passed: `biome check` (`0` issues), `node tools/check/src/cli.ts` (`21/21` repo checks passed), `tsc --noEmit` (`0` errors), and `vitest run` (`8/8` files, `64/64` tests in `1.75 s` — `spa-ring-nav.test.ts` `5/5` including `@arcward/perfkit` `measureBudget < 50 ms`, `bundle-diet.test.ts`, `ring-atlas.test.ts`, `world-lab/boot.test.ts`, `options-drawer.test.ts`, `offline-cache.test.ts`, `tool-dock/boot.test.ts`, `shared-directory.test.ts`).
- Off-GPU strict check on Part-1 commit `f7633a956`: `TURBO_FORCE=true pnpm check --strict --browser=none` passed in `23 s` (`21/21` repo checks `4.3 s`, `4/4` uncached Turbo tasks `18.217 s` — `@arcward/web:lint` `1425` files `413ms`, `tsc --noEmit`, `vite build`, `@arcward/web:test:node` `382/382` files / `2336/2336` tests in `14.53 s`, `bundle-budget: passed`).
- Synced with `origin/main` (`9f64e2986`) prior to `[chromium-slot]` full uncached strict browser + node verification (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`; exact final commit receipt posted on PR #5554).
