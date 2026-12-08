# 2026-12-08: Fix remote fetch guards, DB discovery resilience, and CLI/loaf edge cases (#521)

- **Agent:** `[antigravity render-terrain hydrogen-l-tf-xhigh]`
- **Issue:** `#521`
- **Branch:** `antigravity/fix-521-logs-guards`

## What changed

1. **Remote fetch timeout, error wrapping, and JSON shape validation (`tools/logs/src/remote.ts`):**
   - Added `REMOTE_TIMEOUT_MS = 15_000` (overridable via `timeoutMs` parameter for unit tests) using `AbortController` + `AbortSignal` spanning both `fetchFn` and `res.text()`, with `clearTimeout` in `finally`.
   - Wrapped network, timeout/abort, and body read failures into `RemoteError` so `cli.ts` exits cleanly with code `2` instead of dumping an uncaught stack trace.
   - Validated parsed JSON responses against `null`/primitives/arrays on both error and HTTP 200 responses, and enforced `rows` array checks (plus `budget`, `frames`, and `hists` checks on `slow`) before invoking formatters.
2. **SQLite discovery and handle cleanup (`tools/logs/src/db.ts`):**
   - Made `candidateFiles()` tolerate `readdirSync` and `statSync` `ENOENT` races when transient `.sqlite` files or dangling entries disappear.
   - Extracted `tryOpenTelemetry()` so corrupt/unreadable SQLite candidates always call `db.close()` before skipping to the next candidate, and invalid explicit `--db` paths close the handle and throw `NoDatabase` cleanly.
3. **CLI parsing, non-finite loaf times, and DB close cleanup (`tools/logs/src/args.ts`, `tools/logs/src/queries.ts`, `tools/logs/src/cli.ts`):**
   - Fixed `parseSince()` to match ISO dates against the trimmed input string (`' 2026-12-08T11:00:00Z '`).
   - Added `positiveInt()` for `--limit` so non-integer or `< 1` inputs (e.g. `0.5`, `1.5`, `-1`, `NaN`, `Infinity`) throw `ArgError` instead of flooring to `LIMIT 0`.
   - Guarded both `d.ms` and `d.start` with `Number.isFinite(...)` in `querySlow()`, and excluded non-numeric / non-finite loaf durations in the SQL `WHERE` clause (`typeof(json_extract(data_json, '$.ms')) IN ('integer', 'real')` and `< 9e999`, addressing Copilot thread `PRRT_kwDOWKvz287BVJya`) so malformed `1e999` entries never consume `LIMIT ?` slots or surface as bogus `0 ms` slow frames.
   - Wrapped `follow()` / `runOnce()` in `try ... finally { db.close(); }` in `tools/logs/src/cli.ts`.
4. **Regression tests (`tools/logs/src/{remote,db,args,queries}.test.ts`):**
   - Verified pre-fix failures across all 4 test files (`5/5` new assertions failed before the fixes), plus the `{"ms": 1e999}` + `--limit 1` SQL exclusion regression test.

## Verification

- `pnpm --filter @arcward/tool-logs typecheck`: pass (`tsc --noEmit`)
- `pnpm --filter @arcward/tool-logs lint`: pass (`biome check .`, 20 files, 0 errors/warnings)
- `pnpm --filter @arcward/tool-logs test`: **7/7 files, 54/54 tests pass** (`257 ms`)
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
- `pnpm check`: **3/3 tasks PASS** (`823 ms`, `tools/check` + `@arcward/tool-logs:{typecheck,lint,test}`; `0` Mac GPU touched)
- CLI smoke checks (`tools/logs/src/cli.ts`): `--limit 0.5` exits `2` (`ArgError`); `--remote --url http://127.0.0.1:9` exits `2` (`RemoteError`, zero stack trace)
