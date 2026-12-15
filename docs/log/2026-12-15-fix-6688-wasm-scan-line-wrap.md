# 2026-12-15 — Fix `main-red` `#6688`: 96-column wrapped `bytes.ts` tail matching in `repo-wasm-scan.ts`

- **Author:** `[antigravity light]`
- **Issue:** `#6688` (`main-red`, `found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-6688-wasm-scan-line-wrap`
- **Base commit:** `2593323d3` (`origin/main`)

## Root cause

`tools/bench/src/auto-research/repo-wasm-scan.ts` matched each `.wasm` binary to its sibling `bytes*.ts` file via `info.text.includes(sigHead) && info.text.includes(sigTail)` on raw TypeScript source text, where `sigTail = fullB64.slice(-24)`.

Commit `2593323d3` (`#6682`, `#6522` fauna slope grounding) grew `packages/render/src/fauna/wasm/batch-kernel.wasm` from `1,631 B` to `2,451 B` (`base64.length = 3,268`, `3268 % 96 = 4 < 24`). Its 96-column wrapped `bytes.ts` ends with `'...' +\n  'IC0L'`, splitting the 24-character `sigTail` across `' +\n  '` and causing `src/auto-research/lifecycle.test.ts:286` (`bytesTsPath !== null`) to fail on `origin/main@2593323d3`.

## Fix

1. **`tools/bench/src/auto-research/repo-wasm-scan.ts`:** Precompute `joined = text.replace(/['"`]\s*\+\s*['"`]/g, '')` per `bytes*.ts` file (collapsing JS string-literal concatenations without touching `+` inside base64 payloads) and match `sigHead`/`sigTail` against `info.joined` while keeping raw `info.text` for `profileJsModuleLifecycle`.
2. **`tools/bench/src/auto-research/lifecycle.test.ts`:** Added a synthetic regression test building a valid 75-byte WASM module (`base64.length = 100`, `100 % 96 = 4`) containing `+` characters inside its final 24-character tail and wrapped at 96 columns with `' +\n  '`, asserting `bytesTsPath === 'packages/core/src/wrapped/bytes.ts'` and `jsPairedCost?.compileOk === true`.

## Verification

- `pnpm exec biome check tools/bench/src/auto-research/repo-wasm-scan.ts tools/bench/src/auto-research/lifecycle.test.ts` — 2 files, 0 warnings/errors
- `pnpm --filter @arcward/tool-bench exec vitest run src/auto-research/lifecycle.test.ts` — **10/10 PASS** (3.34 s)
- Stage-1 off-GPU `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` — **`pnpm check passed on 95360b4ce in 11 s`** (`24/24` repo checks in 4.0 s, `3/3` affected Turbo tasks, `@arcward/tool-bench:test:node` 29/29 files / 180/180 tests PASS)
- Stage-2 full `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict` (including `@arcward/tool-bench:test:browser` on real Metal 3) — executed on the final commit; exact-head `pnpm check passed on <sha>` receipt posted on `PR #6690`.
