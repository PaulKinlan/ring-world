# 2026-12-15 — Strip whole-line WGSL comments and blank lines at build time (`#6534`)

- **Issue:** `#6534` (`Refs #5374`, `found,perf,size-S`)
- **Role:** `[antigravity m4-bundle]`
- **Branch:** `antigravity/perf-6534-wgsl-strip`

## What changed

- `apps/web/dev/wgsl-strip.ts` (new): a build-only Vite plugin (`arcward-wgsl-strip`,
  `enforce: 'pre'`) that loads every `*.wgsl?raw` module itself and does two things:
  1. **Strips whole-line `//` comments and blank lines.** Every other line is kept
     byte-identical (no trailing-comment removal, no whitespace folding, no renaming), so
     WGSL semantics cannot change. Lines starting with `// @` are kept (they are anchor
     markers such as `// @rock-lit-begin`), and any line containing `/*` or `*/` is kept so
     block comments are never cut in half.
  2. **Emits `export default String("…")` instead of a bare string literal.** Rolldown's
     default `inlineConst` mode inlines a module-level string constant into every use
     site; each `if (!terrainWgsl.includes(ANCHOR)) throw` check was getting its own copy
     of the shader. `terrain.wgsl` appeared 6× in `default-passes`. A `String(...)` call
     is not a constant, so each shader is emitted once. (A `let` binding did not help.)
- `apps/web/vite.config.ts`: `wgslStrip()` runs first in the build plugin list and in
  `worker.plugins` for builds, because worker bundles have their own plugin pipeline. Dev
  (`serve`) is unchanged, so local shader edits and line numbers in errors stay as authored.
- `apps/web/dev/wgsl-strip.test.ts` (new, 9 tests, ~3 s): unit tests for the strip and
  keep rules, CRLF, raw-id matching, the emitted module (evaluated), the config wiring
  (build and worker include it, serve does not), and the anchor-parity guard below.

### Files shipped verbatim (`UNSTRIPPED_WGSL_FILES`)

Some TS code splices shaders using multi-line block anchors that themselves contain
comment or blank lines. Stripping the shader would break the match, so these files are
loaded verbatim (still with the `String()` wrapper):

| File | Anchor that needs comments/blank lines |
| --- | --- |
| `packages/render/src/terrain/terrain.wgsl` | `TERRAIN_LAND_SPEC_ANCHOR` in `terrain/shader-compose.ts` includes comment lines; `TERRAIN_TAIL_ANCHOR` is a prefix of a comment line |
| `packages/render/src/groundcover/scatter.wgsl` | the array-joined clump block in `groundcover/hiz-cull.ts` contains blank lines |
| `packages/render/src/vegetation-look/foliage.wgsl` | the blocks in `vegetation-look/foliage.ts` include comment lines |

That leaves roughly 10 KiB gz of strip savings unused. Follow-up: make those anchors
ignore comments, then remove the files from the list.

### Anchor-parity guard

Scanning the TS for literal anchors statically was too noisy, so the guard records what
the code actually does at runtime:

- It patches the `String.prototype` search and splice methods (`replace`, `replaceAll`,
  `indexOf`, `lastIndexOf`, `includes`, `split`, `startsWith`, `endsWith`, `match`,
  `matchAll`, `search`) to record every needle used on a WGSL-looking haystack.
- It imports the WGSL-related render modules (via `import.meta.glob`) and calls their
  exported shader builders with a few argument variants.
- It initializes every pass from `discoverLazyPasses` on a fake device twice: once on a
  great ring with `shader-f16`, and once on an Island Three cylinder without it.
- A needle fails if it overlaps a span the strip would remove, or if it matches a
  different number of times after stripping (global semantics for global needles).
  Needles are linked to source files by distinctive code lines.

The guard asserts there are no violations under the real configuration. It also checks it
can detect a break: if every file were stripped, each unstripped file must produce a
violation. One run saw 343 shader modules and 97 distinct needles, including the terrain
clipmap anchors, the land-spec block and the clump block.

**Limitation:** the guard only sees anchors on code paths it reaches. A splice that only
runs on real hardware or behind an untested flag combination would not be recorded. The
visual references in `tools/bench` build with `configFile: false`, so they do not exercise
this plugin either.

## Measurements

How: `pnpm --filter @arcward/web build` on base `20b60d74a`, once with the plugin and once
without (`vite.config.ts` stashed), then `gzip -9` on each emitted chunk.

| Chunk | Without (KiB gz) | With (KiB gz) | Change |
| --- | ---: | ---: | ---: |
| `default-passes` (Frame 1) | 277.4 | 172.0 | −105.4 (−38.0%; raw 966.9 → 618.7 KiB) |
| `render-shared` | 174.6 | 153.8 | −20.8 |
| `stage2-hifi-passes` | 214.6 | 195.4 | −19.2 |
| `stage2-world-passes` | 173.7 | 154.4 | −19.3 |
| `render-stage2-shared` | 49.1 | 46.5 | −2.6 |
| All 824 JS chunks | 8157.8 | 7867.6 | −290.2 (−3.6%; raw −750.6 KiB) |

Most of the `default-passes` saving comes from removing the inlined shader copies.

Some duplication remains (`ssr`, `terrain-material` ×2, `sky-riders` ×5, and others). It
comes from anchor literals on the TS side, not from raw-module inlining. Left for a
follow-up.

`tools/check/src/ratchets/bundle-budget.ts` is **not** changed here. The coordinator will
tighten the `default-passes` budget after this PR and `#6530` have both landed.

## Checks

- `vitest run --project node dev/wgsl-strip.test.ts vite.config.test.ts`: 17/17 pass.
- `tsc --noEmit` on `apps/web/tsconfig.node.json` and `tsconfig.json`: clean.
- `biome check`: clean.
- Stage 1 `pnpm check --strict --browser=none`: see the receipt on the pull request.

## Status

Ready for Stage 1. Chromium checks wait for a slot.
