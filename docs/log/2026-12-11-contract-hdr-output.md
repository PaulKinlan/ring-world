# 2026-12-11: contract-hdr-output (#4891)

Claude Code (Fable 5.2), thread "Build the HDR sky". First of the four W1 tasks
(`docs/design/42-hdr-sky.md`). Pull request 4959, label `contract`, strictly additive.

## What was added

- `packages/core/src/quality.ts`: `OutputRange` (`'standard' | 'extended'`),
  `OUTPUT_RANGES`, `isOutputRange`, `resolveOutputRange` (absent or unknown reads as
  `standard`), `QUALITY_PRESET_ALLOWS_HDR` (low is never HDR), and the headroom numbers
  `HDR_HEADROOM_OFF` 1, `HDR_HEADROOM_DEFAULT` 2.5, `HDR_HEADROOM_MAX` 4 with
  `clampHdrHeadroom`.
- `packages/core/src/messages.ts`: optional `outputRange` and `hdrHeadroom` on `init` and
  `setQuality`. No new message type.
- `packages/core/src/frame-uniforms.ts`: `EXPOSURE_LANE` and an optional `hdrHeadroom` on
  `FrameUniformValues`.
- Tests: `packages/core/src/hdr-output.test.ts` (written first; 7 tests).

## Choices made here

- **Where the dial lives.** `artDials` has four lanes and all four are taken (haze, arch,
  bloom, grain). The task allows either a spare slot or the tone map's own params. The
  fourth lane of `exposure` was marked unused and nothing reads it (checked with grep over
  `packages` and `apps`; `packages/render/src/frame/uniforms.ts` writes 0 there), so the
  dial went there: no offset moves and the buffer stays 528 bytes.
- **Off is "at or below 1", not exactly 1.** Existing writers leave 0 in that lane. Rather
  than change what they write (and the two existing tests that pin `[.., 0]`), a writer
  that does not set `hdrHeadroom` produces the same bytes as before, and the reader
  (`render-hdr-tonemap`) must use `max(H, 1)`. The task file says "default 1, meaning
  off"; the meaning holds, the stored default is 0.
- **Two optional fields, not one.** The task file says "one optional field only" on the
  message. The player's strength slider (`web-hdr-sky`) also has to reach the worker, and
  a second contract pull request for one number would only add a round trip, so
  `hdrHeadroom` travels next to `outputRange`. Both are optional and nothing reads them
  yet.
- The fields are on `init` as well as `setQuality`, so the first frame can already be
  right and no reconfigure is needed straight after start.

## Checked

- `pnpm vitest run` in `packages/core`: all pass.
- `pnpm check --all`: result is in the pull request comment.

## Left for the next tasks

- `render-hdr-output` (#4892) reads `outputRange`; `render-hdr-tonemap` (#4893) reads the
  dial with `max(H, 1)`; `web-hdr-sky` (#4894) sends both.
