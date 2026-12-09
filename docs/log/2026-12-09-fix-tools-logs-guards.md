# 2026-12-09: Harden `@arcward/tool-logs` CLI, formatter, remote, follower, DB & query guards

Tool / model: `[antigravity gemini-4-neon]`

## Summary

Hardened `@arcward/tool-logs` across `tools/logs/src/{args,db,follow,format,phone-report,queries,remote,run}.ts`:

1. **`args.ts`**: guarded non-string `text` in `parseSince()`, used prototype-safe `Object.hasOwn(UNITS, ...)`, guarded nullish/non-array `argv`, nullish `env`, non-string tokens, blank env strings (`ARCWARD_ADMIN_URL`, `ARCWARD_LOGS_DB`), and non-string `raw` in `validateRemoteUrl()`.
2. **`format.ts`**: wrapped `JSON.stringify()` in `short()` with `try/catch` fallback to `String(v)` so circular objects or `BigInt` payloads cannot crash log formatting; guarded nullish/non-array rows and nullish row fields across `formatErrors()`, `formatReports()`, `formatEvents()`, `formatSlow()`, and `formatFrames()`.
3. **`phone-report.ts`**: guarded nullish/non-array `rows` and nullish entries in `pickPhoneReport()`, and coerced nullish `row.session` cleanly in `formatPhoneReport()`.
4. **`remote.ts`**: used `Object.hasOwn()` in `requireArray()`, clamped `resolvedTimeoutMs` to `MAX_INTERVAL_MS` (`2_147_483_647` ms) so `> 32-bit` timeouts cannot wrap to 1 ms in Node's `setTimeout()`, and guarded nullish `a`/`env` and non-finite `since`/`limit`/`budget`.
5. **`follow.ts`**: whitelisted table names against `TABLES` in both `tablesFor()` and the `Follower` constructor (preventing unsafe SQL identifier interpolation on unknown table names), guarded nullish `db`/non-array `tables`, validated `dir`/`ms` in `logFile()`, and guarded nullish/non-array `lines` in `appendLines()`.
6. **`db.ts`, `queries.ts`, `run.ts`**: isolated `db?.close()` inside `tryOpenTelemetry()`, guarded nullish `db`/non-string `root`, clamped negative/non-finite `limit`/`budget`/`since` in `queries.ts` (avoiding SQLite `LIMIT -1` / `frames.length = -1` `RangeError`), guarded non-string `isFrameSpanName()`, and guarded nullish `a`/`l` in `runOnce()`/`followLine()`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/tool-logs typecheck`: PASS
- `pnpm exec biome check tools/logs/src/`: PASS (`18` files, `0` issues)
- `pnpm --filter @arcward/tool-logs test`: **7/7 files, 62/62 tests PASS** (`268 ms`)
