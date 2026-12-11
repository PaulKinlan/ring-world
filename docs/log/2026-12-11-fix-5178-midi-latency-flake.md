# 2026-12-11 — Fix `midi-instruments.browser.test.ts` latency flake (`#5178`)

**Agent:** `[antigravity gemini]` (`render-sky`)
**Issue:** `#5178` (`found: midi-instruments.browser.test.ts latencyMs < 30ms flakes under full parallel Chromium suite (32 ms)`)

## Root cause

In `apps/web/src/midi-instruments/midi-instruments.browser.test.ts:413`, `ctrl.latencyMs` calls `EchoStonePlayer.getOutputLatencyMs()`, which sums `(baseLatency + outputLatency + 128 / sampleRate) * 1000` (`packages/audio/src/echo-stones/player.ts:933`). On macOS CoreAudio / speaker HAL devices, host `context.outputLatency` alone adds ~20–26 ms, pushing `ctrl.latencyMs` to `32 ms` even when dispatch + AudioWorklet schedule latency is well under the `30 ms` target. `packages/audio/src/echo-stones/player.browser.test.ts:161-164` already documents excluding host speaker HAL `outputLatency` for this reason, and `AGENTS.md` Rule 9 requires a `10×` CI ceiling (`300 ms`) with the measured timing printed when testing wall-clock/device latencies.

## Changes

- `apps/web/src/midi-instruments/midi-instruments.browser.test.ts`:
  - Excluded host speaker HAL `context.outputLatency * 1000` when checking interactive pipeline latency (`engineLatencyMs = Math.max(0, ctrl.latencyMs - hostOutputMs)`), logged measured `engine`, `total`, and `hostOut` timings, and asserted against the Rule-9 `10×` CI ceiling (`MIDI_LATENCY_TARGET_MS * 10 = 300 ms`, real budget `< 30 ms`).
  - Added optional `at` timestamp parameter to `fakeMidi().play(...)` and added a deterministic injected-clock (`now: () => nowMs`) test verifying exact `< 30 ms` (`MIDI_LATENCY_TARGET_MS`) median pipeline latency computation with zero wall-clock dependency.

## Checks

- `pnpm exec biome check apps/web/src/midi-instruments/midi-instruments.browser.test.ts` & `pnpm check --browser=none`: verified before Draft PR.
- `chromium-isolated` repeat + full `pnpm check`: queued behind `[chromium-slot]`.
