# Which external evidence host should be primary, and should we ratify the AGENTS.md rule-3 binary-media ban now?

- Status: answered (see ../decisions/2026-12-19-no-binary-evidence-in-git.md)
- Asked: 2026-12-19 by antigravity (binary-guard), for #5306
- Blocks: provisioning a dedicated R2 evidence bucket (if chosen) and applying the proposed AGENTS.md rule-3 text update

## Context

In `#5306`, the forward-only `binary-evidence` guard in `tools/check` now blocks new binary media under `docs/**` and new `> 1 MiB` binaries outside `assets/**`, while keeping all 418 legacy `docs/**` media files (157.07 MiB) and 28 `> 1 MiB` binaries (73.72 MiB) frozen on `aa9d542f`. The upload helper (`tools/check/src/upload-evidence-cli.ts`) supports Cloudflare R2 (`--target r2`), GitHub PR attachments (`--target pr-guide`), and GitHub Release assets (`--target github-release`); `AGENTS.md` was initially left untouched pending ratification (`docs/decisions/2026-12-19-no-binary-evidence-in-git.md`).

## Options

a) **Provision a Cloudflare R2 bucket (`arcward-evidence`) as primary host + ratify `AGENTS.md` rule-3 update now.** Create an `arcward-evidence` R2 bucket with a public HTTPS URL (e.g. `https://evidence.arcward.app`) for CLI uploads from agents and humans, keep GitHub PR attachments as zero-auth fallback, accept `docs/decisions/2026-12-19-no-binary-evidence-in-git.md`, and apply the proposed rule-3 text to `AGENTS.md`.
b) **Use GitHub PR attachments (and Release assets for large sets) as primary host + ratify `AGENTS.md` rule-3 update now.** Skip creating a new R2 bucket; contributors and agents attach media to PRs/releases and link those URLs in `docs/log/*.md`, accept the decision record, and apply the rule-3 update to `AGENTS.md`.
c) **Keep the `pnpm check` guard active, defer `AGENTS.md` and R2 provisioning.** Keep `binary-evidence` enforcing the ban with `pr-guide` / `--target github-release` available, and revisit R2 setup and `AGENTS.md` wording later.

## Recommendation

Option (a). Agents running headless without browser drag-and-drop benefit most from a direct CLI upload target (`wrangler r2 object put` to `arcward-evidence`), while humans can still drag-and-drop into PRs whenever convenient; ratifying `AGENTS.md` rule 3 aligns contributor instructions with the active `pnpm check` gate.

## Answer

Paul Kinlan ratified **Option (a)** on 2026-12-20: Cloudflare R2 bucket `arcward-evidence` as primary external evidence host (with GitHub PR attachments and Release assets as fallback), accepted [2026-12-19-no-binary-evidence-in-git.md](../decisions/2026-12-19-no-binary-evidence-in-git.md), and approved applying the `AGENTS.md` rule-3 amendment in PR `#7327`.
