# 2026-12-14 — Sync `pnpm dev` proxy headers with Worker security headers (#5919)

**Owner:** `[antigravity gemini-flash-next (render-trees)]`
**Issue:** #5919 (`found`, `size-S`, follow-up to #5897 / `PR #5912`)
**Reference:** [docs/ops/security-headers.md](../ops/security-headers.md) · [apps/collector/src/headers.ts](../../apps/collector/src/headers.ts)

## Root Cause

`apps/web/dev/collector-proxy.ts` is in `@arcward/web` (Layer 7), which cannot import `@arcward/collector` (Layer 7) per workspace layer/import rules (`tools/check/src/layers.ts`, `tools/check/src/imports.ts`), so it maintains dev copies of the Worker security headers. After `#5912` (`PR #5912`) added the full launch `Permissions-Policy` and report-only Trusted Types policy to `apps/collector/src/headers.ts`, `applyDevSecurityHeaders` still emitted only `compute-pressure=(self)` and omitted `TRUSTED_TYPES_REPORT_ONLY`.

## Changes

- [apps/web/dev/collector-proxy.ts](../../apps/web/dev/collector-proxy.ts):
  - Exported `SPECULATION_RULES`, `GRANTED_FEATURES`, `DENIED_FEATURES`, `PERMISSIONS_POLICY`, and `TRUSTED_TYPES_REPORT_ONLY` matching `apps/collector/src/headers.ts` byte-for-byte.
  - Added `appendPermissionsPolicy` preserving any pre-existing per-feature directives without overwriting or duplicating keys, matching `apps/collector/src/headers.ts`.
  - Updated `applyDevSecurityHeaders` to emit the full `PERMISSIONS_POLICY` on all non-static/non-social responses and append `TRUSTED_TYPES_REPORT_ONLY` to `Content-Security-Policy-Report-Only` on HTML documents when telemetry is enabled (omitting it on `arcward_telemetry=off` or `Sec-GPC: 1`).
- [apps/web/dev/collector-proxy.test.ts](../../apps/web/dev/collector-proxy.test.ts):
  - Added a byte-for-byte parity test reading `apps/collector/src/headers.ts` so `GRANTED_FEATURES`, `DENIED_FEATURES`, `PERMISSIONS_POLICY`, `TRUSTED_TYPES_REPORT_ONLY`, and `SPECULATION_RULES` fail immediately if either copy drifts.
  - Verified full `Permissions-Policy`, per-feature override preservation, two-policy `Content-Security-Policy-Report-Only`, opt-out suppression of Trusted Types, and asset exclusions.
- [apps/web/dev/serve.test.ts](../../apps/web/dev/serve.test.ts):
  - Verified live `pnpm dev` Vite server responses on `/` and `/r/amber-hollow/tavu-mirel?t=0.5` include `PERMISSIONS_POLICY` and both `Content-Security-Policy-Report-Only` policies (`TRUSTED_TYPES_REPORT_ONLY`).
- [docs/ops/security-headers.md](../ops/security-headers.md): updated the "Dev server" section cleanly.

## Checks

- Targeted Vite/proxy unit & live `pnpm dev` server tests (`collector-proxy.test.ts`, `serve.test.ts`): recorded on PR.
- Full off-GPU strict workspace check (`pnpm check --strict --browser=none`, `0` Chromium): recorded on PR.
