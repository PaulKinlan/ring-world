# 2026-12-12 — Infra: Vite `sourcemap: 'hidden'` and Rolldown `codeSplitting` (`#5442`, Refs `#5419`)

## What changed

- **`apps/web/vite.config.ts`:**
  - Switched both the main/phone production build (`build.sourcemap`) and the standalone Service Worker sub-build (`createServiceWorkerBuildConfig`) from `sourcemap: true` to `sourcemap: 'hidden'` so Vite/Rolldown emits `.map` files alongside bundles without writing `//# sourceMappingURL=` comments that `apps/collector/scripts/build-for-deploy.mjs` (`relocateSourceMaps`) previously had to rewrite across ~990 JS files on disk.
  - Exported `createRolldownChunkConfig(target: 'main' | 'worker' = 'main')` (`minSize: 4096`, `RolldownCodeSplittingConfig` via `output.codeSplitting`, the non-deprecated Rolldown 1.2.19 replacement for `advancedChunks`) and wired it to both `build.rolldownOptions.output` (`'main'`) and `worker.rolldownOptions.output` (`'worker'`):
    - Consolidates shared `@arcward/worldgen` `layers` modules (`minShareCount: 2`, `minSize: 4096`, `includeDependenciesRecursively: false`) and tiny `< 16 kB` shared internal utility fragments across `@arcward/render`, `@arcward/sim`, `@arcward/worldgen` (plus `@arcward/core`/`detmath`/`rng`/`noise`/`ringspec`/`address`/`content`/`obs`/`transport` and `@arcward/audio`/`light` in worker builds).
    - Preserves all lazy dynamic-import boundaries (`apps/web/src/flags/*`, `apps/web/bench/phone/*`, `onboarding-boot`, `render/*/pass.ts`, `render/boot.ts`, `sim/boot.ts`, `worldgen/generators/*-vN.ts`, `packages/ui/src/i18n/locales/*`, `packages/ui/src/panels/*/panel.ts`, and `packages/audio/**/worklet*.ts`) and leaves main-thread `$initial` cold-boot modules unbloated.
    - Preserves `#5471` / `#5472`'s dev-only `run_worker_first: true` Cloudflare plugin override and `cloudflareDevOptions(true)` Vitest isolation defaults.
  - Kept the 3 Vite build-graph `layers-*.js` chunks scoped cleanly (`main`, `render` worker, `sim` worker — each runs as a separate Vite `bundleWorkerEntry` Rolldown invocation with distinct entry/tree-shaken imports so Vite cannot cross-share a single `layers-[hash].js` across separate worker bundles without forcing `layers` into single-entry workers, while `minShareCount: 2` ensures the other 5 worker builds do not split `layers`).
- **`apps/web/vite.config.test.ts`:**
  - Added unit tests verifying `sourcemap === 'hidden'` on both the main build and `createServiceWorkerBuildConfig`, `createRolldownChunkConfig` wiring on `build` and `worker` outputs, `minSize >= 4096` and `layers` grouping, exclusion of all lazy boundaries (`flags/*`, `onboarding-boot`, `bench/phone`, `boot.ts`, `pass.ts`, `*-v1.ts`, `locales/*`, `panel.ts`, `worklet*.ts`), and `cloudflareDevOptions(true)` isolation defaults.

## Baseline vs After Measurements (`pnpm --filter @arcward/web build`)

| Metric | Before (`835ba9835`) | After (`c3248c9a0` + `#5442`) | Delta |
| --- | --- | --- | --- |
| Emitted `dist/assets/*.js` chunks | `996` | `940` | `-56` |
| `.js` files containing `//# sourceMappingURL=` | `984` (+ `dist/sw.js`) | `0` (`sw.js`: `0`) | `-985` rewrites avoided |
| `.map` files emitted (`dist/assets/*.map` + `sw.js.map`) | `984` + `1` | `928` + `1` | `929` relocated cleanly by `relocateSourceMaps` |
| `< 4 kB` JS chunks (`raw < 4096 B`) | `218` | `168` | `-50` |
| `< 2 kB` JS chunks (`raw < 2048 B`) | `94` | `59` | `-35` |
| Total `dist/assets/*.js` gzip bytes | `7,498,593 B` | `7,434,685 B` | `-63,908 B` gz |
| Bare `/` HTML + preload graph (`COLD_BOOT_BUDGET_BYTES`: `170,000 B`) | `159,574 B` gz (`13` preloads) | `159,379 B` gz (`13` preloads) | `-195 B` gz |
| `onboarding-boot-*.js` (`COLD_BOOT_BUDGET_BYTES`: `90,000 B`) | `84,131 B` gz | `84,098 B` gz | `-33 B` gz |
| `worklet-*.js` self-contained count / external imports | `34` / `0` | `34` / `0` | Preserved (`0` external imports) |
| `vite build` duration | `2.18 s` (`4.39 s` total) | `2.77 s` (`4.51 s` total) | `+0.59 s` |

## Checks run

- `pnpm --filter @arcward/web lint` (`biome check .`, `1390` files): PASS (`0` errors)
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): PASS
- `pnpm --filter @arcward/web exec vitest run --project node vite.config.test.ts`: PASS (`4/4` tests in `242 ms`)
- `pnpm --filter @arcward/web run test:node`: PASS (`372` test files, `2287` tests, including `vite.config.test.ts` `4/4`)
- `pnpm --filter @arcward/web build`: PASS (`2.77 s`)
- `relocateSourceMaps` on copy of `apps/web/dist`: moved `929` `.map` files with `0` JS rewrites
- `TURBO_FORCE=true pnpm check --strict --browser=none`: `pnpm check passed on 4b4d46eac in 28 s` (`0` cached: `20/20` repo checks, `4/4` Turbo tasks, `bundle-budget` passed); final full browser strict check runs once `[chromium-slot]` is claimed
