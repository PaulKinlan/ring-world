# Keep binary media evidence out of git (forward-only guard and external hosting)

- Status: proposed
- Date: 2026-12-19
- Decided by: antigravity (binary-guard), pending Paul ([choice](../questions/2026-12-19-no-binary-evidence-in-git.md))

## Context

`AGENTS.md` rule 3 requires a working log (`docs/log/YYYY-MM-DD-<topic>.md`) and measurements for every session, but sets no storage boundary for screenshots and screen recordings. As a result, contributors and agents have committed hundreds of `.png`, `.jpg`, and `.webm` files under `docs/log/**` (#5306).

Measured on `main` (`aa9d542f`, 2026-12-19):

- Git pack size is **410.12 MiB** (`git count-objects -vH`), up from 328.27 MiB on 2026-12-12.
- `docs/log` occupies **178 MiB** on disk (`du -sh docs/log`).
- **418 tracked binary media files** under `docs/**` total **157.07 MiB** (255 `.png`, 156 `.jpg`, 7 `.webm`).
- **28 tracked binary files > 1 MiB** live outside `assets/**` totalling **73.72 MiB** (25 inside `docs/log/**` and 3 hardware visual baselines under `tools/bench/visual/baselines/hardware/`).

Nothing in `pnpm check`, `bench`, or the runtime game reads `docs/log/**` media bytes, yet every clone, worktree, fetch, and GitHub archive downloads them permanently.

## Decision

1. **Forward-only `pnpm check` guard (`tools/check/src/binary-evidence.ts`).**
   - Reject any new binary media file (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.mp4`, `.webm`, `.mov`) under `docs/**`.
   - Reject any new binary file larger than `1 MiB` (`1,048,576` bytes) outside `assets/**` (legitimate runtime game assets such as `.glb` and `.ktx2` remain allowed under `assets/**`).
   - Freeze all pre-existing files on `aa9d542f` in `tools/check/src/binary-evidence-allowlist.json` (418 `docs/**` media paths and 28 `> 1 MiB` binary caps). No history rewrite; frozen legacy files may stay unchanged or be removed, never grow or gain new entries.
2. **External evidence hosting (`docs/ops/evidence-hosting.md` and `tools/check/src/upload-evidence-cli.ts`).**
   - Contributors upload screenshots and recordings externally — to a dedicated Cloudflare R2 evidence bucket via `wrangler r2 object put` once provisioned, to GitHub PR attachments (`user-attachments`), or to GitHub Release assets — and paste only the resulting markdown links and metadata into `docs/log/*.md` and PR bodies.
3. **Proposed `AGENTS.md` rule-3 amendment (awaiting Paul's ratification).**
   - Per `AGENTS.md`, unrequested edits to `AGENTS.md` wait for Paul or the planning agent. Once Paul accepts this decision, update `AGENTS.md` rule 3 ("Everything is written down" / "What you did") to add:
     > Logs in `docs/log/` are text-only: never commit binary screenshots or videos under `docs/**` (enforced by `pnpm check` `binary-evidence`). Upload visual evidence externally via `node tools/check/src/upload-evidence-cli.ts` (`docs/ops/evidence-hosting.md`) and commit only the markdown links and measurements.

## Consequences

- Git pack growth from review screenshots and videos stops immediately on `main` without rewriting history or disrupting existing worktrees.
- Existing 418 legacy `docs/**` media files and 3 hardware baselines remain valid on `main` until an optional follow-up migrates or prunes them forward.
- `AGENTS.md` is intentionally left untouched in `#5306` until Paul picks the primary external host and ratifies the rule-3 update in [2026-12-19-no-binary-evidence-in-git.md](../questions/2026-12-19-no-binary-evidence-in-git.md).
