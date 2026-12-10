# 2026-12-09 — Core Options Runtime Toggle & Re-Mount Lifecycle Hardening (`#10443`)

- **Tool/model:** Antigravity (`render-trees` swarm agent)
- **Branch:** `antigravity/feat-core-options-runtime-toggle-lifecycle`
- **Issue:** `Refs #10443`

## What changed

Audited and hardened live `boot() -> stop() -> boot() -> stop()` runtime toggle lifecycles across the 5 non-overlapping living-world and exploration controllers (`apps/web/src/{ecology,fauna,weather,weather-terminator,ring-minimap}`; skipped `world-markings/` due to open PR `#3771` for `0` open-PR overlaps):

1. **`apps/web/src/ecology/boot.ts`:**
   - Guarded `setVisible()` and `toggleVisible()` with `if (stopped) return;` so post-`stop()` visibility updates are strict no-ops.
2. **`apps/web/src/fauna/guide.ts`:**
   - Guarded `setOpenDialog()`, `setExternalStatus()`, `setSeasonalContext()`, and `resetForRing()` with `if (stopped) return;` so post-`stop()` guide mutations never dirty state or emit events after teardown.
3. **`apps/web/src/weather/boot.ts`:**
   - Guarded `setVisible()`, `toggleVisible()`, `onUserGesture()`, `onKeyDown()`, and `scanBtn`/`strikeBtn` click handlers with `if (stopped) return;` so stale gestures never create `AudioContext` instances or toggle DOM after `stop()`.
4. **`apps/web/src/ring-minimap/boot.ts`:**
   - Guarded `syncOpen()` with `if (stopped) return;` and blurred any `document.activeElement` contained inside `dom.root` before `dom.remove()` on `stop()`, preventing trapped focus on detached elements across live toggles.
5. **Multi-cycle lifecycle regression tests (`boot -> stop -> boot -> stop`):**
   - Added deterministic multi-cycle re-mount, listener balance, DOM/style cleanup, and post-`stop()` no-op tests across `ecology/boot.test.ts`, `fauna/boot.test.ts`, `weather/boot.test.ts`, `weather-terminator/boot.test.ts`, and `ring-minimap/ring-minimap.test.ts`.

## Checks

Executed post-log (`0` `setTimeout`s, `0` banned tokens, `0` open-PR overlaps):
- `biome check --vcs-enabled=false`: `9/9` `.ts` files clean.
- `tsc --noEmit` (`apps/web` `tsconfig.json` & `tsconfig.node.json`): passed.
- Targeted `--repeats 25` (`5` test files): passed.
- Full `@arcward/web` node Vitest, `node --experimental-strip-types tools/check/src/cli.ts`, `pnpm --filter @arcward/tool-check test`, and `pnpm --filter @arcward/web run build`: verified post-log.
