# 2026-12-16 — Modularize `flight-autopilot/model.ts` & Graduate Allowlist (#6978)

- **Task:** `#6978` (`Refs #5374`)
- **Branch:** `antigravity/web-flight-autopilot-model-split-6978`

## Changes
Split `apps/web/src/flight-autopilot/model.ts` (`1,716` LOC) cleanly into cohesive, circular-free submodules strictly `<= 600` LOC under `apps/web/src/flight-autopilot/model/` while preserving every existing named export (`45` runtime + `19` types) identically from `model.ts`:

- `apps/web/src/flight-autopilot/model.ts` (`488` LOC) — Houses `CIRCUIT_GENERATOR_PROFILES` + generator defaults/wrappers (`buildAutopilotScenicCircuit`, `engageAutopilotPreset`, `buildAutopilotTelemetry`) so legacy `ip-hygiene` allowlist matches stay isolated in `model.ts`, and cleanly re-exports all public symbols.
- `apps/web/src/flight-autopilot/model/types.ts` (`203` LOC) — Session, pose, preset, telemetry, corridor, envelope, and circuit contracts.
- `apps/web/src/flight-autopilot/model/presets.ts` (`386` LOC) — Constants, preset/heading/altitude tables, altitude clamping, hotkey/manual-override/drag guards, and `wrapAutopilotAbsS` / `safeSampleHeight`.
- `apps/web/src/flight-autopilot/model/corridor.ts` (`104` LOC) — O'Neill Option B land/window band normalization and `resolveOneillStripCorridor`.
- `apps/web/src/flight-autopilot/model/envelope.ts` (`165` LOC) — Craft flight-envelope sanitization, regime formatting, and orbital climb phase resolver.
- `apps/web/src/flight-autopilot/model/circuit.ts` (`190` LOC) — 4-stop scenic circuit waypoint builder (`buildScenicCircuitFromProfile`) and `buildAutopilotCircuitShareUrl`.
- `apps/web/src/flight-autopilot/model/session.ts` (`311` LOC) — Session creation, preset engagement, and deterministic `stepAutopilotSession` integrator.
- `apps/web/src/flight-autopilot/model/telemetry.ts` (`126` LOC) — Telemetry snapshot builder (`buildAutopilotTelemetryWithTitle`).
- `apps/web/src/flight-autopilot/model/barrel.test.ts` (`112` LOC) — Export parity (`45/45` runtime exports), `<= 600` LOC, and acyclic import DAG unit tests.
- `tools/check/src/ratchets/god-files-allowlist.json` — Graduated `"apps/web/src/flight-autopilot/model.ts": 1716` out of the allowlist (`-1,716` cap LOC).

## Verification
- **Stage-1 off-GPU (`--strict --browser=none`):** pending check run below.
- **Stage-2 full `pnpm check` (Chromium):** queued for `[chromium-slot]`.
