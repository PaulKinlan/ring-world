# Cloudflare Gradual Deployments & Watchdog Runbook (`#5452`)

This runbook covers progressive canary rollouts for `apps/collector` (`arcward` Worker) paired with the automated post-deploy watchdog (`tools/logs/src/canary-watchdog.ts` / `pnpm logs watchdog`) and 1-command rollback (`wrangler rollback`).

> **Workers Builds dashboard note:** Automatic `main` deployments currently execute `npx wrangler d1 migrations apply arcward_obs --remote && npx wrangler deploy` (`docs/ops/cloudflare.md`). Switching Cloudflare Workers Builds' production deploy command to upload and ramp gradual versions requires Paul's confirmation in the Cloudflare dashboard.

## Prerequisites

- Authenticated Wrangler session in `apps/collector` for manual version uploads / traffic shifts / rollbacks.
- Cloudflare Access service token in environment variables (`ARCWARD_ACCESS_CLIENT_ID` and `ARCWARD_ACCESS_CLIENT_SECRET`; never commit or print them — see `docs/ops/admin.md`).
- Any D1 schema migrations applied **backward-compatibly** before deploying gradual code (`apps/collector/migrations/`), because a Worker rollback never rolls back D1 migrations.

## Step 1 — Upload the new version without shifting production traffic

From `apps/collector` after `pnpm --filter @arcward/web build`:

```bash
pnpm --filter @arcward/collector exec wrangler versions upload --message "deploy <canary-sha>"
```

Record the uploaded `<canary-version-id>` and current `<stable-version-id>` (from `npx wrangler deployments list` in `apps/collector`).

## Step 2 — Shift 10% canary traffic (`10% -> 90%`)

```bash
pnpm --filter @arcward/collector exec wrangler versions deploy \
  <canary-version-id>@10% <stable-version-id>@90% \
  --yes --message "canary 10% for <canary-sha>"
```

Run an immediate live-edge check to confirm COOP/COEP/CORP, cache headers, and `/_/health`:

```bash
pnpm logs smoke --url https://arcward.app
curl -sS -o /dev/null -D - https://arcward.app/bench/phone/
```

Repeat the curl check on the version preview to target the canary directly.
Expect `200` HTML with the same nonce-free `Content-Security-Policy` as `/`,
`Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy: same-origin`
and `X-Content-Type-Options: nosniff`.

## Step 3 — Run the automated telemetry watchdog

Wait 5–15 minutes for live traffic, then run the watchdog comparing `<canary-sha>` against `<baseline-sha>`:

```bash
node --experimental-strip-types tools/logs/src/canary-watchdog.ts \
  --url https://arcward.app \
  --canary-build <canary-sha> \
  --baseline-build <baseline-sha> \
  --since 15m --json
```

(Or `pnpm logs watchdog --since 15m --baseline-sha <baseline-sha> --canary-build <canary-sha>`.)

Exit codes and actions:
- **Exit `0` (`promote`):** Edge headers pass, `0` brand-new crash fingerprints, and canary error rate is within `2×` baseline (or `< 3` new errors). Proceed to Step 4.
- **Exit `2` (`hold`):** Low-volume transient error noise (`< 3` new errors, `0` new crashes, healthy edge). Re-check after another 5–10 minutes before promoting.
- **Exit `1` (`rollback`):** Edge smoke failure, any brand-new crash fingerprint, or `> 2×` error-rate spike with `>= 3` excess errors. Execute Step 5 immediately.

## Step 4 — Promote to 100%

```bash
pnpm --filter @arcward/collector exec wrangler versions deploy \
  <canary-version-id>@100% --yes --message "promote <canary-sha>"
```

## Step 5 — Roll back & file `main-red` (when watchdog exits `1`)

1. Shift 100% traffic back to the last healthy version immediately:

   ```bash
   pnpm --filter @arcward/collector exec wrangler rollback --yes
   ```

2. Use the watchdog's `mainRedIssuePayload` JSON (which includes labels `["main-red", "bug", "found"]`, offending build SHA, edge/error diagnostics, and zero secrets) to open a `main-red` tracking issue before reverting the offending PR on `main`.
