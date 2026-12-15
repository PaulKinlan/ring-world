# 2026-12-15 — Sub-90 KiB cold boot: lazy-gate `mobile/shell.ts` on desktop, declarative `atmo-hifi` & `four-tier-quality`, and prune stale `boot-shell` matches (`#6328`)

- **Role:** `[antigravity m4-mcp-key]`
- **Issue:** `#6328`
- **Branch:** `antigravity/perf-6328-sub-90kb-cold-boot`
- **Base:** `origin/main@95e5477d8`

## Cold-Boot Bundle Budget Measurement (`apps/web/dist/index.html` + initial modulepreloads)

| Stage | Total Raw | Total Gzip (`initialHtmlAndPreloadGz`) | Notes |
| --- | ---: | ---: | --- |
| Baseline (`origin/main@95e5477d8`) | ~271,900 B | `95,795 B gz` | Exceeded `90,000 B gz` target (`#6328` / `#5374`) |
| After `mobile-shell` + `atmo-hifi` lazy gating | 262,392 B | `92,815 B gz` (`-2,980 B gz`) | `mobile/shell.ts` & `atmo-hifi.ts` removed from `boot-shell` / `EAGER_DEFAULT_CONFIGURE_FLAGS` |
| + Declarative `four-tier-quality` (`bootEnableSmartQualityDefault`) | 260,651 B | `91,843 B gz` (`-972 B gz`) | Eliminated `four-tier-quality-*.js` eager preload chunk |
| + `MAIN_BOOT_SHELL_RE` / `MAIN_BOOT_SHARED_GROUP` cleanup & eager flag consolidation | **247,498 B** | **`86,932 B gz`** (**`-8,863 B gz`**) | **`3,068 B gz` below `90,000 B gz`**, `7` initial assets (`6` preloads + `main`) |

### Final Bare `/` Preload Breakdown (`86,932 B gz`)

- `index.html`: `3,431 B raw / 1,229 B gz`
- `main-*.js`: `838 B raw / 484 B gz`
- `rolldown-runtime-*.js`: `244 B raw / 208 B gz`
- `modulepreload-polyfill-*.js`: `767 B raw / 448 B gz`
- `preload-helper-*.js`: `1,725 B raw / 904 B gz`
- `yellow-*.js` (`@arcward/content` star/ring data): `6,469 B raw / 2,704 B gz`
- `_virtual_arcward-flag-manifest-*.js`: `10,959 B raw / 2,528 B gz`
- `boot-shell-*.js`: `223,065 B raw / 78,427 B gz`

## Changes

1. **Lazy-gate `apps/web/src/mobile/shell.ts` on desktop cold boot:**
   - Added tiny `apps/web/src/mobile/coarse-pointer.ts` (`isCoarsePointer`, `isLikelyMobileColdBoot`: coarse pointer or `maxTouchPoints > 0` with `min(innerWidth, innerHeight) < 900`) and re-exported `isCoarsePointer` from `apps/web/src/mobile/shell.ts`.
   - Added `coarsePointerOnly?: boolean` across `FeatureFlag`, `BootFlagDescriptor`, `apps/web/dev/flag-manifest.ts`, `apps/web/src/skeleton/flag-manifest.ts`, and `apps/web/src/flags/mobile-shell.ts`.
   - Updated `apps/web/vite.config.ts` `MAIN_BOOT_SHELL_RE` from `mobile/shell.ts` to `mobile/coarse-pointer.ts`.
   - Added `BootHostMeta` (`canvas`, `hasWebGPU`) + `getBootHostMeta` / `linkBootPortsToApp` in `apps/web/src/skeleton/flag-helpers.ts` and fallback `apply(app)` installation in `apps/web/src/flags/mobile-shell.ts` so direct `startSkeleton()` callers (e.g. `mobile/integration.browser.test.ts`) still install the mobile shell synchronously on apply.
2. **Declarative `atmo-hifi` & `four-tier-quality` cold-boot configuration:**
   - Added `bootStripWorkerFlags?: readonly string[]` and `bootEnableSmartQualityDefault?: boolean` to `FeatureFlag`, `BootFlagDescriptor`, `apps/web/dev/flag-manifest.ts`, `apps/web/src/skeleton/flag-helpers.ts` (`configureDeclarativeBoot`, `hasBootConfigure`), and `apps/web/src/skeleton/flag-manifest.ts`.
   - Replaced imperative `configure(opts)` in `apps/web/src/flags/atmo-hifi.ts` (`bootStripWorkerFlags: ['render-sky', 'render-atmosphere']`) and `apps/web/src/flags/four-tier-quality.ts` (`bootEnableSmartQualityDefault: true`) so neither file stays in `EAGER_DEFAULT_CONFIGURE_FLAGS`.
3. **Prune stale non-boot modules from `MAIN_BOOT_SHELL_RE`:**
   - Moved stale feature modules no longer statically imported from `index.html` (`audio/gesture-unlock.ts`, `audio/slab.ts`, `craft/bridge.ts`, `hdr-sky/settings.ts`, `instant-class-switch/bridge.ts`, `pressure-governor/configure.ts`, `ring-of-the-day/route.ts`, `worldgen-notable-features/layout.ts`) out of `MAIN_BOOT_SHELL_RE` into `MAIN_BOOT_SHARED_GROUP` (`boot-shared`), keeping `boot-features` isolated from `lazy-shared` (`vite.config.test.ts`) while shrinking `boot-shell`.
   - Consolidated the remaining eager boot flags (`walking-skeleton`, `input-touch-and-drag-look`, `keyboard-look`, `lighter-graphics-offer`, `mobile-quality-tier`, `ui-onboarding-and-privacy`, `ui-onboarding-and-privacy/{mount,navigation}`) and `packages/content/src/{folder,rings}.ts` into `boot-shell`.
4. **Tests:**
   - Added / updated unit & manifest tests in `apps/web/src/flags/atmo-hifi.test.ts`, `apps/web/src/four-tier-quality/four-tier-quality.test.ts`, `apps/web/src/skeleton/wire.test.ts`, `apps/web/src/skeleton/skeleton-defaults.browser.test.ts`, `apps/web/src/skeleton/declarative-boot-ports.test.ts`, and `apps/web/dev/flag-manifest.test.ts`.

## Verification Log

- **Targeted Node + Build + Typecheck:**
  - `pnpm --filter @arcward/web typecheck` — PASS
  - `pnpm --filter @arcward/web run build` — PASS (`86,932 B gz` bare `/` preload total, `7` assets)
  - `vitest run --project node` (`dev/flag-manifest.test.ts`, `dev/worklet-dist.test.ts`, `vite.config.test.ts`, `src/skeleton/declarative-boot-ports.test.ts`, `src/skeleton/initial-preload.test.ts`, `src/skeleton/bundle-diet.test.ts`, `src/skeleton/wire.test.ts`, `src/flags/atmo-hifi.test.ts`, `src/four-tier-quality/four-tier-quality.test.ts`) — `9/9` files, `61/61` tests PASS
- **Stage 1 strict off-GPU check (`0` Chromium):** pending below.
