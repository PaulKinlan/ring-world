# 2026-12-14 — Declarative boot port wiring & `/w/` shared-worlds preload gate (`#6296`)

- **Role:** `[antigravity m4-mcp-key]`
- **Issue:** `#6296`
- **Branch:** `antigravity/perf-6296-declarative-flag-ports`

## Cold-Boot Bundle Measurement (`pnpm --filter @arcward/web run build`)

Measured on `apps/web/dist` (`index.html` + all `<script>` / `<link rel="modulepreload">` assets):

- **Baseline (`origin/main@efe786283`):** `111,041 B gz` (`11` assets + `index.html`):
  - `index.html`: `1,292 B gz`
  - `main`: `489 B gz`
  - `rolldown-runtime`: `208 B gz`
  - `modulepreload-polyfill`: `448 B gz`
  - `preload-helper`: `904 B gz`
  - `src` (`@arcward/content`): `13,810 B gz`
  - `quality` (re-exported via `ui-onboarding-and-privacy.ts`): `1,107 B gz`
  - `web-world-screen-atlas`: `8,995 B gz`
  - `four-tier-quality`: `969 B gz`
  - `_virtual_arcward-flag-manifest`: `2,505 B gz`
  - `boot-shell`: `80,314 B gz`
- **After (`#6296`):** **`105,946 B gz`** (`305,646 B raw`, `10` assets + `index.html`, **`-5,095 B gz`**):
  - `index.html`: `3,693 B raw / 1,300 B gz`
  - `main`: `844 B raw / 485 B gz`
  - `rolldown-runtime`: `244 B raw / 208 B gz`
  - `modulepreload-polyfill`: `767 B raw / 448 B gz`
  - `preload-helper`: `1,725 B raw / 904 B gz`
  - `src` (`@arcward/content`): `43,543 B raw / 13,810 B gz`
  - `navigation` (`ui-onboarding-and-privacy/navigation.ts`): `1,720 B raw / 790 B gz`
  - `ui-onboarding-and-privacy`: `8,339 B raw / 3,233 B gz`
  - `four-tier-quality`: `1,931 B raw / 978 B gz`
  - `_virtual_arcward-flag-manifest`: `10,983 B raw / 2,522 B gz`
  - `boot-shell`: `231,857 B raw / 81,268 B gz`
- **After merge with `origin/main@f13d9c544` (includes `#6302` `@arcward/content/rings` split):** **`95,455 B gz`** (`270,149 B raw`, `10` assets + `index.html`; `assets/rings-BL5pRKZK.js` `7,838 B raw / 3,241 B gz`).

## Changes

- `apps/web/dev/flag-manifest.ts` & `apps/web/src/skeleton/virtual-flag-manifest.d.ts`:
  - Parse declarative `bootPorts`, `bootWorkerFlags`, and `sharedRouteOnly` AST literals into `BOOT_FLAG_DESCRIPTORS`.
  - Keep `sharedRouteOnly` (`shared-worlds`) out of `EAGER_DEFAULT_CONFIGURE_FLAGS` so bare `/` and `/r/` never eagerly load `shared-worlds` on cold boot.
- `apps/web/src/skeleton/flag-helpers.ts`, `flag-manifest.ts`, `wire.ts`, `options-drawer/boot.ts`, `living-explore/configure.ts`, `ringworld-flight/compose.ts`:
  - Added `configureDeclarativeBoot`, `linkBootPortsToApp`, `claimBootPort`, `closeBootPortQuietly`, `getBootInitialSearch`, and `hasBootConfigure`.
  - Propagate declarative `bootPorts` / `bootWorkerFlags` / `sharedRouteOnly` onto `bootFlagPlaceholders()` and execute them in `startSkeleton`, `options-drawer`, `living-explore`, and `ringworld-flight`.
  - Gated `needsOptInConfigurePreload` / `preloadOptInConfigureFlags` to preload `ensureDefaultApplyFlags()` for `shared-worlds` only on `/w/` routes (and skip when opted out via `no-shared-worlds` / `-shared-worlds`).
- `apps/web/src/flags/**`:
  - Replaced identical `MessageChannel` + `worker.postMessage` `configure()` boilerplate with declarative `bootPorts` (+ `bootWorkerFlags`) and `claimBootPort` across all 15 default flags (`building`, `caves-lighting`, `digging`, `echo-stones`, `ecology`, `fauna`, `lore-decoder`, `models`, `web-season-look`, `transit`, `underground-caves`, `weather`, `weather-coupled`, `world-markings`, `web-world-screen-atlas`).
  - Added `sharedRouteOnly: true` on `shared-worlds.ts` and removed eager `quality.ts` and `speed.ts` re-exports from `ui-onboarding-and-privacy.ts`.
- Tests:
  - Added `apps/web/src/skeleton/declarative-boot-ports.test.ts` covering `EAGER_DEFAULT_CONFIGURE_FLAGS`, AST descriptor extraction, `/w/` preload gating, per-`App` port isolation + early-abort cleanup, and `ui-onboarding-and-privacy` export diet.
  - Updated direct `flag.configure?.(...)` test call sites to `configureDeclarativeBoot(flag, boot)` and `ui-onboarding-and-privacy.test.ts` + `bundle-diet.test.ts` imports.

## Verification

- Pending Stage 1 (`pnpm check --strict --browser=none`) and Stage 2 (`pnpm check --strict`).
