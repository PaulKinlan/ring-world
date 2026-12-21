# Evidence hosting: keeping binary screenshots and videos out of git

Owner: `#5306`. Decision (accepted): [no binary evidence in git](../decisions/2026-12-19-no-binary-evidence-in-git.md).

## Why

Binary screenshots and videos in `docs/log/**` grow git pack size permanently: every clone, fetch, worktree, and GitHub archive downloads them even though nothing in `pnpm check`, `bench`, or the game runtime reads them.

Measured on `main` (`aa9d542f`, 2026-12-19):

- Git pack (`git count-objects -vH`): **410.12 MiB** across 79,972 objects.
- `docs/log` working-tree disk usage (`du -sh docs/log`): **178 MiB**.
- Tracked binary media under `docs/**`: **418 files (157.07 MiB)** — 255 `.png`, 156 `.jpg`, 7 `.webm`.
- Tracked binary files `> 1 MiB` outside `assets/**`: **28 files (73.72 MiB)** — 25 inside `docs/log/**` and 3 hardware visual baselines under `tools/bench/visual/baselines/hardware/`.

## What `pnpm check` enforces

`tools/check/src/binary-evidence.ts` runs as part of `pnpm check` (forward-only; no git history rewrite):

1. **No new binary media under `docs/**`.** Any new `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.mp4`, `.webm`, or `.mov` file under `docs/**` fails `pnpm check`.
2. **No new binary file `> 1 MiB` outside `assets/**`.** Legitimate runtime game assets (`.glb`, `.ktx2`, textures) belong under `assets/**`. Large plain-text files are unaffected.
3. **Frozen legacy allowlist.** Pre-existing files on `aa9d542f` are frozen in `tools/check/src/binary-evidence-allowlist.json` so they can stay unchanged or be removed, never grow or gain new siblings.

## Hosting evidence externally

Use the built-in helper CLI to prepare content-hashed uploads or copy-paste markdown snippets for `docs/log/YYYY-MM-DD-<topic>.md` and pull request bodies:

```bash
node tools/check/src/upload-evidence-cli.ts <file...> [options]
```

Run with `--dry-run` to preview object keys, exact upload commands, and markdown snippets without network calls.

### Option A: Cloudflare R2 bucket (primary, live)

The dedicated public-read R2 bucket `arcward-evidence` is provisioned and live at `https://pub-035e201dad5f449a9daf97ee66913182.r2.dev` (location `WEUR`, storage class `Standard`). Passing `--target r2` defaults to this bucket and public URL automatically; setting the environment variables below also selects `r2` as the default upload target:

```bash
export ARCWARD_EVIDENCE_R2_BUCKET=arcward-evidence
export ARCWARD_EVIDENCE_PUBLIC_URL=https://pub-035e201dad5f449a9daf97ee66913182.r2.dev
```

*(Optional later: attach a custom domain such as `evidence.arcward.app` in Cloudflare Dashboard → R2 Object Storage → `arcward-evidence` → Settings → Public access, and point `ARCWARD_EVIDENCE_PUBLIC_URL` at it.)*

Upload one or more captures and print ready-to-paste markdown (requires local `wrangler` login):

```bash
node tools/check/src/upload-evidence-cli.ts /tmp/capture.png /tmp/walk-60s.webm --target r2 --issue 5306
```

Objects are stored under `evidence/<YYYY-MM-DD>/issue-<id>/<sha8>-<filename>` with explicit MIME `Content-Type` headers via `wrangler r2 object put ... --remote`.

### Option B: GitHub PR attachments (signed-in browser)

`pr-guide` prints instructions and a placeholder, **not an upload**. Select it explicitly even if R2 is configured:

```bash
node tools/check/src/upload-evidence-cli.ts /tmp/capture.png --target pr-guide
```

1. Drag and drop the local screenshot or video into your pull request description or a PR comment on GitHub.
2. GitHub uploads it to `https://github.com/user-attachments/assets/...` without adding bytes to git.
3. Paste the generated URL into the markdown snippet printed by the helper and commit only text in `docs/log/YYYY-MM-DD-<topic>.md`.

### Option C: GitHub Release assets (durable milestone/GPU captures)

For milestone visual verification sets or large hardware captures that should be addressable by release tag:

```bash
node tools/check/src/upload-evidence-cli.ts /tmp/walk-60s.webm --target github-release --release evidence-2026-12
```

This invokes `gh release upload <tag> <file> --repo PaulKinlan/ring-world --clobber` and prints the markdown link to the release download URL.

### Fleet fallback: `401 Requires authentication` from `uploads.github.com`

The fleet GitHub integration can create a draft release without being able to upload assets (#7398). If the upload returns 401, stop: creating another draft won't grant access. `--clobber` can delete a same-name asset before the replacement uploads. Use Option A if Wrangler is already authorized, or Option B if you have a signed-in browser.

If neither is available on the lane:

1. Keep the captures outside git. Run `node tools/check/src/upload-evidence-cli.ts /tmp/capture.webp --target pr-guide` to get the filename, size and SHA-256 prefix for each capture.
2. On the draft PR, request an operator upload. Include the commit, capture command or view URL, filenames, sizes and hash prefixes. Escalate to the fleet coordinator with `[needs-operator]`, the PR number and the VM-local paths for an operator with VM access. If the operator cannot access the files, supply reproducible capture steps instead. Ask for links, not credentials.
3. The operator can upload with their own authorized Wrangler session (Option A) or attach supported files in the PR browser (Option B). For a fresh capture, record its actual hash and capture conditions. Verify the returned links open the expected evidence, then replace placeholders in the PR and text log. Keep the PR draft while required evidence is missing.

## Recommended `docs/log/*.md` evidence format

Keep logs self-contained as plain markdown with links, commit SHA, capture command/URL, and measurements:

```markdown
## Evidence

- Commit: `abc12345`
- Capture surface: local Vite `/wb/render/building.html?preset=hamlet&camera=approach&play=0`
- ![Hamlet approach view](https://evidence.arcward.app/evidence/2026-12-19/issue-5306/a1b2c3d4-hamlet-approach.png)
- [Walkthrough 60fps clip (3.42 MiB, sha256:9f8e7d6c)](https://evidence.arcward.app/evidence/2026-12-19/issue-5306/9f8e7d6c-walkthrough.webm)
```
