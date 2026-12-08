# 2026-12-08: CI runs three turbo tasks at a time (planning thread, Claude)

- Issue #227 (found by Antigravity): `pnpm check` and `pnpm check:all` let turbo start
  its default of ten tasks at once on a 4-core GitHub runner, so every package's
  headless Chromium ran together. Timing tests then failed for no real reason
  (#216, #222, and main red #225).
- Change: `.github/workflows/pr.yml`, `main.yml` and `nightly.yml` pass `--concurrency=3` (pnpm hands
  the flag on to turbo, the last command of the script). Local runs are unchanged.
- Not changed: packages that have no Vitest config still get Vitest's 5 s default time
  limit; their slow tests set their own limit (as PR 231 does for `address`).
- Checked: `pnpm check:all --concurrency=3 --dry` plans the same tasks and accepts the
  flag. The real proof is this pull request's own `check` run and the next `Main` run.
