# 2026-12-10 — M4 AI Agent Explorer v5 (`?flags=agent-explorer`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-agent-explorer-v5`
- **Scope:** Strictly inside `apps/web/src/agent-explorer/**` (`signals.ts`, `types.ts`, `personas.ts`, `engine.ts`, `boot.ts`, `agent-explorer.test.ts`, `agent-explorer-v3.browser.test.ts`) + this log. Zero edits to `apps/web/src/flags/agent-explorer.ts`, `packages/core`, or `pnpm-lock.yaml`; zero new floating HUD pills; cold-boot-diet safe.

## What Changed
1. **O'Neill Option B Even `6`/Odd `3` (`3L+3W`) Glass-Strip & Airborne Ceiling (`<= 0.85 * R`) Hardening (`personas.ts`, `engine.ts`, `boot.ts`):**
   - Exported `clampAirborneCylinderAltitude(altitudeM, spec)` clamping airborne companions and solo Jump/Ride-Along camera teleports strictly to `<= 0.85 * R` inside closed O'Neill cylinders across both `spawn()` and every `step()` tick.
   - Hardened `normalizeOptionBStripCount()` to default `oneill-banded-v1` cleanly to `3L+3W` (`6` strips) when `bands` is omitted, while keeping walking AI companions strictly on solid Land Strips.
2. **Live M3/M4/M5 Cross-Feature Awareness (`signals.ts`, `engine.ts`, `boot.ts`):**
   - Added pure, zero-DOM `signals.ts` parsing `arcward:building-enclosure` (M5 shelter enclosure & hearth warmth), `arcward:fauna-call` (M3 wildlife calls), and `arcward:transit-relay-repaired` (M4/M5 transit relays) with defensive payload validation and deterministic reasoning/readout formatters.
   - Attached passive `doc` + `win` listeners in `boot.ts` with `WeakSet<Event>` `doc -> win` deduplication so bubbling events fire exactly once, resetting cleanly on `app.onRingChange` and detaching every listener in `stop()`.
   - Surfaced live signals inside one compact `World Signals (M3/M4/M5)` cell inside the existing `What the Agent Sees` perception card (`data-ae-metric="signals"`), plus `buildAgentExplorerLogText` and `buildMcpMissionPrompt` (zero new floating HUD pills).
3. **Future-Proof `>= 22` World Generator Commentary (`personas.ts`):**
   - Added curated commentary profiles for `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, and `obsidian-steppes-v1` (24 curated profiles + deterministic fallback for `24+` generators) and pinned `listWorldGenerators().length >= 22`.
4. **Hygiene & Accessibility (`boot.ts`):**
   - Added `body.aw-clean` to Clean View CSS & `isCleanViewActive(doc)`, guarded capture-phase `Escape` against modifier keys (`!altKey && !shiftKey && !ctrlKey && !metaKey`), and hardened `@media (forced-colors: active)` `:disabled` (`opacity: 1; background: ButtonFace; color: GrayText`), `[aria-pressed="true"]:focus-visible`, and `color: inherit` inner labels.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm exec biome check apps/web/src/agent-explorer/`: **8 files, 0 issues**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/agent-explorer/agent-explorer.test.ts`, `src/skeleton/bundle-diet.test.ts`): **2/2 files, 12/12 PASS**
- `pnpm --filter @arcward/web build`: **PASS**
