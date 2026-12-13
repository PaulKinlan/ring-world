# 2026-12-13 — Add `AGENTS.md` Rule 12: Minimize Third-Party Dependencies

- **Tool / Model:** `[antigravity gemini-4-neon-high]`
- **Branch:** `antigravity/docs-agents-minimize-3p-deps`
- **Owned files:** `AGENTS.md`, `docs/decisions/2026-12-13-minimize-third-party-dependencies.md`, `docs/log/2026-12-13-agents-minimize-3p-deps.md`

## What was done

1. **`AGENTS.md`:** Added **Rule 12** ("As few third-party dependencies as possible") right after Rule 11 without renumbering Rules 1–11, establishing the standing policy for zero third-party runtime dependencies, aggressively minimizing dev/build dependencies, preferring Node/Web built-ins and small audited zero-dep internal helpers, requiring explicit justification plus a dedicated `dependencies` PR respecting Rule 10 before adding any package, and actively pruning slow, redundant, or risky existing third-party deps.
2. **`docs/decisions/2026-12-13-minimize-third-party-dependencies.md`:** Recorded the accepted decision (`Status: accepted`, `Decided by: Paul Kinlan`, 2026-12-13) using `docs/decisions/0000-template.md` conventions, linking `docs/design/73-lean-zero-dep-build-and-worktree-architecture.md`, `docs/decisions/2026-12-13-lean-zero-dep-build-and-worktree-architecture.md`, and `docs/decisions/2026-12-08-dependency-minimum-age.md`. Confirmed via `docs/decisions/README.md` and `tools/check/src/decisions.ts` that no separate index table needs manual registration.

## Verification

- `env -u CI pnpm check --strict` executed on the committed head and recorded on the PR (docs-only diff; zero Chromium tests required).
- Verified `tools/check/src/decisions.ts` (`checkDecisions`) and `tools/check/src/yaml-lite.test.ts` accept the new `accepted` decision header cleanly.
- Verified zero local machine paths or secrets appear in any committed file.
