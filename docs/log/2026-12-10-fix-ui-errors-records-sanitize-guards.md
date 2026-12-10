# 2026-12-10 — Errors Panel Record Sanitization, Own-Property & Bounds Hardening

- **Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-ui-errors-records-sanitize-guards`
- **Scope:** `packages/ui/src/panels/errors/{panel.ts,panel.test.ts}`

## What changed

1. **Own-property, control-character, and length-bounded error record normalization (`panel.ts`):**
   - Exported `MAX_ERROR_THREAD_LEN = 32`, `MAX_ERROR_MSG_LEN = 320`, `NormalizedErrorEntry`, and `normalizeErrorRecord`.
   - Guarded `records(records)` with `Array.isArray(records)`, rejected nullish/array/prototype-inherited entries via `Object.hasOwn`, stripped C0/C1/DEL control characters while normalizing tabs/newlines to spaces, and bounded retained entries directly to `ERRORS_KEPT` (`20`) without unbounded temporary growth.
   - Added 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-errors`) and `overflow-wrap: anywhere` on `.aw-p-errors li` (zero `!important`).
2. **Unit regression tests (`panel.test.ts`):**
   - Added pure-Node tests verifying null/array/prototype rejection, C0/C1/DEL stripping, length caps, non-array `records()` resilience, bounded `ERRORS_KEPT` rendering, and Clean View / wrap CSS rules.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/errors/`: 3 files, 0 issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/ui --project node`: 56/56 files, 245/245 PASS (`916 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/errors/panel.browser.test.ts`: 4/4 PASS (`29 ms`)
