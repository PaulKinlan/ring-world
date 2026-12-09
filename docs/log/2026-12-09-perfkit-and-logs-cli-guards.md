# 2026-12-09 — Defensive & Security Hardening of `@arcward/perfkit` and `@arcward/tool-logs`

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-perfkit-and-logs-cli-guards`
- **Scope:** Hardened `packages/perfkit/src/{perf,perf.test}.ts` (`0` edits to `packages/perfkit/src/index.ts`) and `tools/logs/src/` (`args`, `remote`, `db`, `queries`, `follow`, `format`, `phone-report`, and tests). `0` edits to `packages/core`, `.github/workflows/**`, or `pnpm-lock.yaml`; `0` raw `performance.now()` in `*.test.ts`.

## What changed

- **`packages/perfkit/src/perf.ts` & `perf.test.ts` (`1/1`, `8/8` PASS):**
  - Validated `fn` callback (`TypeError`), normalized non-object `options`, and bounded `rounds` (`1..10_000`), `warmups` (`0..1_000`), and `pauseMs` (`0..60_000`) against `NaN` / `Infinity` / negative values (previously `rounds: NaN` ran `0` rounds and `rounds: Infinity` hung).
  - Guarded backward (`t1 < t0`) or non-finite clock readings so glitch rounds are skipped cleanly instead of poisoning `ms`/`normalisedMs` with negative/zero values, while defaulting invalid `cpuRef` deltas (`t2 - t1`) to `runnerFactor = 1` instead of `NaN`.
- **`tools/logs/src/{args,remote,db,queries,follow,format,phone-report}.ts` (`7/7`, `62/62` PASS):**
  - `args.ts`: rejected CR/LF/NUL control characters, empty/whitespace option values, URL userinfo (`username`/`password` without echoing credentials), and query/fragment suffixes in `--url` / `ARCWARD_ADMIN_URL`; normalized remote base URLs via `new URL`.
  - `remote.ts`: trimmed and validated `ARCWARD_ACCESS_CLIENT_ID`/`SECRET` (rejecting CR/LF/NUL with `ArgError`), scrubbed Access secrets (`length >= 6`) and embedded URL credentials from every `RemoteError` message (dropping unredacted `cause`), used `Object.hasOwn` in `requireArray`, and capped `timeoutMs` at `2_147_483_647 ms` to prevent 32-bit Node `setTimeout` wrap.
  - `db.ts`: rejected NUL bytes in explicit `--db` paths cleanly with `NoDatabase`.
  - `queries.ts`: clamped negative/`NaN` programmatic `limit` / `budget` (preventing SQLite `LIMIT -1` unbounded scans), rejected non-finite `since`, excluded array `e.data`, and guarded non-finite `max(dur)` in `querySlow`.
  - `follow.ts`: validated `Follower` table names against `TABLES` before SQL interpolation, validated epoch bounds (`|ms| <= 8.64e15`) in `logFile`/`appendLines`, preserved `table: t` precedence, and ignored non-finite `last_seen` rows so `errorCursor` never poisons to `NaN`.
  - `format.ts` & `phone-report.ts`: wrapped `JSON.stringify` in `short()` against circular/BigInt payloads, guarded nullish/non-array formatter inputs, and escaped pipes and newlines in `formatPhoneReport` Markdown table cells.

## Verification

- `pnpm --filter @arcward/perfkit run typecheck` & `lint`: **`5` files, `0` errors / warnings**; `vitest run`: **`1/1` files (`8/8` tests) PASS (`125 ms`)**.
- `pnpm --filter @arcward/tool-logs run typecheck` & `lint`: **`21` files, `0` errors / warnings**; `vitest run`: **`7/7` files (`62/62` tests) PASS (`204 ms`)**.
- `pnpm --filter @arcward/sim exec tsc --noEmit`, `pnpm --filter @arcward/audio exec tsc --noEmit`, `pnpm --filter @arcward/web exec tsc --noEmit`, and `pnpm --filter @arcward/web build` (`663 ms`): **PASS** (note: `pnpm turbo run typecheck lint --affected` exited `1` in this worktree solely on pre-existing uninstalled `tools/models/node_modules` and stale `packages/noise/node_modules/@arcward` workspace symlink before `@arcward/perfkit`; all `43` other workspace tasks including `web`, `sim`, `audio`, `render`, `ui`, `worldgen`, `light`, `perfkit`, `tool-logs`, and `collector` passed).
- `node tools/check/src/cli.ts`: **PASS**.
