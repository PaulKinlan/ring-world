# Keep binary media evidence out of git (forward-only guard and external hosting)

- Status: accepted
- Date: 2026-12-19
- Decided by: Paul Kinlan, 2026-12-20

## Context

`AGENTS.md` rule 3 requires a working log (`docs/log/YYYY-MM-DD-<topic>.md`) and measurements for every session, but previously set no storage boundary for screenshots and screen recordings. As a result, contributors and agents committed hundreds of `.png`, `.jpg`, and `.webm` files under `docs/log/**` (#5306).

Measured on `main` (`aa9d542f`, 2026-12-19):

- Git pack size is **410.12 MiB** (`git count-objects -vH`), up from 328.27 MiB on 2026-12-12.
- `docs/log` occupies **178 MiB** on disk (`du -sh docs/log`).
- **418 tracked binary media files** under `docs/**` total **157.07 MiB** (255 `.png`, 156 `.jpg`, 7 `.webm`).
- **28 tracked binary files > 1 MiB** live outside `assets/**` totalling **73.72 MiB** (25 inside `docs/log/**` and 3 hardware visual baselines under `tools/bench/visual/baselines/hardware/`).

Nothing in `pnpm check`, `bench`, or the runtime game reads `docs/log/**` media bytes, yet every clone, worktree, fetch, and GitHub archive downloads them permanently.

## Decision

Paul ratified **Option (a)** from [2026-12-19-no-binary-evidence-in-git.md](../questions/2026-12-19-no-binary-evidence-in-git.md) on 2026-12-20:

1. **Forward-only `pnpm check` guard (`tools/check/src/binary-evidence.ts`).**
   - Reject any new binary media file (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.mp4`, `.webm`, `.mov`) under `docs/**`.
   - Reject any new binary file larger than `1 MiB` (`1,048,576` bytes) outside `assets/**` (legitimate runtime game assets such as `.glb` and `.ktx2` remain allowed under `assets/**`).
   - Freeze all pre-existing files on `aa9d542f` in `tools/check/src/binary-evidence-allowlist.json` (418 `docs/**` media paths and 28 `> 1 MiB` binary caps). No history rewrite; frozen legacy files may stay unchanged or be removed, never grow or gain new entries.
2. **External evidence hosting (`docs/ops/evidence-hosting.md` and `tools/check/src/upload-evidence-cli.ts`).**
   - **Primary host:** Dedicated Cloudflare R2 bucket `arcward-evidence` (uploaded via `wrangler r2 object put --remote` using `node tools/check/src/upload-evidence-cli.ts --target r2`).
   - **Fallback hosts:** GitHub PR attachments (`user-attachments`, `--target pr-guide`) and GitHub Release assets (`--target github-release`) whenever R2 credentials are unavailable or ad-hoc browser upload is more convenient.
   - Contributors commit only text, measurements, and external markdown links in `docs/log/*.md` and PR bodies.
3. **`AGENTS.md` rule-3 amendment (applied).**
   - Rule 3 in `AGENTS.md` ("Log your work") is updated to state that logs under `docs/log/` are text-only, binary media under `docs/**` and new binaries `> 1 MiB` outside `assets/**` are blocked by `pnpm check` `binary-evidence`, and visual evidence is uploaded externally via `node tools/check/src/upload-evidence-cli.ts` (`arcward-evidence` R2 bucket primary, GitHub PR attachments/Releases fallback; see `docs/ops/evidence-hosting.md`).

## Consequences

- Git pack growth from review screenshots and videos stops immediately on `main` without rewriting history or disrupting existing worktrees.
- Existing 418 legacy `docs/**` media files and 3 hardware baselines remain valid on `main` until an optional follow-up migrates or prunes them forward.
- Contributor documentation (`AGENTS.md` rule 3 and `docs/ops/evidence-hosting.md`) matches the active `pnpm check` gate.
- One-time manual Cloudflare infra follow-up remains for Paul: create the remote `arcward-evidence` R2 bucket (`npx wrangler r2 bucket create arcward-evidence`) and attach its public custom domain (e.g. `https://evidence.arcward.app`) in Cloudflare R2 settings.
