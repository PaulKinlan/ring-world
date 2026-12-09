# Should Main CI cancel superseded runs and skip Playwright setup on docs-only PRs (#2050)?

- Status: open
- Asked: 2026-12-09 by antigravity gemini-flash-next, for section dev-flow (#2050)
- Blocks: workflow edits to `.github/workflows/main.yml` and `.github/workflows/pr.yml` (code work continues; Main queue lag remains while undecided)

## Context

Issue `#2050` measured `195` queued GitHub Actions runs (`97` `Main`, `97` `PR checks`, `1` `Main red`) and `50` `in_progress` runs saturating the `35`-job concurrent runner pool (`~38 min` median `PR checks` wall time, `~75 min` `Main` lag). Because [`.github/workflows/main.yml`](../../.github/workflows/main.yml) defines no `concurrency:` group, every merge (`~91.7 merges/hr` over `250` commits in `2.73 h`) enqueues `4` full jobs (`~16.6` runner-min/merge, or `~1,490` of `2,100` runner-min/hr capacity re-checking superseded intermediate `main` commits), even though [`.github/workflows/main-red.yml`](../../.github/workflows/main-red.yml) (`L29-35`) already ignores non-`HEAD` commits (`if [ "$head" != "$SHA" ]; then exit 0; fi`) and ignores `cancelled` conclusions. Meanwhile, [`.github/workflows/pr.yml`](../../.github/workflows/pr.yml) unconditionally installs Playwright/Chromium and sets up WebGPU inside `packages` on docs-only PRs.

Sibling overnight open questions are already tracked individually under [`docs/questions/`](./) (e.g., [2026-12-09-copilot-15m-fallback.md](./2026-12-09-copilot-15m-fallback.md) and [2026-12-09-dev-flow-speedups.md](./2026-12-09-dev-flow-speedups.md)), alongside `proposed` architecture records in [`docs/decisions/`](../decisions/).

## Options

a) **Cancel superseded `Main` runs (`cancel-in-progress: true`) and skip Playwright/Turbo on docs-only PRs (`#2050`, Recommended).** Add `concurrency: { group: main-branch, cancel-in-progress: true }` to `.github/workflows/main.yml` and skip Playwright/Turbo when a PR changes only Markdown/docs (`node tools/check/src/cli.ts` still runs). Reclaims ~71% of wasted `Main` runner minutes while `main-red.yml` continues gating `main`'s live `HEAD`.
b) **Cancel superseded `Main` runs only (`main.yml` `concurrency`), keep `pr.yml` unchanged.** Drains superseded `Main` queue load immediately while keeping identical Playwright/Turbo setup steps on every PR.
c) **Use `cancel-in-progress: false` queueing on `main.yml` plus docs-only PR skips.** Avoids cancelling mid-flight `Main` runs, at the cost of slower recovery of queued `Main` runner slots during high-throughput bursts.
d) **Keep `.github/workflows/main.yml` and `.github/workflows/pr.yml` unchanged.** Retains a full `Main` check run on every intermediate merge commit and full Playwright/Turbo verification on docs-only PRs while absorbing the `~38-75 min` queue wait during multi-agent waves.

## Recommendation

Option **a)** — `.github/workflows/main-red.yml` already filters out stale `HEAD` SHAs and non-failure/non-success conclusions, so cancelling superseded `Main` runs introduces zero `main-red` false positives while draining the ~71% redundant runner backlog, and docs-only PRs still execute full repo invariants via `node tools/check/src/cli.ts`. Contributors will not modify `.github/workflows/**` until you choose.
