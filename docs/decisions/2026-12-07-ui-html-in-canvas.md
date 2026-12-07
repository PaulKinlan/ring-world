# UI is HTML, drawn in the canvas where the browser allows

- Status: accepted
- Date: 2026-12-07
- Decided by: Paul

## Context
Paul said the UI can use HTML in canvas to display UI inside the canvas.

## Decision
UI is written in HTML and CSS. Where the HTML-in-canvas API is available it is drawn into the WebGPU canvas; elsewhere the same HTML is an overlay above the canvas.

## Consequences
In-world and post-processed UI become possible. The API is experimental and changing, so it is isolated in the `ui` module and the overlay path must always work.
