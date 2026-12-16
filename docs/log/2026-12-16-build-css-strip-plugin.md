# 2026-12-16 — Build-only `css-strip` Vite plugin (`#6868`, Refs `#5374`)

## Summary

Added a build-only (`apply: 'build'`, `enforce: 'pre'`) Vite transform plugin (`apps/web/dev/css-strip.ts`, `353` LOC) and wired it into `apps/web/vite.config.ts` alongside `wgslStrip()` for production builds (`command !== 'serve'`).

## Design & Safety Guarantees

1. **Scoped safely (`isCssStripTargetId`):** targets `.ts` files under `packages/ui/src/**` and `apps/web/src/**`, excluding `*.d.ts`, `*.test.ts`, `*.browser.test.ts`, `*.bench.ts`, `*.worker.ts`, and Vite query imports (`?...`).
2. **JS/TS lexer-backed matching (`stripCssLiteralsInSource`):** skips JS `//` and `/* ... */` comments, `'...'` / `"..."` strings, and non-CSS template literals; transforms only `const` / `let` template literals whose identifier matches `CSS`, `STYLE`, `*_CSS`, or `*_STYLE` (including interpolated templates like `UI_CSS` with `${MOBILE_PORTRAIT_CSS}` and `STALE_CHUNK_CSS` with `${NOTICE_CLASS}`).
3. **100% CSS syntax preservation (`stripCssQuasi`):**
   - Strips `/* ... */` block comments strictly outside `'...'` and `"..."` CSS strings (preserving `content: "/* keep */"` and `url("data:image/svg+xml,...")`), inserting a single space only if needed to prevent adjacent token gluing (`10px/*c*/20px` -> `10px 20px`).
   - Trims leading/trailing whitespace per line and drops empty lines while preserving spaces/newlines touching `${...}` interpolation boundaries (e.g. `border: 1px solid ${COLOR}` and `.${CLS} {`).
   - Never alters internal spacing inside `calc(...)`, `@media (...) and (...)`, or property values.

## Measurements (`pnpm --filter @arcward/web build`, off `origin/main@ab3282035`)

| Metric | Before | After | Delta |
| --- | --- | --- | --- |
| `initialHtmlAndPreloadGz` | `72,613 B` | `72,632 B` | `+19 B` (preloads contain zero UI CSS; hash variance) |
| `onboarding-boot-*.js` | `174,112 B` raw / `47,588 B` Node gz (`47.95 kB` Vite gz) | `165,620 B` raw / `45,291 B` Node gz (`45.64 kB` Vite gz) | **`-8,492 B` raw / `-2,297 B` Node gz** (`-2.31 kB` Vite gz) |
| `boot-features-*.js` | `167,030 B` raw / `51,836 B` Node gz (`52.36 kB` Vite gz) | `165,308 B` raw / `51,463 B` Node gz (`52.02 kB` Vite gz) | **`-1,722 B` raw / `-373 B` Node gz** (`-0.34 kB` Vite gz) |
| `boot-ui-*.js` | `114,457 B` raw / `36,175 B` Node gz (`36.52 kB` Vite gz) | `112,730 B` raw / `35,681 B` Node gz (`36.06 kB` Vite gz) | **`-1,727 B` raw / `-494 B` Node gz** (`-0.46 kB` Vite gz) |
| `ui-shared-*.js` | `79,854 B` raw / `24,888 B` Node gz (`25.12 kB` Vite gz) | `79,542 B` raw / `24,853 B` Node gz (`25.09 kB` Vite gz) | **`-312 B` raw / `-35 B` Node gz** (`-0.03 kB` Vite gz) |
| `world-features-*.js` | `323.13 kB` raw / `98.70 kB` Vite gz | `319.51 kB` raw / `98.22 kB` Vite gz | **`-3.62 kB` raw / `-0.48 kB` Vite gz** |
| All `175` CSS-bearing `.ts` modules (`packages/ui/src/**` + `apps/web/src/**`) | `3,630,861 B` raw / `959,200 B` Node gz | `3,563,440 B` raw / `947,613 B` Node gz | **`-67,421 B` raw (`-67.4 kB`) / `-11,587 B` Node gz (`-11.6 kB`)** |

## Checks (Stage-1 Off-GPU)

- `apps/web/dev/css-strip.test.ts` (`5/5`, including sweeping all `1,357` UI/web `.ts` files and verifying balanced braces across every `175` transformed files)
- `biome check`
- `pnpm --filter @arcward/web typecheck`
- `pnpm --filter @arcward/web test:node`
- `env -u CI pnpm check --strict --browser=none`
