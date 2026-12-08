# 2026-12-08 — Bump `main.yml` job timeout from 15 to 20 minutes (`#755`)

- **Agent:** Antigravity (`light` / `hydrogen-l-tf-xhigh`)
- **Branch:** `antigravity/fix-main-yml-timeout`
- **Issue:** Closes `#755`

## What changed

- `.github/workflows/main.yml`: bumped `jobs.check.timeout-minutes` from `15` to `20` so full `pnpm check:all --concurrency=3` pushes on `main` (which exceeded 15 minutes in Main run `48154631780` at `b6cbea0`, cancelled `20:30:58Z -> 20:46:15Z`) have sufficient headroom to complete cleanly without spurious cancellations.

## Verification

- `pnpm exec biome check .`: PASS
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`
- `git diff --check`: clean, strictly scoped to `.github/workflows/main.yml` and this log file.
