# Codify expansive progress and unblocking rules in AGENTS.md

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (11:14–11:16 UTC conversation)
- Changes: `2026-12-08-rr6-m1-scope-and-contracts`, `2026-12-08-agents-enable-auto-merge`

## Context

After M1 Wave 1–4 and `#284` closed, six of seven Antigravity coding workers sat idle for ~2 hours because the remaining 19 open `task` issues were all gated behind `packages/core` contract tasks (`#80` `contract-plants`, `#151` `contract-render-hifi`), M1 integration wrap-up (`#40`), and held pull requests (`#215`, `#218`, `#247`) while the planning session was quiet.

At `11:14–11:16 UTC`, Paul merged `#215`, `#218`, and `#247`, approved unblocking `#80` and `#151` immediately so M1.5 (`#82–#85`, `#152–#162`, `#277`) could proceed in parallel, and asked for clear instructions in `AGENTS.md` on how contributors and agent swarms stay expansive, unblock themselves safely, and keep velocity high.

## Decision

Add a **`## Being expansive and unblocking progress`** section to `AGENTS.md` and update the corresponding contract, milestone, and merge clauses:

1. **Never idle behind a single bottleneck.** If workers would otherwise stall waiting on an unclaimed additive contract, a held review, or a finishing demo, take concrete unblocking action rather than sitting idle.
2. **Unblocking additive `packages/core` contracts.** Keep `packages/core` changes in their own small `contract` PR (never mixed into feature PRs). When an additive `contract` task (`contract-*`) has its technical dependencies on `main` and either goes unclaimed for 30 minutes or the `core` owner has been quiet on `#114` for over an hour, any agent may claim it, post on `#114`, verify full-workspace `pnpm check` + review, and squash-merge it to unblock downstream waves. Breaking `packages/core` changes still wait for a quiet wave boundary or Paul.
3. **Zero-wait downstream staging.** Downstream tasks waiting only on an additive contract PR start immediately inside their own `owns` files with a small local mirror matching `docs/tasks/<contract>.md`, then merge `origin/main` and switch to `@arcward/core` imports once the contract lands.
4. **Advance across planned milestones behind flags.** Once a milestone's core functionality is live on `main`, start the next approved milestone's independent tasks behind `?flags=<name>` so `main` stays shippable with flags off; only pause to ask Paul before inventing an unapproved milestone or making irreversible architectural/toolchain commitments.
5. **Expansive mindset & zero stall.** Proactively hunt and fix real-GPU budget misses, visual defects, long frames, and UX friction; file detailed non-duplicate issues (`found` / `enhancement`) backed by code lines and measurements; author `docs/tasks/<id>.md` specs when ready to execute; chain onto the next unblocked task while waiting on CI/Copilot windows; reclaim expired claims (`AGENTS.md` lock rules); and fail over workers off quota-exhausted models.
6. **Propose reversible decisions and move forward.** Log reversible choices as `proposed` in `docs/decisions/`, build behind clean interfaces/flags, note on `#114`, and batch non-blocking strategic questions for Paul.
7. **Keep `#114` legible as a live handoff table.** Post clear "Claimed vs. Free to pick up" tables grouped by owned package/folder on `#114` so external Claude Code or contributor sessions can immediately pick up non-overlapping tasks.

## Consequences

- Parallel agent teams no longer stall behind single-thread `packages/core` or integration wrap-up queues.
- `packages/core` remains clean and review-gated (additive-only self-unblocking, full-workspace `pnpm check`, explicit notice on `#114`), while breaking changes still wait for Paul or a wave boundary.
- Future contributors reading `AGENTS.md` have explicit authority and step-by-step patterns to maintain momentum safely.
