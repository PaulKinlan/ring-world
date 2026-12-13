# 2026-12-13 — `feat(models,web)`: Dev-Only Gemini Nano Banana 3 Studio Bridge (`#5859`, Wave 43-D)

- **Issue:** `#5859`
- **Agent / Model:** `[antigravity gemini-4-hydrogen]` (`render-taa`)
- **Branch:** `antigravity/feat-5859-nano-banana-studio-bridge` (cut from `origin/main` `75f89b02b`)
- **Design Reference:** `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§2, §4), `docs/design/74-logic-bench-runner-and-organic-geometry.md`

## Summary

Implemented the zero-third-party-dependency, strictly dev/CLI-only Gemini Nano Banana 3 Studio Bridge (`tools/models/src/nano-banana/**` + `apps/web/dev/sculpt-nano-banana-middleware.ts`) supporting all three studio generation modes, Design 71 colour-free PBR normal/roughness/BC5 KTX2 conversion, Rule 5 provenance export, and 100% offline fallback:

1. **Pure Node Client & Prompt Builders (`tools/models/src/nano-banana/`):**
   - `types.ts` (243 LOC): Studio modes (`blueprint`, `pbr-relief`, `relief-stamp`), `DEFAULT_NANO_BANANA_MODEL = 'gemini-3.1-flash-image-preview'` (overridable via `ARCWARD_NANO_BANANA_MODEL`), typed `NanoBananaError` codes, and client/job contracts.
   - `prompts.ts` (117 LOC): Tailored studio prompt builders for orthographic turnaround/elevation blueprints (`front`, `side`, `back`, `three-quarter`, `turnaround-sheet`), colour-free seamless PBR relief plates (using `FAUNA_SKIN_GLOBAL_SUFFIX` from `../fauna-skins.ts`), and radial/border-feathered sculpting displacement stamps, guarded by `#8544` hard-SF IP hygiene checks (`assertHardSfPrompt`).
   - `png-decode.ts` (352 LOC): Pure-Node (`node:zlib` `inflateSync`) PNG decoder supporting 8/16-bit non-interlaced colour types `0`, `2`, `3`, `4`, `6` and all 5 scanline filters, deterministic bilinear square resampler, and optional `ffmpeg` fallback for JPEG/WebP plates.
   - `relief.ts` (353 LOC): Reuses Design 71's `fauna-skin-codec.ts` helpers (`rgb24ToLinearLuma`, `toroidalGaussianBlur`, `measureSkinSeamless`, `repairSkinSeam`, `scharrGrad`, `addUpsampledGrad`, `encodeBc5Plane`, `writeBc5Ktx2`, `writeRgbPng`) with zero duplicated math to produce OpenGL `+Y` tangent normals, cavity/slope linear roughness + tintable pattern mask (`MR`), `BC5 ZLIB` `.ktx2` mip chains, and RGB8 PNG fallbacks (`convertReliefPlateToPbr`), plus feathered grayscale carving masks (`convertImageToReliefStamp`).
   - `provenance.ts` (125 LOC): Rule 5 provenance builder (`buildRule5Provenance`, `writeRule5ProvenanceFiles`) emitting `prompt.json` + SHA-256 + `SOURCE.md` while rejecting machine paths, credentials, and external IP terms.
   - `client.ts` (552 LOC): Built-in `fetch` Gemini `generateContent` client reading `GEMINI_API_KEY` or `GOOGLE_API_KEY` strictly from server/CLI `env`, passing the key exclusively via the `x-goog-api-key` header (never URL query params), scrubbing secrets from errors, falling back cleanly when unconfigured (`{ configured: false, offlineFallback: true }`), and processing local offline PNG plates end-to-end with zero network calls.
   - `cli.ts` (317 LOC): Node CLI (`status`, `generate`, `convert-relief`, `convert-stamp`, `--json-stdin`) for local agent workflows and stdin-JSON middleware execution.

2. **Dev-Only Vite Middleware (`apps/web/dev/sculpt-nano-banana-middleware.ts`, 351 LOC):**
   - Vite plugin with `apply: 'serve'` (zero runtime code or bundle bytes in production `vite build` `dist/`) exposing:
     - `GET /_/sculpt/nano-banana/status` -> `{ configured, offlineFallback: true, model, modes, keySource }` (never exposes secret values).
     - `POST /_/sculpt/nano-banana` -> strict 8 MiB body cap, mode validation, graceful `503 { configured: false, offlineFallback: true }` when unconfigured without offline plate, and stdin-JSON delegation to `tools/models/src/nano-banana/cli.ts --json-stdin` (no prompts, base64 payloads, or keys in `argv`) with COOP/COEP/CORP + `nosniff` + `no-store` headers.
   - Note for Wave 44-Studio (`#5860`) wiring `apps/web/vite.config.ts`: register `sculptNanoBananaMiddleware(repo)` **before** `collectorProxy(...)` in `command === 'serve'` so `/_/sculpt/nano-banana*` routes resolve locally rather than proxying to the collector Worker.

## Checks & Verification

- `pnpm --filter @arcward/tool-models exec vitest run src/nano-banana/nano-banana.test.ts`: `10/10` tests passed (`0` network calls; mocked `fetch` + offline PNG plates + Design 71 normal/seam/BC5 KTX2 + Rule 5 provenance).
- `pnpm --filter @arcward/web exec vitest run --project node dev/sculpt-nano-banana-middleware.test.ts`: `5/5` tests passed (`apply: 'serve'`, unconfigured status/POST `{ configured: false, offlineFallback: true }`, real offline PNG end-to-end subprocess check).
- Full `@arcward/tool-models` + `@arcward/web` typecheck, Biome lint, `tools/check/src/cli.ts`, and `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run on clean HEAD (recorded on PR comment).
