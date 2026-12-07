# 0002. WebGPU is the rendering technology

- Status: accepted
- Date: 2026-12-07
- Decided by: Paul

## Context
Paul named WebGPU as the tech. WebGPU now ships in all major browsers (https://web.dev/blog/webgpu-supported-major-browsers).

## Decision
The game renders with WebGPU. Whether there is any WebGL fallback is open (D7; recommendation is none).

## Consequences
Compute shaders and modern rendering features are available. Older devices are excluded.
