# 2026-12-14 — Forbid model names in commits, PRs, issues, and `docs/log/**`

- **Contributor:** `[antigravity]` (`light`)
- **Branch:** `antigravity/chore-no-model-names-guard`

## Summary

- **`AGENTS.md`:** Replaced `<tool and model>` and bracket model examples with tool/role-only attribution (`[codex]`, `[antigravity light]`, `[claude planning]`), and added an explicit rule prohibiting model names in commit messages, PR titles/bodies/comments/reviews, issue titles/bodies/comments, and `docs/log/**`.
- **`docs/log/**`:** Scrubbed historical model-name tokens across `3,040` log files while preserving tool/role attribution, preview URLs, ARM SIMD acronyms, color adjectives, and Chrome Built-in AI documentation.
- **`tools/check/src/no-model-names.ts` & `no-model-names.test.ts` & `cli.ts`:** Added and wired the `no-model-names` repository check scanning `docs/log/**/*.md` and `origin/main..HEAD` commit messages (gracefully skipping the git commit check if `origin/main` is absent).

## Verification

- Verified `0` remaining model-name hits across `docs/log/**/*.md`.
- Ran `tools/check` unit suite (`no-model-names.test.ts`, `cli.test.ts`) and exact-head `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict` (`0` Chromium launched).
