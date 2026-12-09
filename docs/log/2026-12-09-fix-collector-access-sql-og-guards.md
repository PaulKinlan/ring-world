# 2026-12-09 — Harden `@arcward/collector` Access JWT, Analytics SQL, Batch Validator, and OG Card Pipeline

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/fix-collector-access-sql-og-guards`

## What changed

1. **`apps/collector/src/lib/access.ts`**
   - Rejected non-finite `opts.now` (`AccessDenied('invalid clock')`), non-finite `claims.exp`, and non-numeric/non-finite `claims.nbf` (`AccessDenied('malformed token')`), closing `claims.exp + 60 < NaN === false` allowing expired/future JWTs through.
   - Guarded non-string `token`, empty `header.kid`, nullish `config`/`opts`, blank or host-invalid `teamDomain`/`aud`, and non-array / nullish `jwks` entries so malformed inputs always fail closed with `AccessDenied` rather than `TypeError`.
2. **`apps/collector/src/lib/analytics-sql.ts`**
   - Validated SQL `column` identifier in `buildNameClause()` against `DATASET_RE`.
   - Clamped `timeoutMs` to `1..2_147_483_647` ms (`MAX_SET_TIMEOUT_MS`), closing Node/V8 32-bit `setTimeout` wrap-to-1ms aborts on large timeouts.
   - Guarded `undefined` / non-serializable `obj.errors[0]` before `.slice()`, filtered non-object rows in `queryAnalyticsFrames` / `queryAnalyticsPerf` / `queryAnalyticsCounts`, and threw `AnalyticsSqlError` cleanly on nullish `config`/`filter` or non-string SQL inputs.
3. **`apps/collector/src/lib/validate.ts`**
   - Tightened `hist.count` validation from `Number.isInteger()` to `Number.isSafeInteger()`, preventing `1e30` SQLite/D1 int64 overflow.
4. **`apps/collector/src/og/{html,moderate,render-png,route}.ts`**
   - Fixed `parseFiniteNum()` treating empty/whitespace query params (`?t=`, `?rad=`, `?atmo=`, `?ocean=`) as `0` instead of falling back to defaults.
   - Added `sanitizeRenderParams()` at `renderOgCardPng()` entry and finite `clampByte()`, preventing `NaN:NaN` / `-6:00` clock labels, `Math.sqrt(<0)` disappearing arches, and `NaN` palette RGB on direct non-finite/negative/nullish inputs; used `Object.hasOwn(GLYPHS, ch)` in `drawTextBitmap()`.
   - Guarded `circumferenceM` `Infinity` overflow and opaque `url.origin === 'null'` (e.g. `data:` URLs) in `buildOgMeta()`; guarded non-string/nullish arguments in `escapeHtml()`, `injectOgMeta()`, `normalizePreviewRingClass()`, `isVerifiedPreviewRingName()`, `parseCardParams()`, and invalid `request`/`request.url` in `handleOgCard()` (clean `400` response).

## Verification

- `node tools/check/src/cli.ts`: PASS (all repo gates)
- `pnpm --filter @arcward/collector typecheck`: PASS (`0` errors)
- `pnpm exec biome check` (12 collector files): PASS (`0` issues)
- `pnpm --filter @arcward/collector exec vitest run` (all 12 Node/unit test suites): **12/12 files, 102/102 tests PASS** (`700 ms`; `og card png render: best 4.24 ms, 20,559 B`, budget `< 15 ms` / `< 40 KiB`)
