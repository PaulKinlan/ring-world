# 2026-12-12 · Infra Wave 33 Task #6: Live Edge Header & Health Smoke Verifier (`pnpm logs smoke`, `Refs #5420`)

**Agent:** `@render-trees`  
**Branch:** `antigravity/infra-5420-live-edge-smoke`  
**Issue:** `Refs #5420`

## Summary

Added an offline-testable live edge header and health verifier (`verifyEdgeHeaders` + `pnpm logs smoke`) in `@arcward/tool-logs`:

1. **`tools/logs/src/edge-smoke.ts`:**
   - `validateEdgeOrigin` / `parseSmokeArgs`: enforces strict `http:`/`https:` origin URLs (no credentials, paths, query strings, fragments, or control characters; defaults to `https://arcward.app`, supports `--url`, `--json`, `--allow-report-only`, `--timeout`, and `ARCWARD_EDGE_URL`).
   - `verifyEdgeHeaders(origin, opts?)` with injectable `fetch`, bounded HTML (`2 MiB`) / health JSON (`256 KiB`) readers, `AbortController` timeouts, `redirect: 'manual'`, zero auth/cookie headers, and credential redaction:
     - **`/` (HTML):** asserts `200`, `Cross-Origin-Opener-Policy: same-origin` (`-Report-Only` only when `--allow-report-only`), `Cross-Origin-Embedder-Policy: require-corp`, `Permissions-Policy` containing `compute-pressure=(self)`, extracts deduplicated hashed `/assets/*-<hash>.js` `<link rel="modulepreload">` URLs, and records optional `Link` Early Hints targets.
     - **`/assets/*-<hash>.js` (extracted):** asserts `200`, `COEP: require-corp`, `Cross-Origin-Resource-Policy: same-origin`, `X-Content-Type-Options: nosniff`, `immutable` `Cache-Control`, zero `Cookie`/`*` in `Vary`, and RFC 9842 `Use-As-Dictionary` (`match=`).
     - **`/og/home.jpg`:** asserts `200`, `Cross-Origin-Resource-Policy: cross-origin`, `immutable` `Cache-Control`, zero `Cookie`/`*` in `Vary`.
     - **`/sw.js`:** asserts `200`, `Cache-Control` includes `no-cache` and never `immutable`, `COEP: require-corp`, `Cross-Origin-Resource-Policy: same-origin`.
     - **`/_/health`:** asserts `200` JSON object with `ok === true` and non-empty string `env`.
   - `runEdgeSmokeCli`: exits `0` on full pass, `1` on smoke failure, `2` on invalid CLI arguments.
2. **`tools/logs/src/cli.ts`:** dispatches `pnpm logs smoke [...]` cleanly (including pnpm's leading `--`) and documents `smoke` in `pnpm logs --help`.
3. **`tools/logs/src/edge-smoke.test.ts`:** comprehensive offline Vitest suite covering URL/CLI validation, HTML & `Link` header extraction, full pass, `-Report-Only` strict/relaxed modes, all header/body regression modes, `Vary: Cookie` leaks, immutable `/sw.js`, timeouts, credential redaction, and CLI exit codes.

## Checks

- `pnpm --filter @arcward/tool-logs typecheck`: **PASS** (`0` errors).
- `pnpm --filter @arcward/tool-logs lint` (`biome check .`): **PASS** (`28` files checked, `0` issues).
- `pnpm --filter @arcward/tool-logs test`: **`10/10` files (`86/86` tests) passed in `1.03 s`** (`src/edge-smoke.test.ts`: `9/9` offline deterministic mock-`fetch` tests in `53 ms`).
- `pnpm -s logs smoke --help`: **PASS** (exit `0`, prints `SMOKE_USAGE`).
- Full uncached strict workspace check (`TURBO_FORCE=true pnpm check --strict`, `0` `[chromium-slot]` required) recorded in the PR receipt comment on the exact final commit SHA before marking `ready`.
