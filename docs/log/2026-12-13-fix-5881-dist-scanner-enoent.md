# 2026-12-13 — Fix transient ENOENT race in dist-scanner (#5881)

- **Issue:** #5881
- **Branch:** `antigravity/fix-5881-dist-scanner-enoent`
- **Owner / tool:** `[antigravity gemini-flash-next]`

## What changed

- Updated `collectJsFiles` and `scanBuiltDistWasmDuplication` in `tools/bench/src/auto-research/dist-scanner.ts`:
  - Removed the `existsSync(assetsDir)` TOCTOU check and handled `ENOENT` in `collectJsFiles` (`readdirSync`) directly, returning an unavailable report when `dist/assets` is missing or vanishes before enumeration, while ignoring vanished subdirectories.
  - Caught transient `ENOENT` when calling `readFileSync` on enumerated `.js` / `.mjs` chunks (for instance when `@arcward/web#build` clears or replaces hashed chunks concurrently during `pnpm check --strict`), incrementing `totalJsChunks` only for chunks actually read and returning `{ available: false }` if all enumerated chunks disappeared mid-scan.
  - Rethrows all non-`ENOENT` filesystem errors cleanly and added an optional `opts.fs` seam for deterministic unit testing.
- Added unit tests in `tools/bench/src/auto-research/dist-scanner.test.ts` covering partial `ENOENT` chunk disappearance, full `dist/assets` vanishing on `readdirSync` / `readFileSync`, nested subdirectory `ENOENT`, and non-`ENOENT` error propagation (`EACCES`).

## Verification

- `pnpm --filter @arcward/tool-bench exec vitest run src/auto-research/dist-scanner.test.ts`: `6/6` passed (`15 ms` tests, `160 ms` total).
- `env -u CI pnpm check --strict --browser=none`: passed across repo checks (`22/22`), `@arcward/tool-bench:lint` (`119` files), `@arcward/tool-bench:typecheck`, and `@arcward/tool-bench:test:node` (`20/20` files, `120/120` tests in `5.29 s`).
