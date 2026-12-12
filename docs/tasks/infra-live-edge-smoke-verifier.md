---
id: infra-live-edge-smoke-verifier
title: "Live-edge HTTP header and static-asset smoke CLI (pnpm logs smoke)"
milestone: M4
wave: 33
package: tools/logs
owns:
  - tools/logs/src/edge-smoke.ts
  - tools/logs/src/edge-smoke.test.ts
  - tools/logs/src/args.ts
  - tools/logs/src/args.test.ts
  - tools/logs/src/cli.ts
depends_on: []
critical_path: false
size: S
design: [08-performance-and-observability.md, 32-telemetry-privacy.md, 40-security-and-agent-threat-model.md]
---

## Goal

Provide a fast, zero-browser live-edge HTTP smoke verifier (`pnpm logs smoke --url <origin>`) that validates every security, isolation, caching, dictionary, and social-unfurl invariant on any deployed preview or production origin (umbrella `#5420`, Wave B; prerequisite for Wave 35 canary watchdog). Catch misconfigured Cloudflare `_headers`, broken COOP/COEP isolation, accidental `Vary: Cookie` on `/assets/*`, missing `Use-As-Dictionary`, leaked `.map` files, or stale `/sw.js` caching in `< 3 s`.

## Consumes

- `tools/logs/src/args.ts` (`COMMANDS`, `LogsArgs`, `parseArgs`, `USAGE`, `ArgError`, `DEFAULT_REMOTE_URL`)
- `tools/logs/src/cli.ts` (CLI dispatch)
- `apps/collector/src/headers.ts` (reference header contract: COOP/COEP, CORP, `Permissions-Policy`, `Use-As-Dictionary`, `Cache-Control`, `Vary`)
- `apps/collector/src/router.ts` (reference endpoints: `/`, `/health`, `/sw.js`, `/og/home.jpg`, `/manifest.webmanifest`, `/__sourcemaps__/`, `/assets/*.map`)

## Produces

- `tools/logs/src/edge-smoke.ts`:
  - `EdgeSmokeCheckResult`: `{ readonly id: string; readonly path: string; readonly ok: boolean; readonly status: number | null; readonly detail: string }`
  - `EdgeSmokeReport`: `{ readonly origin: string; readonly ok: boolean; readonly checkedAt: string; readonly commit: string | null; readonly checks: readonly EdgeSmokeCheckResult[] }`
  - `extractBootAssetPath(html: string): string | null` — extracts a real hashed `/assets/*-*.js` entry script path from live `/` HTML so immutable & `Use-As-Dictionary` checks probe an actual deployed chunk
  - `runEdgeSmoke(opts: { url: string; fetcher?: typeof fetch; timeoutMs?: number }): Promise<EdgeSmokeReport>` verifying:
    1. `GET /`: `200`, `Cross-Origin-Opener-Policy: same-origin` (allowing `; report-to=...`), `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy` includes `compute-pressure=(self)`, `Cache-Control` includes `no-cache`.
    2. `GET /health`: `200`, valid JSON with non-empty `ok` / `env` and optional `commit`.
    3. `GET <hashed /assets/*.js>` (discovered from `/` HTML): `200`, `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy: same-origin`, `X-Content-Type-Options: nosniff`, `Cache-Control` includes `immutable`, `Use-As-Dictionary` matches `match="/assets/..."`, and `Vary` does NOT contain `Cookie` or `Sec-GPC`.
    4. `GET /og/home.jpg`: `200` (non-HTML `image/*`), `Cross-Origin-Resource-Policy: cross-origin`, `X-Content-Type-Options: nosniff`, no `Vary: Cookie`.
    5. `GET /sw.js`: `200`, JS content type, `Cache-Control` includes `no-cache`, `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy: same-origin`.
    6. `GET /assets/nonexistent.js.map` and `GET /__sourcemaps__/assets/index.js.map`: `404` (private sourcemaps never publicly exposed).
    7. `GET /` with `Sec-GPC: 1`: `Reporting-Endpoints` and `Document-Policy` omitted (privacy opt-out contract).
  - `formatEdgeSmoke(report: EdgeSmokeReport): string` — compact pass/fail table for terminal and PR comments
- `tools/logs/src/args.ts` & `tools/logs/src/cli.ts`:
  - Registers `'smoke'` in `COMMANDS`, allows `pnpm logs smoke --url <origin> [--json]` without requiring `--remote` or Cloudflare Access tokens, and exits `0` on full pass / `1` on any failed check

## Steps

1. Write unit tests first in `tools/logs/src/edge-smoke.test.ts` and extend `tools/logs/src/args.test.ts` using mocked `fetcher` responses covering:
   - Full green origin (including extracting hashed `/assets/index-Ab12Cd34.js` from `/` HTML).
   - Failure detection for each regression class: missing COOP/COEP, `Vary: Cookie` leaked onto `/assets/*`, missing `Use-As-Dictionary`, `CORP: same-origin` breaking `/og/home.jpg`, `immutable` accidentally set on `/sw.js`, `200` leaked on `.map` / `/__sourcemaps__/`, `Reporting-Endpoints` leaked under `Sec-GPC: 1`, and network timeout / non-HTTP URL rejection.
   - `parseArgs(['smoke', '--url', 'https://arcward.app', '--json'])` validation and rejection of credentialed URLs or `--follow`.
2. Implement `tools/logs/src/edge-smoke.ts` with per-request `AbortSignal.timeout` (bounded timeout, cancelling unused response bodies so connections close cleanly).
3. Wire `'smoke'` into `tools/logs/src/args.ts` and `tools/logs/src/cli.ts`.
4. Run `pnpm --filter @arcward/tool-logs test` and `pnpm check --strict`.
5. Optionally smoke-test against local `pnpm dev` or a preview URL and record the formatted output in `docs/log/YYYY-MM-DD-infra-live-edge-smoke-verifier.md`.

## Definition of done

- `pnpm logs smoke --url <origin>` (and `--json`) runs all 7 live-edge contract checks and exits non-zero on any regression.
- Zero Cloudflare credentials required; zero browser launch required (`< 3 s` runtime against a live origin).
- `tools/logs/src/edge-smoke.test.ts`, `tools/logs/src/args.test.ts`, and `pnpm check --strict` pass.
- Verification output logged in `docs/log/`.

## Out of scope

- Modifying collector headers or `_headers` generation (`infra-hosting-static-headers`).
- Post-deploy error-rate comparison and `wrangler rollback` watchdog (`infra-gradual-deploy-and-rollback-watchdog`, Wave 35).
- Admin API authentication or D1 queries.
