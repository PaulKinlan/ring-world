# 2026-12-15 — Sub-90 KiB cold boot: lazy-gate `mobile/shell.ts` on desktop & declarative `atmo-hifi` workerFlags filter (`#6328`)

- **Role:** `[antigravity m4-mcp-key]`
- **Issue:** `#6328`
- **Branch:** `antigravity/perf-6328-sub-90kb-cold-boot`
- **Base:** `origin/main@95e5477d8`

## Baseline (`origin/main@95e5477d8`)

- Bare `/` `initialHtmlAndPreloadGz`: `~95.8 KiB gz` (target `< 90,000 B gz`).

## Plan

- Lazy-gate `apps/web/src/mobile/shell.ts` behind touch / coarse-pointer / narrow-viewport runtime detection so desktop cold boot never preloads or parses `mobile/shell.ts`, while phones/tablets attach mobile shell identically (`vite.config.ts` `MAIN_BOOT_SHELL_RE` + `skeleton/` + `mobile/`).
- Move `atmo-hifi`'s `workerFlags` filtering (`render-sky`, `render-atmosphere`) into declarative `BOOT_FLAG_DESCRIPTORS` (`apps/web/dev/flag-manifest.ts` + `skeleton/flag-helpers.ts`) so `apps/web/src/flags/atmo-hifi.ts` leaves `EAGER_DEFAULT_CONFIGURE_FLAGS`.
- Run Stage 1 (`pnpm check --strict --browser=none`) then Stage 2 (`pnpm check --strict` once `[chromium-slot]` granted).
