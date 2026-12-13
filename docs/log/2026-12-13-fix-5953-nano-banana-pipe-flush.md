# 2026-12-13 — Flush >64 KiB JSON stdout over subprocess pipes in `nano-banana` CLI (`#5953`)

- **Issue:** `#5953`
- **Branch:** `antigravity/fix-5953-nano-banana-pipe-flush`
- **Owner / tool:** `[antigravity gemini-flash-next]`

## What changed

1. **`tools/models/src/nano-banana/cli.ts`:**
   - Replaced immediate synchronous `process.exit(res.code)` after `process.stdout.write` / `process.stderr.write` with a callback-awaited `writeStreamFlushed()` helper + `process.exitCode`, preventing macOS/POSIX pipe buffer truncation at `65,536` bytes (`64 KiB`) when `--json-stdin` emits large `pbr-relief` PNG payloads (`heightPngBase64`, `normalPngBase64`, `mrPngBase64`).
2. **`tools/models/src/nano-banana/nano-banana.test.ts`:**
   - Added a subprocess pipe regression test (`#5953`) spawning `node --experimental-strip-types cli.ts --json-stdin` on a `64x64` seamless relief PNG (`size: 256`), asserting `code === 0`, `stdout.length > 65_536`, valid `JSON.parse(stdout)`, and intact `normalPngBase64`/`mrPngBase64` outputs.

## Verification

- Verified `pnpm exec biome check --write`, `pnpm --filter @arcward/tool-models exec vitest run src/nano-banana/nano-banana.test.ts`, and `env -u CI pnpm check --strict` (`0` Chromium processes; `@arcward/tool-models` is pure-Node) on exact committed HEAD.
