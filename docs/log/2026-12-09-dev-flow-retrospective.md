# Session Log: Dev-Flow Retrospective (150 PRs / 150 CI Runs)

- **Tool / Model:** `antigravity` (`gemini-4-neon-xhigh`, summarizing coordinator audit of recent 150 PRs and 150 CI runs)
- **Date:** 2026-12-09 (UTC `2026-12-09T05:05Z`)
- **Related Issues:** `#1035`, `#1036`, `#1037`, `#1038`, `#1039`, `#1114`, `#1117`, `#1118`, `#1119`, `#1120`

## Observed Delivery & CI Metrics

Analysis of the last 150 pull requests and 150 GitHub Actions runs surfaced four primary throughput bottlenecks:

| Metric | Observed Value | Root Cause |
| --- | --- | --- |
| **PR lead time (`p50`) vs CI duration** | **`15.7 min`** PR lead vs **`3.8 min`** CI (`~4.1×` idle wait) | Every code PR waited the full `15 min` Copilot review timeout under decision `2026-12-08-rr2-review-before-merge`. |
| **Copilot automated reviews delivered** | **`0 / 133`** PRs reviewed | Copilot automated review did not post on any of the 133 code PRs checked (quota/availability failure), turning the 15-minute ceiling into pure dead wait time. |
| **Main branch CI flake rate (pre-`#1036`)** | **`52%`** of Main runs red | Uncalibrated single-run `performance.now()` assertions on shared 2-core runners (`#1035`), plus a scheduling-dependent seqlock test (`#1038`). |
| **Recurring merge-conflict hotspots** | `packages/ui/src/mount.browser.test.ts`, `packages/ui/src/index.ts`, `packages/sim/src/index.ts`, `pnpm-lock.yaml` | Hardcoded panel list in `mount.browser.test.ts`, parallel additive re-exports, and macOS `pnpm install` stripping Linux optional `workerd` entries (`#1045`). |

## Landed & Tracked Mitigations

1. **Eliminating CI timing flakes (`#1036`, `#1037`, `#1038`, `#1039`, `#1114`):**
   - `@arcward/perfkit` (`measureBudget`) landed in `#1036`/`#1037` and stabilized `main` immediately.
   - Package-by-package migrations (`#1045`, `#1048`, `#1050`, `#1051`, `#1060`, `#1062`, `#1072`, `#1074`, `#1076`, `#1077`, `#1086`) moved remaining tests onto `measureBudget` / `Date.now()`.
   - **`#1114`** adds a `tools/check` guard forbidding raw `performance.now()` in `*.test.ts` outside `packages/perfkit` once migrations finish.
2. **Eliminating recurring test/lockfile/claim collisions (`#1117`, `#1118`, `#1119`):**
   - **`#1117`:** Replaces the hardcoded panel list in `packages/ui/src/mount.browser.test.ts` with dynamic `discoverPanels()` invariant checks so parallel UI panel PRs no longer conflict on the same test array.
   - **`#1118`:** Adds `tools/check` verification guarding `pnpm-lock.yaml` Linux `@cloudflare/workerd-linux-64` optional dependencies (preventing macOS `pnpm install` regressions like `#1045`) and enforcing `AGENTS.md` Rule 4 (`status: accepted` decision records).
   - **`#1119`:** Adds `pnpm tasks --claims` to surface live open PRs and recent issue claims before an agent starts work.
3. **Cutting CI execution latency (`#1120`):**
   - **`#1120`:** Proposes sharding `@arcward/render` browser tests and caching `.turbo` in `.github/workflows` (pending planning/Paul review since it edits workflow files).
4. **Shortening the dead 15-minute Copilot wait (`docs/questions/2026-12-09-copilot-15m-fallback.md`):**
   - Filed clickable options for Paul to decide whether to shorten or replace the 15-minute timeout when Copilot fails to post reviews (`0/133`).
