# 2026-12-11 — `ui-i18n-locales` (`#5249`)

- **Agent / Model:** Antigravity (`gemini-4-neon-high`)
- **Branch:** `antigravity/feat-5249-ui-i18n-locales` (staged on top of `PR #5248` `#5245` `ui-i18n-core`; keep Draft until `PR #5248` merges onto `main`)
- **Task:** `docs/tasks/ui-i18n-locales.md` (issue `#5249`, design `docs/design/63-localization-and-device-keys.md`, Refs `#5015`)
- **Visible effect:** Pure lazy locale-pack library with 0 bytes in bare-`/` English initial entry chunk and 0 bare-`/` DOM change until wired behind `?flags=ui-i18n` in `web-i18n-picker`.

## What was built

- `packages/ui/src/i18n/locales/`:
  - [`es.ts`](../../packages/ui/src/i18n/locales/es.ts) (Spanish — `75/75` keys matching `EN_MESSAGES`)
  - [`fr.ts`](../../packages/ui/src/i18n/locales/fr.ts) (French — `75/75` keys matching `EN_MESSAGES`)
  - [`de.ts`](../../packages/ui/src/i18n/locales/de.ts) (German — `75/75` keys matching `EN_MESSAGES`)
  - [`ja.ts`](../../packages/ui/src/i18n/locales/ja.ts) (Japanese — `75/75` keys matching `EN_MESSAGES`)
  - [`pseudo.ts`](../../packages/ui/src/i18n/locales/pseudo.ts): `pseudoLocalize` and `buildPseudoLocaleCatalog` (~1.35× accented expansion preserving `{placeholder}` tokens verbatim).
  - [`register.ts`](../../packages/ui/src/i18n/locales/register.ts): `registerDefaultLocaleLoaders()` registering lazy dynamic ESM `import('./{es,fr,de,ja}.ts')` loaders so Vite emits separate async chunks with zero bare-`/` English entry overhead.
  - [`public.ts`](../../packages/ui/src/i18n/locales/public.ts) + generated `packages/ui/src/index.ts` export.
  - [`parity.test.ts`](../../packages/ui/src/i18n/locales/parity.test.ts): asserts 100% key completeness, 0 unknown keys, exact `{placeholder}` set parity, compact HUD pill length bounds (`<= 24 chars`), pseudo-locale expansion, and lazy loading of `es`/`fr`/`de`/`ja` via `setActiveLocale()`.
  - [`overflow.browser.test.ts`](../../packages/ui/src/i18n/locales/overflow.browser.test.ts): Chromium DOM check verifying 0 px horizontal overflow and 0 px sibling overlap on `.aw-top-right` and `.aw-sheet` at `1440×900` and `390×844` under German (`DE_MESSAGES`) and 1.35× pseudo-locale.

## Verification

- `parity.test.ts` + `i18n.test.ts` + `format.test.ts`: `3/3` files (`19/19` tests) PASS in `152 ms`; `biome check` `0` issues; `@arcward/ui` `typecheck` PASS.
- `pnpm check --browser=none` (including `exports`, `no-innerhtml`, `ui-hygiene`, `@arcward/web` `vite build` + `bundle-diet.test.ts`) verified cleanly; full `TURBO_FORCE=true pnpm check --strict` (including `overflow.browser.test.ts`) runs on `[chromium-slot]` once `PR #5248` merges.
