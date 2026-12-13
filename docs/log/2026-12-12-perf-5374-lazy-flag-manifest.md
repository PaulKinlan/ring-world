# Lazy Feature-Flag Virtual Manifest & Preload Elimination (`Refs #5374, Refs #4765`)

- **Date:** 2026-12-12
- **Branch:** `antigravity/perf-5374-lazy-flag-manifest`
- **Base:** `origin/main` @ `a41505da4` (initially branched at `9f64e2986`, merged `origin/main` including `#5587` `strictExecutionOrder: true`, `#5625` preload filter, `#5554`, `#5557`)
- **Scope:** Deep Sweep Cold-Boot Win Rank #3 — eliminate eager `import.meta.glob('../flags/*.ts', { eager: true })` (`configure-*.js`) from initial HTML `<script>` + `<link rel="modulepreload">` while keeping `apps/web/src/flags/*.ts` as the sole single source of truth and staying 100% disjoint from `README.md`, `flag-hub/`, `living-explore/`, `packages/render/`, `packages/ui/`, `spa-ring-nav.ts`, UI booters (`PR #5554`), and Bucket 5.4 (`PR #5557`).

## Root Causes Removed from Initial Preloads

1. **Eager 177-flag `import.meta.glob` in `default-flags.ts` & `wire.ts`:**
   - `apps/web/src/skeleton/flags.ts` previously held a top-level `import.meta.glob(['../flags/*.ts', '!../flags/*.test.ts'], { eager: true })`, forcing all ~177 flag descriptors, `hub` metadata, `turnsOn` strings, `apply()` closures, and static helper imports (`living-explore/configure.ts`, `ringworld-flight/compose.ts`, `magic-window/link.ts`, `craft/bridge.ts`) into `configure-*.js` on every bare `/` cold boot.
   - Added `apps/web/dev/flag-manifest.ts` (wired into `apps/web/vite.config.ts`, `apps/web/vitest.config.ts`, and `apps/web/vitest.copy.config.ts`) using Vite's built-in Oxc parser (`transformWithOxc` + `parseAst`, resolving local and `@arcward/*` barrel-exported constants like `CRAFT_FLAG`) to expose three virtual modules with hot-reload watcher invalidation:
     - `virtual:arcward-flag-manifest`: `DEFAULT_FLAG_ENTRIES` (`name` + `defaults`), minimal `BOOT_FLAG_DESCRIPTORS` (`name`, `defaultEnabled`, `isDefault`, `replacesSkeletonHud`, `configure`, `apply`), and `EAGER_DEFAULT_CONFIGURE_FLAGS` (default-active flags declaring synchronous `configure()` plus pure `configure()`-only boot flags `copy-snapshots` and `keyboard-look` so synchronous `startSkeleton()` callers honor them without preloading).
     - `virtual:arcward-default-flags-lazy`: single consolidated lazy chunk for `apply()`-only default flags loaded asynchronously during boot.
     - `virtual:arcward-optin-flags-lazy`: single consolidated lazy chunk for opt-in flags loaded only when `?flags=<opt-in>` explicitly requests them.
2. **Acyclic runtime split & seamless opt-in `configure()` fallback:**
   - Extracted `apps/web/src/skeleton/flag-helpers.ts` (`FeatureFlag`, `flagsOn`, `applyFlagsStaggered`, `mountLazyFlag`) so `wire.ts` and `default-flags.ts` never import eager `allFlags()` (`flags.ts`), while `allFlags()` keeps working identically for `flag-hub`, `ringworld-flight/boot.ts`, `flags-doc.test.ts`, `flag-registry-single-source.test.ts`, and unit tests.
   - Added `apps/web/src/skeleton/flag-manifest.ts` (`bootFlagPlaceholders`, `resolveActiveLazyFlags`, `needsOptInConfigurePreload`, `preloadOptInConfigureFlags`), wired `wire.ts` (`680 <= 683` LOC) to load default `apply()`-only flags in parallel with `startApp(boot)` and await them cleanly before `applyFlagsStaggered`, and guarded `src/main.ts`, `src/bench/entry.ts`, and `src/bench/phone/entry.ts` so `?flags=<opt-in>` with `configure()` preloads cleanly while bare `/` starts synchronously on tick 0.
3. **Tightened cold-boot bundle budget ratchet:**
   - Lowered `COLD_BOOT_BUDGET_BYTES.initialHtmlAndPreloadGz` in `tools/check/src/ratchets/bundle-budget.ts` from `170_000 B` -> **`115_000 B`**.

## Measurements (`pnpm --filter @arcward/web build`)

| Stage / Ref | Initial JS Preload (raw) | Initial JS Preload (gz L9) | Initial JS Preload (gz default) | HTML + JS Total (gz) |
| --- | ---: | ---: | ---: | ---: |
| Baseline pre-Rank #4 (`39bc97826`) | `489,335 B` (`12` files) | `159,442 B` | — | `~160.7 kB` |
| After Rank #4 (`PR #5549` / `9f64e2986`) | `419,452 B` (`12` files) | `133,943 B` | — | `135,229 B` (L9) |
| **After Rank #3 (pre-`#5587` @ `9f64e2986`)** | **`252,896 B`** (`43` files) | **`95,992 B`** | **`96,081 B`** | **`97,754 B` (L9) / `97,844 B` (default)** |
| **After Rank #3 + `origin/main` `a41505da4` (`#5587` `strictExecutionOrder`)** | **`290,002 B`** (`39` files) | **`108,949 B`** | **`109,054 B`** | **`110,639 B` (L9) / `110,746 B` (default)** |
| **Delta vs Rank #4 (`9f64e2986`)** | **`-166,556 B` (`-39.7%`)** | **`-37,951 B` (`-28.3%`)** | — | **`-37,475 B` (`-27.7%`)** |
| **Cumulative Delta vs `39bc97826`** | **`-236,439 B` (`-48.3%`)** | **`-63,450 B` (`-39.8%`)** | — | **`-62,900 B+`** |

- Embedded `AGFzbQ` Wasm headers in emitted initial HTML preload JS: `1` (`elem.wasm` only).

## Checks

- Added `apps/web/dev/flag-manifest.test.ts` (`3/3`) and expanded `apps/web/src/skeleton/initial-preload.test.ts` (`7/7`).
- Also verified `src/skeleton/skeleton-copy.browser.test.ts` (both `chromium-isolated` and `vitest.copy.config.ts`) and `src/skeleton/walk-mechanics.browser.test.ts` after adding `isEagerBootConfigure` for `copy-snapshots` / `keyboard-look`.
