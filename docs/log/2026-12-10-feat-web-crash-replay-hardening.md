# 2026-12-10 — Crash Replay Boot Hardening (`apps/web/src/crash-replay/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-web-crash-replay-hardening`

## What I did

Hardened the `?flags=crash-replay` runtime controller in `apps/web/src/crash-replay/boot.ts` and added dedicated unit tests in `apps/web/src/crash-replay/boot.test.ts`:

1. **Strict dev/preview hostname validation (`isDevOrPreviewHost`)**
   - Trims and lowercases `hostname`, accepts IPv6 localhost (`::1`, `[::1]`), and rejects bare `.workers.dev` or dotted `..workers.dev` hostnames as well as non-string inputs.
2. **Hotkey hygiene (`Shift+Alt+R`)**
   - Added IME composition (`isComposing || keyCode === 229`), Clean View (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, `.aw-clean`), `doc?.activeElement` editable-target, and safe `typeof ke.key === 'string'` guards.
3. **Trace size cap, pending waiter cap & lifecycle isolation**
   - Exported `MAX_CRASH_REPLAY_BYTES = 262_144` and `MAX_PENDING_EXPORTS = 16`, enforcing `Object.hasOwn` on `crashReplay` sim messages so oversized or non-string `encoded` payloads never poison `latest` or resolve invalid values, and capping concurrent pending export waiters.
   - Isolated `setCrashReplayProvider`, `obs.event`, `addEventListener`/`removeEventListener`, and `offSim` in `safeCall` so throwing host hooks never leak timers, pending promises, or `globalThis.__arcwardExportCrashReplay`.
4. **Unit tests (`apps/web/src/crash-replay/boot.test.ts`)**
   - Added unit test suite covering hostname validation, Clean View / IME / missing-key hotkey guards, trace size cap, pending cap, and throwing teardown isolation.

## Verification

- `pnpm exec biome check apps/web/src/crash-replay/`: **2 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/crash-replay/boot.test.ts src/flags/crash-replay.test.ts src/skeleton/bundle-diet.test.ts`: **3/3 files, 9/9 PASS**
- `pnpm --filter @arcward/web build`: **PASS**
