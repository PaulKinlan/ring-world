# 2026-12-11 web-field-notes-model (#4917)

Antigravity (`gemini-flash-next`, swarm `player-controller`). Task
`docs/tasks/web-field-notes-model.md`, idea W9 "Field notes from a photo", design
`docs/design/49-field-notes-from-a-photo.md`.

## What was built

- `apps/web/src/field-notes/model/verify.ts`:
  Pure `supportedByFacts(note, facts)` verification guard checking:
  - Note format, third-person naturalist style, 2–3 sentences, `<= 500` chars, zero HTML/URLs/AI meta chatter.
  - Every non-sentence-initial proper noun and sector token (plus non-starter sentence-initial names) against `province.name`, `place.sector`, `features[].name`, and `lineages[].name`.
  - Every geographic feature kind (`peak`, `ridge`, `canyon`, `basin`, `vista`/`lookout`, `waterfall`, `shore`), terrain/water word (`cliff`, `sea`, `lake`, `river`, `stream`, `grassy`, `rocky`, `sandy`, `snow-covered`), lineage kind/body/surface word (`flora`/`plant`, `fauna`/`animal`, `drifter`, `grazer`, `glider`, `shoaler`, `burrower`, `construct`, `bark-skinned`, `scaled`, `furred`, `hard-shelled`, `glassy`), heading (`spinward`, `antispinward`, `rimward`), season, star phase (`dawn`, `dusk`, `night`), eclipse, and temperature (`°C`) against `facts`.
- `apps/web/src/field-notes/model/prompt.ts`:
  Allow-listed `buildFactsBrief(facts)`, strict JSON schema `FIELD_NOTE_RESPONSE_SCHEMA` (`{"sentences": [string, ...]}` 2–3 items), and `parseModelNoteResponse(raw)`.
- `apps/web/src/field-notes/model/note.ts`:
  `modelNote(facts, image, opts?)`:
  - Checks `fieldNoteFactsAreGenerated(opts.ctx, facts)` when `ctx` is passed (and structural plain-object checks always) before prompting.
  - Strictly feature-detects `LanguageModel` / `ai.languageModel`, dynamically imports `../../builtin-ai/index.ts` ONLY when present, and proceeds ONLY when availability is `'available'` (`Choice FN1`: never initiates a download on `'downloadable'`, `'downloading'`, or `'unavailable'`).
  - Passes multimodal text + image prompt (`expectedInputs: ['text', 'image']` when image present), `responseConstraint: FIELD_NOTE_RESPONSE_SCHEMA`, and enforces a `6_000 ms` `AbortController` timeout limit (`MODEL_NOTE_TIMEOUT_MS = 6_000`) with session `destroy()` cleanup in `finally`.
  - Validates the response with `parseModelNoteResponse` + `supportedByFacts`, returning `undefined` on any mismatch, timeout, or error so callers keep `templateNote`.
- `apps/web/src/field-notes/template/{ui.ts,boot.ts}`:
  - Renders immediate verified `templateNote`, then lazily refines via `modelNote` when `LanguageModel` exists on `window`/`globalThis` and `hasAvailableLanguageModel` confirms `'available'` before requesting a GPU frame capture.
  - Caches settled outcomes (`string | null`) per quantized `seed` so `REFRESH_MS` ticks never re-run GPU frame capture or prompt attempts after an `undefined` fallback, while still retrying if an in-flight call was aborted before settling.
  - Shows a subtle plain-DOM `"written on your device"` badge (`.aw-fn-badge`, zero `innerHTML`) on model-authored notes and hides it cleanly on template notes.

## Real-device Prompt API note

- In this headless Playwright Chromium 158 environment, live probe observed `typeof globalThis.LanguageModel === 'function'` and `await globalThis.LanguageModel.availability() === 'downloadable'` (no on-device Gemini Nano model pre-installed locally). Consistent with Choice FN1 ("no model means no prompt and no download"), `?flags=field-notes` booted with `0` console/page errors and triggered zero model downloads; all Prompt API refinement, multimodal timeout, schema parsing, and `supportedByFacts` paths were verified deterministically against mock `LanguageModel` sessions, while real on-device 5-note + frame-time capture remains pending a model-enabled Chromium device (`needs-gpu-check`).

## Checks

- **Tests-first red check:** Observed `src/field-notes/model/model.test.ts` fail before creating `verify.ts`, `prompt.ts`, `note.ts`, and `index.ts`.
- **Pre-merge off-GPU checks (`f45e7d694`):** `biome check` (`14` files), `tsc --noEmit`, `5×` targeted Node (`46/46` per run), and `pnpm check --browser=none --no-shared-browser` (`46 s` uncached / `47 s` on `f45e7d694`: `331/331` files, `1,965/1,965` tests) passed.
- **Repeated Chromium targeted test (`5×` on `5cf03fe22`):**
  `vitest run --project chromium-isolated --repeats 4 src/field-notes/template/ui.browser.test.ts` passed (`1/1` file, `5/5` tests × 5 runs, `1.26 s`).
- **Repeated targeted Node suite (`5×` on `5cf03fe22`):**
  `field-notes/model/model.test.ts` (`11`), `field-notes/template/{model,boot,note}.test.ts` (`5`, `12`, `6`), `builtin-ai/builtin-ai.test.ts` (`6`), and `chrome-caps/ui-triggers.test.ts` (`6`) passed `6/6` files, `46/46` tests × 5 repeats (`12.62 s`).
- **Full uncached Chromium check (`5cf03fe22`, `0` cached):**
  `pnpm check --strict` passed in `83 s` (`19/19` repo checks `2.8 s`; `@arcward/web:build` `2,682` modules; `@arcward/web:test:node` `338/338` files, `2,022/2,022` tests `11.5 s`; `@arcward/web:test:browser` `chromium-isolated` `116/116` files, `384/384` tests + `vitest.copy.config.ts` `chromium` `22 passed | 1 skipped (23)` files, `72 passed | 2 skipped (74)` tests `67.2 s`).
- **Pending real-device capture (`needs-gpu-check`):** Live on-device Gemini Nano (`LanguageModel.availability() === 'available'`) 5-note + frame-time capture on a model-enabled Chromium device.
