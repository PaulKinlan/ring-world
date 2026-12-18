// Scoped CSS, style ref-counting, and safe event/teardown helpers for `sound-mixer/boot.ts`.
const STYLE_ID = 'aw-sound-mixer-style';
const styleRefCounts = new WeakMap<Document, number>();

export const SOUND_MIXER_CSS = `
.aw-sm-root {
  position: fixed;
  bottom: 14px;
  right: 372px;
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: flex;
  flex-direction: column-reverse;
  align-items: flex-end;
  gap: 6px;
  pointer-events: none;
  font: 500 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6ff;
}
body:where(:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-sm-root {
  bottom: 64px;
}
body:where(:has(.aw-toast.aw-show)) .aw-sm-root {
  bottom: 68px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]):not(:empty)):has(.aw-toast.aw-show)) .aw-sm-root {
  bottom: 112px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-sm-root {
  bottom: 116px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-sm-root {
  bottom: 152px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-sm-root {
  bottom: 162px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-sm-root {
  bottom: 198px;
}
.aw-sm-pill {
  pointer-events: auto;
  appearance: none;
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 999px;
  background: rgba(10, 16, 26, 0.88);
  color: #f0f6ff;
  font: inherit;
  padding: 6px 12px;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(8px);
}
.aw-sm-pill:hover,
.aw-sm-pill:focus-visible {
  background: rgba(18, 28, 44, 0.94);
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-sm-panel {
  box-sizing: border-box;
  pointer-events: auto;
  width: 308px;
  max-width: calc(100dvw - 28px);
  max-height: calc(100dvh - 180px);
  overflow-y: auto;
  border: 1px solid rgba(176, 222, 255, 0.34);
  border-radius: 12px;
  background: rgba(10, 16, 26, 0.93);
  color: #f0f6ff;
  padding: 12px;
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.aw-sm-root[hidden],
.aw-sm-panel[hidden] {
  display: none;
}
.aw-sm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-sm-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: #f4f9ff;
}
.aw-sm-btn {
  appearance: none;
  border: 1px solid rgba(190, 224, 255, 0.38);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.09);
  color: #f0f6ff;
  font: inherit;
  font-size: 11px;
  padding: 4px 9px;
  cursor: pointer;
}
.aw-sm-btn:hover,
.aw-sm-btn:focus-visible {
  background: rgba(255, 255, 255, 0.2);
  outline: 2px solid #93d5ff;
  outline-offset: 1px;
}
.aw-sm-btn[aria-pressed="true"],
.aw-sm-btn[aria-checked="true"] {
  background: rgba(56, 152, 236, 0.34);
  border-color: #93d5ff;
  color: #ffffff;
}
.aw-sm-badge {
  border: 1px solid rgba(176, 222, 255, 0.28);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-sm-badge-title {
  font-size: 11px;
  font-weight: 600;
  color: #b7e2ff;
}
.aw-sm-badge[data-kind="oneill-hall"] .aw-sm-badge-title {
  color: #86efac;
}
.aw-sm-badge[data-kind="vacuum"] .aw-sm-badge-title,
.aw-sm-badge[data-kind="wrecked"] .aw-sm-badge-title {
  color: #fcd34d;
}
.aw-sm-badge-detail {
  font-size: 11px;
  color: #c8def5;
}
.aw-sm-habitat-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 3px;
}
.aw-sm-atmo-pill,
.aw-sm-strip-pill {
  display: inline-flex;
  align-items: center;
  border: 1px solid rgba(176, 222, 255, 0.34);
  border-radius: 999px;
  background: rgba(12, 34, 56, 0.92);
  color: #e2f2ff;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
}
.aw-sm-atmo-pill[data-atmosphere="vacuum"],
.aw-sm-atmo-pill[data-atmosphere="wrecked"] {
  border-color: rgba(252, 211, 77, 0.68);
  background: rgba(92, 52, 6, 0.92);
  color: #fef3c7;
}
.aw-sm-soundscape {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid rgba(176, 222, 255, 0.24);
  background: rgba(15, 23, 42, 0.84);
}
.aw-sm-soundscape-head {
  font-size: 11px;
  font-weight: 600;
  color: #e2f2ff;
}
.aw-sm-layers {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.aw-sm-layer-chip {
  display: inline-flex;
  align-items: center;
  border: 1px solid rgba(147, 197, 253, 0.42);
  border-radius: 999px;
  background: rgba(15, 36, 62, 0.94);
  color: #e2f2ff;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
}
.aw-sm-layer-chip[data-muted="true"] {
  border-color: rgba(252, 211, 77, 0.65);
  background: rgba(92, 52, 6, 0.92);
  color: #fef3c7;
}
.aw-sm-strip-pill[data-strip="land-strip"] {
  border-color: rgba(134, 239, 172, 0.58);
  background: rgba(10, 56, 32, 0.92);
  color: #dcfce7;
}
.aw-sm-strip-pill[data-strip="window-strip"] {
  border-color: rgba(147, 197, 253, 0.65);
  background: rgba(15, 42, 84, 0.94);
  color: #dbeafe;
}
.aw-sm-strip-pill[hidden] {
  display: none;
}
.aw-sm-section-label {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #b7d7f4;
}
.aw-sm-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.aw-sm-preset-btn {
  appearance: none;
  border: 1px solid rgba(190, 224, 255, 0.34);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: #f0f6ff;
  font: inherit;
  font-size: 11px;
  padding: 3px 9px;
  cursor: pointer;
}
.aw-sm-preset-btn:hover,
.aw-sm-preset-btn:focus-visible {
  background: rgba(255, 255, 255, 0.18);
  outline: 2px solid #93d5ff;
  outline-offset: 1px;
}
.aw-sm-preset-btn[aria-pressed="true"] {
  background: rgba(37, 99, 235, 0.45);
  border-color: #93d5ff;
  color: #ffffff;
}
.aw-sm-telemetry {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.aw-sm-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid rgba(176, 222, 255, 0.24);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  color: #d6e4f2;
  font-size: 10px;
  padding: 2px 6px;
}
.aw-sm-chip[hidden] {
  display: none;
}
.aw-sm-chip[data-active="true"] {
  border-color: rgba(134, 239, 172, 0.55);
  background: rgba(22, 163, 74, 0.24);
  color: #dcfce7;
}
.aw-sm-chip[data-chip="mute"][data-active="true"] {
  border-color: rgba(252, 211, 77, 0.62);
  background: rgba(217, 119, 6, 0.28);
  color: #fef3c7;
}
.aw-sm-live {
  min-height: 14px;
  font-size: 11px;
  color: #bae6fd;
}
.aw-sm-sliders {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-sm-row {
  display: grid;
  grid-template-columns: 1fr auto;
  grid-template-rows: auto auto;
  gap: 2px 8px;
  align-items: center;
}
.aw-sm-row-label {
  font-size: 11px;
  color: #d9ebff;
}
.aw-sm-row-val {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: #f4f9ff;
}
.aw-sm-range {
  grid-column: 1 / -1;
  width: 100%;
  accent-color: #7cc6ff;
  cursor: pointer;
}
.aw-sm-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
html.aw-clean .aw-sm-root,
body.aw-clean .aw-sm-root,
html:has(.aw-ui.aw-clean) .aw-sm-root,
body:has(.aw-ui.aw-clean) .aw-sm-root,
.aw-clean .aw-sm-root {
  display: none;
}
@media (max-width: 720px) {
  .aw-sm-root {
    right: 12px;
    max-width: calc(100dvw - 24px);
  }
  .aw-sm-panel {
    width: min(308px, calc(100dvw - 24px));
  }
  .aw-sm-pill,
  .aw-sm-btn,
  .aw-sm-preset-btn {
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-sm-pill,
  .aw-sm-btn,
  .aw-sm-preset-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sm-root {
    forced-color-adjust: auto;
  }
  .aw-sm-panel, .aw-sm-badge, .aw-sm-soundscape {
    background: Canvas; color: CanvasText; border-color: CanvasText;
  }
  .aw-sm-chip, .aw-sm-chip[data-active="true"], .aw-sm-chip[data-chip="mute"][data-active="true"],
  .aw-sm-atmo-pill, .aw-sm-atmo-pill[data-atmosphere="vacuum"], .aw-sm-atmo-pill[data-atmosphere="wrecked"],
  .aw-sm-strip-pill, .aw-sm-strip-pill[data-strip="land-strip"], .aw-sm-strip-pill[data-strip="window-strip"],
  .aw-sm-layer-chip, .aw-sm-layer-chip[data-muted="true"] {
    background: ButtonFace; color: ButtonText; border-color: ButtonText;
  }
  .aw-sm-title,
  .aw-sm-badge-title,
  .aw-sm-badge[data-kind="oneill-hall"] .aw-sm-badge-title,
  .aw-sm-badge[data-kind="vacuum"] .aw-sm-badge-title,
  .aw-sm-badge[data-kind="wrecked"] .aw-sm-badge-title,
  .aw-sm-badge-detail,
  .aw-sm-soundscape-head,
  .aw-sm-section-label,
  .aw-sm-live,
  .aw-sm-row-label,
  .aw-sm-row-val {
    color: CanvasText;
  }
  .aw-sm-pill,
  .aw-sm-pill:hover:not(:disabled),
  .aw-sm-pill:focus-visible,
  .aw-sm-btn,
  .aw-sm-btn:hover:not(:disabled),
  .aw-sm-btn:focus-visible,
  .aw-sm-preset-btn,
  .aw-sm-preset-btn:hover:not(:disabled),
  .aw-sm-preset-btn:focus-visible {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-sm-pill:disabled,
  .aw-sm-btn:disabled,
  .aw-sm-preset-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-sm-btn[aria-pressed="true"],
  .aw-sm-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-sm-btn[aria-checked="true"],
  .aw-sm-btn[aria-checked="true"]:hover:not(:disabled),
  .aw-sm-preset-btn[aria-pressed="true"],
  .aw-sm-preset-btn[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-sm-pill:focus-visible,
  .aw-sm-btn:focus-visible,
  .aw-sm-preset-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

export function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

export function acquireStyle(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && doc.head && typeof doc.createElement === 'function') {
    try {
      if (!doc.getElementById(STYLE_ID)) {
        const style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = SOUND_MIXER_CSS;
        doc.head.appendChild(style);
      }
    } catch {
      // Tolerate stub documents.
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefCounts.get(doc) ?? 0;
    if (cur <= 1) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById(STYLE_ID)?.remove();
      } catch {
        // Ignore cleanup errors.
      }
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

export function dispatchDocEvent(
  doc: Document | null | undefined,
  name: string,
  detail: unknown,
): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
    } else {
      doc.dispatchEvent({ type: name, detail } as unknown as Event);
    }
  } catch {
    // Isolate listener errors.
  }
}
