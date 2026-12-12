---
id: infra-gradual-deploy-and-rollback-watchdog
title: "Post-deploy /admin/api error-rate watchdog and Cloudflare Gradual Deployments runbook"
milestone: M4
wave: 35
package: tools/logs
owns:
  - tools/logs/src/canary-watchdog.ts
  - tools/logs/src/canary-watchdog.test.ts
  - docs/ops/gradual-deploy.md
depends_on: [infra-live-edge-smoke-verifier]
critical_path: false
size: M
design: [08-performance-and-observability.md, 32-telemetry-privacy.md, 40-security-and-agent-threat-model.md]
---

## Goal

Enable fearless 30+ PR/day production velocity with automated canary anomaly detection and 1-command rollback readiness (umbrella `#5422`, Wave D). Implement a post-deploy `/admin/api` telemetry watchdog in `tools/logs/src/canary-watchdog.ts` that pairs live-edge header smoke checks with baseline-vs-canary error-rate and new-crash-fingerprint comparisons (`> 2×` error spike or new crash fingerprint -> emits a ready-to-file `main-red` issue payload and `wrangler rollback` command), and document the Cloudflare Gradual Deployments (`wrangler versions upload` + `10% -> 100%` traffic ramp) operational runbook in `docs/ops/gradual-deploy.md`.

## Consumes

- `tools/logs/src/edge-smoke.ts` (`runEdgeSmoke`, `EdgeSmokeReport` from `infra-live-edge-smoke-verifier`)
- `tools/logs/src/remote.ts` (Cloudflare Access `CF-Access-Client-Id` / `CF-Access-Client-Secret` header pattern, bounded response streaming, `REMOTE_TIMEOUT_MS`)
- `apps/collector/src/routes/admin-api.ts` (`/admin/api/summary`, `/admin/api/errors`, `/admin/api/reports?type=crash`)
- `docs/ops/cloudflare.md` and `docs/ops/admin.md`

## Produces

- `tools/logs/src/canary-watchdog.ts`:
  - `CanaryThresholds`: `{ readonly errorRateMultiplier: number; readonly minNewErrorCount: number; readonly failOnNewCrashFingerprint: boolean; readonly windowMs: number }` (defaults: `errorRateMultiplier = 2`, `minNewErrorCount = 3`, `failOnNewCrashFingerprint = true`, `windowMs = 15 * 60_000`)
  - `CanaryEvaluation`: `{ readonly verdict: 'promote' | 'hold' | 'rollback'; readonly canaryBuild: string; readonly baselineBuild: string | null; readonly edgeSmokeOk: boolean; readonly errorRateRatio: number; readonly newFingerprints: readonly string[]; readonly newCrashCount: number; readonly reasons: readonly string[]; readonly mainRedIssuePayload?: { readonly title: string; readonly labels: readonly string[]; readonly body: string }; readonly rollbackCommand?: string }`
  - `evaluateCanaryHealth(input: { canaryBuild: string; baselineBuild?: string | null; canaryErrors: readonly ErrorSnapshot[]; baselineErrors: readonly ErrorSnapshot[]; canaryCrashes: readonly CrashSnapshot[]; baselineCrashes: readonly CrashSnapshot[]; edgeSmoke: EdgeSmokeReport; thresholds?: Partial<CanaryThresholds> }): CanaryEvaluation` — pure deterministic evaluator
  - `runCanaryWatchdog(opts: { url: string; canaryBuild: string; baselineBuild?: string; env: Record<string, string | undefined>; fetcher?: typeof fetch; thresholds?: Partial<CanaryThresholds> }): Promise<CanaryEvaluation>` — executes `runEdgeSmoke` + authenticated `/admin/api/errors` and `/admin/api/reports?type=crash` fetches (never printing or embedding Access token secrets in output or payloads!) and returns `CanaryEvaluation`
  - Direct CLI entrypoint (`node tools/logs/src/canary-watchdog.ts --url <origin> --canary-build <sha> [--baseline-build <sha>] [--json]`): exits `0` on `promote`, `2` on `hold`, `1` on `rollback`
- `tools/logs/src/canary-watchdog.test.ts`:
  - Unit tests covering `promote`, `hold` (insufficient sample noise), `rollback` on `> 2×` error spike, `rollback` on brand-new crash fingerprint, `rollback` on failed `runEdgeSmoke`, Access auth failure handling, and verification that secrets never leak into `mainRedIssuePayload` or console output
- `docs/ops/gradual-deploy.md`:
  - Step-by-step operational runbook for Cloudflare Gradual Deployments (`wrangler versions upload`, `wrangler versions deploy <id>@10% <prev>@90%`, running `canary-watchdog.ts`, promoting to `100%`, or executing `wrangler rollback` + filing `main-red`), noting that switching Workers Builds' production deploy command requires Paul's Cloudflare dashboard confirmation

## Steps

1. Write unit tests first in `tools/logs/src/canary-watchdog.test.ts` covering:
   - Healthy canary (`<= 2×` baseline error rate, `0` new crash fingerprints, passing edge smoke) -> `verdict: 'promote'`.
   - Error-rate spike (`2.5×` with `>= minNewErrorCount`) -> `verdict: 'rollback'`, populates `mainRedIssuePayload` (with `main-red` label, build SHA, top fingerprints) and `rollbackCommand: 'pnpm --filter @arcward/collector exec wrangler rollback'`.
   - Brand-new crash fingerprint present only in `canaryBuild` -> `verdict: 'rollback'`.
   - Small absolute error noise (`1` transient error when baseline is `0`) -> does not false-trigger rollback unless `minNewErrorCount` is met or it is a crash report.
   - Edge smoke regression (e.g. broken COOP/COEP) -> immediate `verdict: 'rollback'`.
   - Secret hygiene test: `ARCWARD_ACCESS_CLIENT_ID` and `ARCWARD_ACCESS_CLIENT_SECRET` strings never appear in returned JSON, error messages, or `mainRedIssuePayload`.
2. Implement `tools/logs/src/canary-watchdog.ts` reusing `runEdgeSmoke` from `./edge-smoke.ts` and bounded HTTP reads.
3. Write `docs/ops/gradual-deploy.md` matching existing `docs/ops/cloudflare.md` and `docs/ops/admin.md` style.
4. Run `pnpm --filter @arcward/tool-logs test` and `pnpm check --strict`.

## Definition of done

- `evaluateCanaryHealth` and `runCanaryWatchdog` accurately distinguish `promote`, `hold`, and `rollback` verdicts across edge smoke, error-rate spikes (`> 2×`), and new crash fingerprints.
- Zero credential leakage in CLI output, JSON payloads, or `mainRedIssuePayload`.
- `docs/ops/gradual-deploy.md` documents the `10% -> 100%` gradual rollout, watchdog invocation, and rollback procedure clearly.
- `tools/logs/src/canary-watchdog.test.ts` and `pnpm check --strict` pass; work logged in `docs/log/YYYY-MM-DD-infra-gradual-deploy-and-rollback-watchdog.md`.

## Out of scope

- Auto-executing `wrangler rollback` or mutating live Cloudflare traffic weights without human/CI confirmation (the watchdog outputs the exact command and exit code).
- Modifying Cloudflare Workers Builds dashboard commands directly (requires Paul's dashboard action).
- Implementing `runEdgeSmoke` (`infra-live-edge-smoke-verifier`).
