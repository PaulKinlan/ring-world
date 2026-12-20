# 2026-12-19 — Issue #5306: Forward-only binary evidence guard, upload helper, and decision record

- Tool: `[antigravity binary-guard]`
- Issue: `#5306`
- Branch: `antigravity/fix-5306-binary-evidence-guard`
- Base commit: `aa9d542f` (`origin/main`)

## Audit of tracked binary/media files on `main` (`aa9d542f`)

- Git pack (`git count-objects -vH`): **410.12 MiB** (79,972 objects in 3 packs; up from 328.27 MiB on 2026-12-12).
- `docs/log/` working tree (`du -sh docs/log`): **178 MiB**.
- Total tracked files (`git ls-files`): **13,803**.
- Tracked binary media under `docs/**` (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.mp4`, `.webm`, `.mov`): **418 files** totalling **157.07 MiB** (255 `.png`, 156 `.jpg`, 7 `.webm`).
- Tracked binary files `> 1 MiB` (`1,048,576` bytes) outside `assets/**`: **28 files** totalling **73.72 MiB**:
  - 25 inside `docs/log/**` (largest: `docs/log/gpu/2026-12-08-render-taa/walk-split-60.webm`, 7.68 MiB).
  - 3 hardware visual baselines under `tools/bench/visual/baselines/hardware/` (`ref-into-the-ground.png` 2.39 MiB, `ref-high-day.png` 2.27 MiB, `ref-under-the-plate.png` 2.02 MiB).
- Tracked files `> 1 MiB` inside `assets/**`: **18 files** (all `.ktx2`; `assets/**` also contains 158 `.glb` game models, all allowed).
- Tracked plain-text files `> 1 MiB` outside `assets/**`: **0**.

## Changes made

1. **Forward-only binary media guard (`tools/check/src/binary-evidence.ts`, `tools/check/src/binary-evidence-allowlist.json`, wired into `tools/check/src/cli.ts`):**
   - Rejects any new binary media file (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.mp4`, `.webm`, `.mov`) under `docs/**` outside the frozen legacy allowlist (418 entries from `aa9d542f`).
   - Rejects any new binary file `> 1 MiB` outside `assets/**` (detected via known binary extensions plus 8 KiB NUL-byte sniffing) outside the frozen legacy allowlist (28 entries with exact byte caps). Legitimate runtime game assets (`.glb`, `.ktx2`, etc.) remain allowed under `assets/**`, and plain-text files are unaffected.
   - Blocks size growth on frozen legacy allowlisted binaries so the allowlist can only stay flat or shrink.
   - Emits actionable error messages pointing to `node tools/check/src/upload-evidence-cli.ts` and `docs/ops/evidence-hosting.md`.
   - Unit tests in `tools/check/src/binary-evidence.test.ts` (6 tests covering live repo, allowlist hygiene, new `docs/**` media rejection, new `> 1 MiB` binary rejection, `assets/*.glb` + large text allowance, frozen legacy cap enforcement, and `.gitignore`-aware git scanning).
2. **Evidence upload helper (`tools/check/src/upload-evidence.ts`, `tools/check/src/upload-evidence-cli.ts`) + ops guide (`docs/ops/evidence-hosting.md`):**
   - Zero-new-dependency CLI supporting Cloudflare R2 (`wrangler r2 object put --remote` with content-hashed keys and MIME detection), GitHub Release assets (`gh release upload`), and zero-setup GitHub PR attachment guidance (`--target pr-guide`).
   - Always executes external CLIs with `shell: false` and validates option values against flag/path injection.
   - Supports `--dry-run` and `--json` for safe testing and automation.
   - Unit tests in `tools/check/src/upload-evidence.test.ts` (4 tests covering R2 dry-run + live runner execution, GitHub Release dry-run + PR-guide fallback, security input validation, and end-to-end CLI `--dry-run --json`).
3. **Accepted decision record, answered question, and `AGENTS.md` rule-3 update (Paul ratified Option (a), 2026-12-20):**
   - `docs/decisions/2026-12-19-no-binary-evidence-in-git.md` (`- Status: accepted`, `- Decided by: Paul Kinlan, 2026-12-20`): `arcward-evidence` R2 bucket as primary external host, GitHub PR attachments/Releases as fallback, forward-only guard, and `AGENTS.md` rule-3 amendment.
   - `docs/questions/2026-12-19-no-binary-evidence-in-git.md` (`- Status: answered (see ../decisions/2026-12-19-no-binary-evidence-in-git.md)`).
   - `AGENTS.md` rule 3 ("Log your work"): minimal surgical update referencing decision `2026-12-19-no-binary-evidence-in-git`, `pnpm check` `binary-evidence`, `node tools/check/src/upload-evidence-cli.ts`, and `docs/ops/evidence-hosting.md`.
   - Remaining one-time manual infra step completed (2026-12-20): `arcward-evidence` R2 bucket created (location `WEUR`, storage class `Standard`) with public `r2.dev` access enabled at `https://pub-035e201dad5f449a9daf97ee66913182.r2.dev` (custom domain `evidence.arcward.app` remains optional later).
   - Default R2 bucket/URL constants added to `tools/check/src/upload-evidence.ts` when `--target r2` is passed without explicit overrides; `ARCWARD_EVIDENCE_R2_BUCKET` / `ARCWARD_EVIDENCE_PUBLIC_URL` continue to drive automatic `r2` target selection and override defaults.
   - Live end-to-end smoke test (2026-12-20T00:32:14Z): ran `upload-evidence-cli.ts` with `ARCWARD_EVIDENCE_R2_BUCKET=arcward-evidence` and `ARCWARD_EVIDENCE_PUBLIC_URL=https://pub-035e201dad5f449a9daf97ee66913182.r2.dev` (no `--target`, `--bucket`, or `--public-url` flags) on a 68-byte 1x1 PNG (`sha256:63ef318d`), confirmed `uploaded: true`, `curl -fsSI` returned `HTTP/1.1 200 OK` with `Content-Type: image/png` and `Content-Length: 68`, then deleted the object and confirmed `object_count: 0` (`0 B`).

## Verification

- `node tools/check/src/cli.ts --skip-bundle-budget`: passed all repo checks including `binary-evidence`, `decisions`, `no-model-names`, `ratchets`.
- `pnpm --filter @arcward/tool-check run typecheck`: passed.
- `pnpm --filter @arcward/tool-check run lint`: passed (0 errors, 0 warnings).
- `pnpm --filter @arcward/tool-check run test:node src/binary-evidence.test.ts src/upload-evidence.test.ts src/cli.test.ts`: 3 files, 13 tests passed (3.31s).
- Full `pnpm check` run recorded on the final commit in the pull request.
- 2026-12-20 follow-up: merged `origin/main` (`cf36edf29`, including `#7332` clearing `main-red` `#7330`), added R2 env-var & default unit test coverage in `tools/check/src/upload-evidence.test.ts`, and completed the live R2 smoke test above.
