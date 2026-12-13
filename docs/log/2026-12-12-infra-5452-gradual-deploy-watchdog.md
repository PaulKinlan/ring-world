# Infra Wave 35 (`#5452`): Post-Deploy Canary Watchdog & Cloudflare Gradual Deployments Runbook

- **Issue:** `#5452` (`Refs #5422`)
- **Branch:** `antigravity/infra-5452-gradual-deploy-watchdog`
- **Owns:** `tools/logs/src/canary-watchdog.ts`, `tools/logs/src/canary-watchdog.test.ts`, `tools/logs/src/cli.ts`, `docs/ops/gradual-deploy.md`, `docs/log/2026-12-12-infra-5452-gradual-deploy-watchdog.md`

## Summary

1. **`tools/logs/src/canary-watchdog.ts` (`558` LOC <= `600` LOC):**
   - Implements `evaluateCanaryHealth` (pure deterministic evaluator) and `runCanaryWatchdog` (executes `verifyEdgeHeaders` from `./edge-smoke.ts` paired with authenticated `/admin/api/errors` and `/admin/api/reports?type=crash` fetches via `CF-Access-Client-Id` / `CF-Access-Client-Secret`).
   - Enforces `CanaryThresholds` (`errorRateMultiplier = 2`, `minNewErrorCount = 3`, `failOnNewCrashFingerprint = true`, `windowMs = 15 * 60_000`) returning `verdict: 'promote' | 'hold' | 'rollback'` with structured `mainRedIssuePayload` (`main-red`, `bug`, `found`) and `rollbackCommand: 'pnpm --filter @arcward/collector exec wrangler rollback'` on regression.
   - Enforces bounded body reads, redirect-to-Access rejection, control-character validation, and secret redaction across exceptions, console output, JSON output, and `mainRedIssuePayload`.
   - Provides direct CLI entrypoint (`node tools/logs/src/canary-watchdog.ts`) and `pnpm logs watchdog` dispatch in `tools/logs/src/cli.ts` returning exit `0` (`promote`), `2` (`hold` / bad args), or `1` (`rollback` / Access error).
2. **`tools/logs/src/canary-watchdog.test.ts` (`8/8` PASS):**
   - Covers healthy promotion, transient `< minNewErrorCount` hold, `> 2×` error spike rollback + `main-red` payload generation, new crash fingerprint rollback, broken edge smoke rollback, Access `401`/`403` error handling, `--since` / `--baseline-sha` / `--help` CLI parsing, and zero credential leakage across JSON/stderr/payloads.
3. **`docs/ops/gradual-deploy.md`:**
   - Documents the 5-step `wrangler versions upload` -> `10% -> 90%` canary rollout -> `pnpm logs smoke` + `canary-watchdog.ts` -> `100%` promote or `wrangler rollback` + `main-red` escalation workflow, noting that changing Workers Builds' automated production deploy command requires Paul's Cloudflare dashboard confirmation.

## Verification

- `pnpm --filter @arcward/tool-logs typecheck`: PASS
- `pnpm --filter @arcward/tool-logs lint` (`biome check .`, `30` files): PASS
- `pnpm --filter @arcward/tool-logs test`: **`11/11` test files, `94/94` tests PASS** (`4.61 s`; `canary-watchdog.test.ts` `8/8` in `644 ms`)
- `node --experimental-strip-types tools/check/src/cli.ts`: `20/20` checks PASS (`max-loc` `558 <= 600`, `dead-code` `0` unused exports)
- Final `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict` recorded on PR receipt comment.
