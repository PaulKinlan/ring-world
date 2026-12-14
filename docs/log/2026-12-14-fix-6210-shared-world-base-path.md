# Log: Shared-World Routing & Invites Under Vite Base Path (#6210)

- **Issue:** #6210 (`bug`)
- **Branch:** `antigravity/fix-6210-shared-world-base-path`
- **Contributor:** `[antigravity wave41-builder]`

## Root Cause

Follow-up to #6005 (`apps/web/src/base-path.ts`). `buildLiveLocationLink` already prefixed generated `/w/<ring>` paths with `import.meta.env.BASE_URL` (e.g. `/ring-world/w/<ring>`), while cold shared-world flags, path classifiers, stubs, clients, mode-switch links, and invite builders still tested or emitted unprefixed `/w` / `/w/...` strings.

## Changes

1. **Shared route classifier (`apps/web/src/base-path.ts`, `apps/web/src/shared-world/pathname.ts`):**
   - Added `isSharedRoutePath(pathname, prefix = basePrefix())` in `apps/web/src/base-path.ts` (`stripBase` on trimmed query-free path, matching `=== '/w' || .startsWith('/w/')` only after stripping the exact deployment prefix so similar prefixes like `/ring-world-2/w/...`, `/ring-worldly/w/...`, `/other/w/...`, `/w-foo`, and `/ring-world/w-foo` stay non-shared).
   - Updated `apps/web/src/shared-world/pathname.ts` (`isSharedWorldPath`), `apps/web/src/flags/shared-worlds.ts`, `apps/web/src/flags/shared-traces.ts`, `apps/web/src/flags/player-reports.ts`, `apps/web/src/player-reports/model.ts` (`ringKeyFromPathname`), `apps/web/src/shared-world/types.ts`, `apps/web/src/shared-edits/types.ts`, `apps/web/src/shared-directory/model.ts`, `apps/web/src/echo-stones/remote.ts`, `apps/web/src/signal-fires/remote.ts`, `apps/web/src/agent-explorer/boot.ts`, `apps/web/src/flythrough-tours/boot.ts`, `apps/web/src/scenic-tour/boot.ts`, and `apps/web/src/photo-studio/model.ts` to reuse `isSharedRoutePath` / `stripBase`.
2. **Mode switches, invites, directory joins & SPA navigation:**
   - `apps/web/src/shared-world/entry.ts`: updated `buildSharedWorldSwitchUrl` to emit `addressPath(targetAddr)` instead of raw `formatAddress(targetAddr)` and `attachSharedWorldEntry` to recognize `/ring-world/w/...` routes cleanly.
   - `apps/web/src/live-presence/coexplore.ts`: updated `resolveWorldRingSlug`, `extractSafeCoordinateTail`, `isSafeRelativeWorldUrl`, `buildWorldModeToggleUrl` (and `buildSharedWorldInviteUrl`), and `resolveStrictCliRingKey` to strip/apply the Vite base prefix while preserving sector & coordinate tails.
   - `apps/web/src/shared-directory/model.ts`: updated `buildJoinSharedWorldUrl` with `withBase`.
   - `apps/web/src/skeleton/spa-ring-nav.ts`: updated `isSoloRing` and `buildUpdate` to strip base before `parseAddress` and use `addressPath` when canonicalizing `/`.
   - `apps/web/src/mcp-connect/model.ts`, `apps/web/src/ring-atlas/types.ts`, `apps/web/src/fast-travel/model.ts`, and `apps/web/src/starship-hangar/model.ts`: aligned coordinate extraction, featured/shared URL builders, and share-link parsing with `stripBase` / `withBase` / `addressPath` / `isSharedRoutePath`.
3. **Tests:**
   - Added unit coverage across `apps/web/src/base-path.test.ts`, `apps/web/src/flags/shared-worlds.test.ts`, `apps/web/src/shared-world/entry.test.ts`, `apps/web/src/live-presence/live-presence.test.ts`, and `apps/web/src/skeleton/spa-ring-nav.test.ts` verifying generated `/ring-world/w/...` links activate all 4 shared features (`shared-world-sync`, `shared-edits`, `explorer-avatars` with render port transfer, `shared-directory`), honor solo/opt-outs/coordinates/similar prefixes, preserve mode switching back to `/ring-world/r/...`, and leave root `/` deployments unchanged.

## Verification

- Targeted `@arcward/web` unit suites (`15` files / `149` tests including `vite.config.test.ts` & `bundle-diet.test.ts`): `149/149` passed.
- Stage 1 strict off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`, `0` Chromium): `pnpm check passed on b79d8e3ca in 74 s` (`repo checks` `4.6 s`, `4/4` Turbo tasks `33.5 s`: `@arcward/web:lint` `1758` files, `@arcward/web:typecheck`, `@arcward/web:test:node` `454/454` / `2709/2709`, `@arcward/web:build`, `bundle-budget: passed`).
- Stage 2 strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict`): executed on final PR head after merging `origin/main` (`7b146d7e3`).
