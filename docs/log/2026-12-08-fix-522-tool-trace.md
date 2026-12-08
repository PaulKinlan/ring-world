# 2026-12-08 — Fix tool-trace CLI validation, CDP IO.close leak, and browser-disconnect hang (#522)

**Tool / model:** Antigravity (`gemini-4-neon`)  
**Issue:** #522  
**Branch:** `antigravity/fix-522-tool-trace`

## What was broken

1. **CLI argument parsing (`tools/trace/src/args.ts`):**
   - `--seconds Infinity` passed `!(seconds > 0)` (missing `Number.isFinite(seconds)`), causing `page.waitForTimeout(Infinity)` to hang forever.
   - Single-dash unknown flags such as `-x` bypassed `a.startsWith('--')` and were silently treated as bare ring names (`/r/-x`) instead of throwing `ArgError`.
   - `base.replace(/\/$/, '')` stripped only a single trailing slash, turning `--base http://localhost:5173//` into `http://localhost:5173//r/...` and `http://localhost:5173//?bench=...`.
2. **CDP stream handle leak & browser-disconnect hang (`tools/trace/src/record.ts`):**
   - `readStream()` only called `cdp.send('IO.close', { handle })` after its `for (;;)` loop finished normally. Any `IO.read` failure or `pipeline()` failure (e.g. `ENOSPC` mid-stream or `EEXIST` before the first pull) leaked the CDP IO stream handle.
   - `complete` waited solely on `cdp.once('Tracing.tracingComplete', ...)`, hanging indefinitely if Chromium crashed or disconnected before tracing completed.

## What changed

- `tools/trace/src/args.ts`:
  - Validated `--seconds` with `!Number.isFinite(seconds) || seconds <= 0`.
  - Rejected any unknown positional argument starting with `-` (`a.startsWith('-')`) while keeping `--categories -gpu` working (single-dash flag values remain allowed).
  - Stripped all trailing slashes from `base` with `/\/+$/` in both `targetUrl()` and `--scene` URL construction.
- `tools/trace/src/record.ts`:
  - Refactored and exported `readStream()` as a `Readable` with an idempotent `closing` promise invoked on EOF and immediately inside `destroy(err, cb)`, ensuring `IO.close` runs once without blocking on a pending `IO.read` when the sink fails mid-stream (`ENOSPC`) or before the first pull (`EEXIST`), and without masking the original error.
  - Added and exported `watchTracingComplete(browser, cdp)` which rejects immediately if `!browser.isConnected()` or on `browser.once('disconnected')`, cleans up listeners on settlement or early `dispose()`, and suppresses unhandled rejections if the browser disconnects before `await complete.promise` is reached.
  - Wrapped `readStream` + `pipeline` in `try { ... } finally { src.destroy(); }` and `recordTrace` `finally` with `complete?.dispose()` before `browser?.close()`.
- `tools/trace/src/args.test.ts` & `tools/trace/src/record.test.ts`:
  - Added regression tests for `--seconds Infinity`/`NaN`/`-2`, unknown `-x` flags, preserved `--categories -gpu`, multi-slash `--base`, `readStream` normal/mid-stream/`EEXIST`/`IO.read`-error handle closing, and `watchTracingComplete` resolve/disconnect/already-disconnected/dispose behaviour.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `@arcward/tool-trace` `typecheck` & `lint` (11 files): 0 errors, 0 warnings.
- `TURBO_SCM_BASE=origin/main pnpm check`: passed all affected tasks including headless Chromium end-to-end `recordTrace` tests and all new unit tests.
