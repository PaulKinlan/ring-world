# 2026-12-10 — Telemetry Notice Ref-Counted Style, WCAG CSS, Same-Origin URL & IME Escape Hardening

- **Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-ui-telemetry-notice-style-url-ime-guards`
- **Scope:** `packages/ui/src/panels/telemetry-notice/{panel.ts,panel.test.ts}`

## What changed

1. **Ref-counted head `<style>` & complete WCAG / Clean View CSS (`panel.ts`):**
   - Replaced per-instance inline `<style>` injection with ref-counted `doc.head` `TELEMETRY_NOTICE_STYLE_ID = 'aw-telemetry-notice-style'` and exported `TELEMETRY_NOTICE_CSS` (idempotent `destroy()` cleanup).
   - Added all 5 Clean View selectors, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `overflow-wrap: anywhere`, and complete `@media (forced-colors: active)` styling with zero `!important`.
2. **Same-origin URL & IME Escape hardening (`panel.ts`):**
   - Exported `syncTelemetryUrl` with `http:`/`https:` protocol pinning, protocol-relative leading-slash normalization (`//...` -> `/...`), and nullish `loc` guards; isolated fallback `loc.assign`/`loc.reload` in `try/catch`.
   - Guarded `Escape` `keydown` against `defaultPrevented` and IME (`isComposing || keyCode === 229`).
3. **Pure-Node unit tests (`panel.test.ts`):**
   - Added unit regression tests covering CSS rules, same-origin URL normalization, ref-counted head style lifecycle, and IME Escape guards.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/telemetry-notice/`: 3 files, 0 issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/ui --project node`: 58/58 files, 251/251 PASS (`819 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/telemetry-notice/panel.browser.test.ts`: 5/5 PASS (`56 ms`)
