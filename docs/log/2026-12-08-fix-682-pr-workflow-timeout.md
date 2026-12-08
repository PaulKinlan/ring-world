# Log: 2026-12-08 — Raise `.github/workflows/pr.yml` Timeout to Match `main.yml` (`#682`)

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `Closes #682`

## Cause
`.github/workflows/pr.yml:14` capped the `PR checks` workflow job at `timeout-minutes: 10` whereas `.github/workflows/main.yml:12` already sets `timeout-minutes: 15`. After `#639` serialized SwiftShader browser test concurrency (`CI_BROWSER_SLOTS = 2`, `CI_BROWSER_MAX_WORKERS = 1`), clean full-workspace (`packages/core`) and multi-package (`@arcward/render` + `@arcward/tool-bench` + `@arcward/web`) PR runs exceeded 10 minutes with zero failing tests and were cancelled (`PR #604` `48141608686` at `10m 15s`, `PR #600` `48141858685` at `10m 16s`).

## Change
- `.github/workflows/pr.yml:14`: raised `timeout-minutes` from `10` to `15` to match `.github/workflows/main.yml:12`.

## Checks
- `node tools/check/src/cli.ts` — PASS
