# 2026-12-16 — Fold content JSON into `boot-shell` & lazy-load `mobile/quality/unsupported.ts` (`#6876`, Refs `#5374`)

## Summary

Reduced bare `/` `initialHtmlAndPreloadGz` by eliminating an extra preloaded chunk (`yellow-*.js`) and deferring the fallback unsupported-browser DOM screen out of `boot-shell`.

## Changes

1. **`apps/web/dev/rolldown-chunks.ts` (`MAIN_BOOT_SHELL_RE`):**
   - Fixed the missing `src[\\\/]` path segment before `(?:ring-classes|star-classes)[\\/].+\.json$` so all 10 `packages/content/src/{ring-classes,star-classes}/*.json` modules fold into `boot-shell` instead of spilling into a separate preloaded `assets/yellow-*.js` chunk.
   - Replaced `mobile/quality/unsupported.ts` with `mobile/quality/classify-fatal.ts` in `MAIN_BOOT_SHELL_RE` so the lazy fallback overlay splits into its own on-demand `unsupported-*.js` chunk.
2. **`apps/web/src/mobile/quality/`:**
   - Added `classify-fatal.ts` (`UnsupportedReason`, `classifyFatal`) and re-exported both from `unsupported.ts` for full caller compatibility.
   - Updated `configure.ts` to import from `./classify-fatal.ts` synchronously (keeping `state.unsupported` and `obs.event('quality.unsupported', ...)` synchronous) and dynamically `import('./unsupported.ts')` only when `!env.hasWebGPU` or a fatal render error fires, guarded against `dispose()`.
   - Added a `dispose()` cancellation test in `configure.test.ts` and updated unsupported DOM assertions in `tier.browser.test.ts` to await the async overlay mount cleanly.
3. **`apps/web/src/skeleton/initial-preload.test.ts`:**
   - Enforced zero static value import of `./unsupported.ts` from `apps/web/src/mobile/quality/configure.ts`.
   - Verified `MAIN_BOOT_SHELL_RE` captures `ring-classes`/`star-classes` JSON and `classify-fatal.ts` while excluding `unsupported.ts`.

## Measurements (`pnpm --filter @arcward/web build`, off `origin/main@cc2d22778`)

| Metric | Before | After | Delta |
| --- | --- | --- | --- |
| Preload item count (`index.html` + `<script>`/`<link>`) | `9` (`index.html` + `8` chunks, incl. `yellow-Cnun_1M8.js`) | `8` (`index.html` + `7` chunks, `yellow-*.js` eliminated) | **`-1` HTTP preload** |
| `initialHtmlAndPreloadGz` | `200,368 B` raw / `72,625 B` Node gz | `196,897 B` raw / `71,125 B` Node gz | **`-3,471 B` raw / `-1,500 B` Node gz** |
| `assets/yellow-*.js` | `6,469 B` raw / `2,704 B` Node gz | `[]` (folded into `boot-shell`) | **removed** |
| `assets/boot-shell-*.js` | `174,773 B` raw / `63,552 B` Node gz | `177,878 B` raw / `64,785 B` Node gz | `+3,105 B` raw / `+1,233 B` gz (`+6,469 B` JSON folded in, `-7.3 kB` src `unsupported.ts` removed) |
| Lazy `assets/unsupported-*.js` | in `boot-shell` | `unsupported-MGqiyZR1.js` | **deferred off bare `/`** |

## Checks (Stage-1 Off-GPU)

- `biome check`
- `pnpm --filter @arcward/web typecheck`
- `pnpm --filter @arcward/web test:node`
- `env -u CI pnpm check --strict --browser=none`
