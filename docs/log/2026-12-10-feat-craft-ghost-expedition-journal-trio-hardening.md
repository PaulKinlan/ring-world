# 2026-12-10 — Craft Ghost, Expedition Loop & Field Journal Trio Hardening (PR #151)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Branch:** `antigravity/feat-craft-ghost-expedition-journal-trio-hardening`
- **Scope:** `apps/web/src/craft-ghost/{recorder,render-bridge,boot,recorder.test}.ts`, `apps/web/src/expedition/{state,boot,expedition.test}.ts`, `apps/web/src/journal/{store,boot,store.test,boot.test}.ts`

## What Was Fixed & Hardened

1. **`apps/web/src/craft-ghost/{recorder,render-bridge,boot}.ts`:**
   - Exported overflow-safe `wrapCraftGhostAbsS` & `safeCraftGhostDeltaS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`) wired into `GhostRecorder.record`, `sampleGhostAt`, `computeSplitLeadM`, and `synthesizeChampionGhost`.
   - Enforced `Object.hasOwn` (`ownProp`), `MAX_GHOST_RING_KEY_CHARS = 256`, and nullish/array guards across `validateGhostSample`, `importGhostJson`, `loadPbGhost`, `savePbGhost`, and `synthesizeChampionGhost` (`bigint | number` seed).
   - Fixed `takesCraftGhost` null-pass `TypeError` crash in `render-bridge.ts`; exported `CRAFT_GHOST_PORT_KEY`, `MAX_CRAFT_GHOST_RING_KEY_CHARS = 256`, & `isCraftGhostPortMessage`; enforced `ownProp` + `-0 -> 0` + isolated `obs.error`/`baseHooks`/scope/sender.
   - Exported `CRAFT_GHOST_CSS` (all 5 Clean View selectors, `max-width: calc(100dvw - 16px)`, `@media (max-width: 680px)` `min-height: 36px` before `forced-colors`, `forced-color-adjust: auto`, zero `!important`); upgraded shared `<style>` to per-document `WeakMap<Document, number>` ref-counting; added headless `!doc` dormant fallback + `safeOpts` (`0` raw `opts.` leaks); added `visibilitychange` rAF pause/resume (fixing 60 Hz idle CPU burn in hidden tabs); walked full `composedPath()` & added `body.aw-clean`/`.aw-clean` in `shouldIgnoreGhostKeyEvent`; isolated all callbacks & teardown.
2. **`apps/web/src/expedition/{state,boot}.ts`:**
   - Exported overflow-safe `wrapExpeditionAbsS` & `safeExpeditionDeltaS` wired into `recordExpeditionView`; enforced `Object.hasOwn` (`ownProp`) in `parseExpeditionState`, C1 control-char stripping in `sanitizeLabel`, and array guards in `isFinitePos`/`createExpeditionState`.
   - Exported `EXPEDITION_LOOP_CSS` eliminating `!important` (`display: none !important` -> clean specificity across all 5 Clean View selectors), switching to `100dvw`, adding `@media (max-width: 680px)` `min-height: 36px` before `forced-colors` (`forced-color-adjust: auto`, full `:hover`/`[aria-pressed]`/`:focus-visible` parity); upgraded `<style>` to per-document `WeakMap<Document, number>` ref-counting (fixing leaked `<style>` on `stop()`); hardened `shouldIgnoreExpeditionHotkey` (IME `keyCode === 229`, full `composedPath()`, `[aria-modal]`, `body.aw-clean`/`.aw-clean`); enforced `MAX_EXPEDITION_STORAGE_CHARS = 65_536`, `safeOpts` (`0` raw `opts.` leaks), `ownProp` on `detail` events, and isolated teardown.
3. **`apps/web/src/journal/{store,boot}.ts`:**
   - Exported `MAX_JOURNAL_DEBOUNCE_MS = 3_600_000`, `MAX_JOURNAL_SNAPSHOT_BYTES = 2 MiB`, `MAX_JOURNAL_RING_KEY_CHARS = 256`; clamped `debounceMs` (preventing 32-bit `setTimeout` overflow) + DOM-safe `.unref?.()`; added `safeOpts` (`0` raw `opts.` leaks), `Object.hasOwn` in `parseSnapshotText`, and settled-once `tx.onerror`/`tx.onabort`/`req.onblocked` handlers in `openIdb`/`idbGet`/`idbPut`.
   - Exported `parseSafeJournalOrigin` (restricting `opts.origin` to `http:`/`https:` without C0/DEL/C1 control chars) and overflow-safe `wrapFieldJournalAbsS` & `safeFieldJournalDeltaS` wired into `horizontalDist` & odometer; upgraded `shouldIgnoreJournalHotkey` to walk full `composedPath()` & check `body.aw-clean`/`.aw-clean`; enforced `safeOpts` (`0` raw `opts.` leaks), `ownProp` on `onAction` `detail`, and isolated `obs.event`/`ringKey`/`addEventListener`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/{craft-ghost,expedition,journal}/`: **12 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/craft-ghost/ src/expedition/ src/journal/ src/skeleton/bundle-diet.test.ts`): **6/6 files, 23/23 PASS (`942 ms`; `recordView=0.09 us/view`, budget `100 us`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules, `1.19 s`)**
