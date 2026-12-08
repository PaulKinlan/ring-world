# Fix #708: Harden tools/logs and tools/new-package validation & bounds

- **Date:** 2026-12-08
- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `waterfalls`
- **Issue:** #708 (`bug(tools): harden logs format/args/follower bounds and new-package CLI & purpose validation`)
- **Branch:** `antigravity/fix-708-tools-logs-new-package-guards`

## What changed

Strictly inside `tools/logs/src/**` and `tools/new-package/src/**`:

1. **`tools/logs/src/format.ts`**
   - Guarded `time(ms)` against non-finite and out-of-range timestamps (returning `'?'` instead of throwing `RangeError: Invalid time value`).
   - Guarded `n1(v)` against non-number/non-finite inputs (returning `'?'` instead of throwing `TypeError` or printing `"NaN"`).
2. **`tools/logs/src/args.ts`**
   - Added `Number.isFinite` check in `parseSince` so overflowing durations like `1e309d` or non-finite `now` throw `ArgError`.
   - Capped `--interval` at `MAX_INTERVAL_MS = 2_147_483_647` (signed 32-bit `setTimeout` limit) so oversized intervals cannot wrap to 1 ms busy-spinning `--follow`.
   - Validated `--url` (and `ARCWARD_ADMIN_URL` when `--remote` is set) as an `http:` or `https:` URL with `ArgError`.
3. **`tools/logs/src/follow.ts`**
   - Rejected non-finite `from` in `new Follower(...)` with `RangeError` before SQLite binding or `errorCursor` arithmetic.
4. **`tools/new-package/src/{new-package,cli}.ts`**
   - Extracted and exported strict `parseNewPackageArgs(argv)` rejecting empty `--layer ""`, unknown flags, missing flag values, invalid `--group`, and unexpected positional arguments.
   - Tightened `o.layer` validation in `newPackage` to `Number.isSafeInteger(o.layer) && o.layer >= 0`.
   - Sanitised `\r`/`\n` in `o.purpose` to spaces so generated `src/index.ts` single-line header comments stay valid TypeScript.
   - Wrapped sibling `package.json` `JSON.parse` with a contextual error naming the offending file path.
5. **Regression tests**
   - Added unit tests in `tools/logs/src/{args,follow,run}.test.ts` and `tools/new-package/src/new-package.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/tool-logs`: `typecheck` PASS, `lint` PASS (`21` files, `0` issues), `test` **7/7** files / **57/57** tests PASS (`221 ms`)
- `@arcward/tool-new-package`: `typecheck` PASS, `lint` PASS (`6` files, `0` issues), `test` **1/1** file / **2/2** tests PASS (`108 ms`)
