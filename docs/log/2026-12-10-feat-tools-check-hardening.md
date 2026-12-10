# 2026-12-10 — Harden `tools/check` Workspace, Front Matter, Lockfile, Claims, Models & WASM Gates (#121)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-tools-check-hardening`

## Summary

Hardened nine core static-gate modules in `tools/check/src/` against malformed inputs, prototype-chain property collisions, CRLF line endings, glob backtracking, broken symlinks, and overflowing WASM varuint32 encodings while preserving `17/17 PASS` across the live repository with zero false positives:

1. **`tools/check/src/workspace.ts`:** wrapped `JSON.parse` with explicit `<pkg>/package.json: invalid JSON` context, validated root object + `isRecord` guards on `dependencies`, `devDependencies`, `arcward`, and `exports`, used `Object.hasOwn` for `exports['.']` and `exportConditions.default`, and defaulted missing/non-string `name` to `''` so `checkLayers` reports the error cleanly instead of crashing `sort()`.
2. **`tools/check/src/layers.ts`:** enforced `Number.isInteger(p.layer) && p.layer >= 0` (rejecting `NaN`, `Infinity`, negative, and fractional layer numbers) and used `Object.hasOwn` on `p.exportConditions.default` and `p.exportConditions.workerd`.
3. **`tools/check/src/tasks.ts`:** supported CRLF (`\r?\n`) front matter delimiters (matching `decisions.ts`), read all front matter fields via `Object.hasOwn` (`ownField`) to prevent prototype leaks (including `status`), and rejected whitespace-only `title`/`milestone`/`package` and non-string/blank `owns` entries.
4. **`tools/check/src/lockfile.ts`:** replaced all `in` operator lookups across `optDeps`, `packages`, `snapshots`, and `section` with `Object.hasOwn(...)`.
5. **`tools/check/src/decisions.ts`:** matched closing YAML front matter `---` strictly at line boundaries (`/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/`, preventing truncation on inline `---` text and handling CRLF cleanly) and read front-matter fields via `Object.hasOwn`.
6. **`tools/check/src/claims.ts`:** collapsed repeated `*`/`**` runs and adjacent `/**/**/` segments in `pathMatchesPattern` to prevent ReDoS backtracking; hardened `analyzeClaims` against non-finite `nowMs` (`NaN`), negative/non-finite `lockWindowMs`, and malformed `prs`/`issues`/`labels`/`assignees`; guarded `summarizePrScopes` against non-array `files` and non-positive `maxScopes`; validated `limit` and added contextual JSON/array validation in `fetchLiveGitHubState`.
7. **`tools/check/src/models.ts`:** replaced `statSync` in `walkGlbDirs` with `readdirSync(..., { withFileTypes: true })` (skipping symlinks safely so broken symlinks cannot crash `checkModels`); added `Object.hasOwn` guards on forbidden glTF sections and `manifest.json` entries; required non-negative integer `POSITION` and `indices` accessor indices within `accessors.length`; sanitized non-finite `min`/`max` coordinates in `inspectRuntimeGlb`.
8. **`tools/check/src/wasm-budget.ts`:** guarded `LEGACY_ALLOWED_WASM_IMPORTS[rel]` with `Object.hasOwn`, rejected overflowing 5th-byte varuint32 encodings (`shift === 28 && (byte & 0xf0) !== 0`) in `readVarUint`, and guarded `sectionEnd < sectionStart || sectionEnd > bytes.byteLength`.
9. **`tools/check/src/pr-quality-guards.ts`:** guarded `LEGACY_CLOUD_OFFSET_COLLISIONS` lookup with `Object.hasOwn(legacyOffsets, offset)`.

## Verification

- `./node_modules/.bin/biome check tools/check/src/`: **36 files, 0 issues**
- `./node_modules/.bin/tsc -p tools/check/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS** (zero false positives on live repo)
- `./node_modules/.bin/vitest run --root tools/check`: **10/10 files, 70/70 tests PASS (`4.39 s`)**
