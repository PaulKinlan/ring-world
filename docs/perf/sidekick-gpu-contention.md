# Sidekick On-Device AI & Per-Plan Capture GPU Contention Report (`#4882`)

- **Recorded:** 2026-12-13T20:34:55.080Z
- **Commit:** `cedc45621`
- **Host / OS:** Apple Silicon MacBook (`darwin-arm64`)
- **Browser:** chromium 159.0.8154.6
- **GPU Adapter:** `apple · metal-3` (WebGPU `timestamp-query`: `available`)
- **Prompt API (`LanguageModel`) status:** `unavailable`

## Paired Measurements (Matched Idle vs Active Bursts)

| Tier | Resolution | Mode | Capture | Plans | Idle `frame p50 / p95` (ms) | Active Window `frame p50 / p95 / max` (ms) | `Δp50 / Δp95` (ms) | Active `>20ms` Drop Rate | Window `gpu.frame p50 / p95` (ms) | Capture (`ms` / `B`) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| laptop (`low`) | `1280x720` | `capture-only` | 256 px | 5 | 16.665 / 16.67 | 16.665 / 16.67 / 16.67 | +0 / +0 | 0.0% | 5.189 / 6.064 | 5.972 ms / 11296 B |
| hero (`high`) | `2560x1440` | `capture-only` | 256 px | 5 | 16.665 / 16.67 | 16.665 / 16.67 / 16.67 | +0 / +0 | 0.0% | 6.206 / 6.206 | 5.831 ms / 11271 B |
| hero (`high`) | `2560x1440` | `capture-only` | 512 px | 5 | 16.665 / 16.67 | 16.665 / 16.67 / 16.67 | +0 / +0 | 0.0% | 6.049 / 6.049 | 15.456 ms / 29914 B |

## Recommended Defaults (No Defaults Changed In This Task)

- **laptop:** `captureMaxDim = 256 px`, `stepDownWhileThinking = true` — Laptop (1280x720, 8.0 ms budget): lock capture long edge to 256 px and step down optional passes while thinking.
- **hero:** `captureMaxDim = 512 px`, `stepDownWhileThinking = false` — Hero (2560x1440, 12.0 ms budget): 512 px stayed within frame/GPU budget (Δp95 0 ms).

## Hardware / Model Coverage Notes (`needs-gpu-check`)

- On-device Prompt API (`LanguageModel`) reported `unavailable` in this Chromium session; capture-side GPU contention was measured on real WebGPU, while full Nano inference contention remains open (`needs-gpu-check`).
- Mid-PC Windows/Linux hardware GPU report remains pending (`needs-gpu-check`).
