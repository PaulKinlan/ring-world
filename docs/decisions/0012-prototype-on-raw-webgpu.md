# 0012. Prototype on raw WebGPU, choose an engine afterwards

- Status: accepted
- Date: 2026-12-07
- Decided by: Paul

## Context
D5 asked whether to build on Three.js, Babylon.js or a small custom renderer. Paul accepted the recommendation.

## Decision
The step 3 scale prototype is written directly against WebGPU, with no engine. The engine choice is made after the prototype, with what it taught us. The current leaning is Three.js as the host for models, animation and UI once the game needs them, with the sky and terrain staying as our own shaders.

## Consequences
The prototype stays small and has no dependencies to fight. The sky and terrain code must be written so it can be moved into an engine later, which the render module boundary in `../design/05-architecture.md` already requires. The final engine choice is still to be recorded.
