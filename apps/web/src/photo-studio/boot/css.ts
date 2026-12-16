export const PHOTO_STUDIO_PANEL_CSS = `.aw-ps-dock[data-open="true"],
.aw-ps-dock:has([data-open="true"]),
.aw-ps-dock:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-ps-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.42);
  background: rgba(10, 16, 24, 0.9);
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.34);
}
.aw-ps-trigger:hover,
.aw-ps-trigger:focus-visible {
  background: rgba(24, 38, 56, 0.96);
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-ps-panel {
  box-sizing: border-box;
  width: min(520px, calc(100vw - 24px));
  max-height: min(62dvh, calc(100dvh - 160px));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px;
  border-radius: 14px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: rgba(10, 16, 24, 0.94);
  backdrop-filter: blur(12px);
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.aw-ps-panel[hidden] {
  display: none;
}
.aw-ps-stamp-preview {
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.24);
  background: #121d2b;
  color: #d8e6f5;
  font-size: 11px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.aw-ps-context-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.aw-ps-context-bar[hidden] {
  display: none;
}
.aw-ps-context-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(148, 210, 255, 0.36);
  background: #142233;
  color: #e6f4ff;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.3;
}
.aw-ps-context-tag[hidden] {
  display: none;
}
.aw-ps-context-tag[data-ps-strip-badge="land"] {
  border-color: rgba(63, 212, 144, 0.55);
  background: #0d2b22;
  color: #c8f9e4;
}
.aw-ps-context-tag[data-ps-strip-badge="window"] {
  border-color: rgba(92, 225, 255, 0.55);
  background: #0b2638;
  color: #d4f4ff;
}
.aw-ps-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ps-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: #edf6ff;
}
.aw-ps-close {
  appearance: none;
  padding: 3px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.32);
  background: rgba(24, 36, 52, 0.84);
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
}
.aw-ps-close:hover,
.aw-ps-close:focus-visible {
  background: rgba(40, 62, 88, 0.95);
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-ps-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.aw-ps-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.aw-ps-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-ps-btn {
  appearance: none;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.28);
  background: rgba(24, 36, 52, 0.8);
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
}
.aw-ps-btn:hover:not(:disabled),
.aw-ps-btn:focus-visible {
  background: rgba(38, 60, 86, 0.96);
  border-color: #8cd2ff;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-ps-btn[aria-pressed="true"] {
  border-color: #7be0c3;
  background: #7be0c3;
  color: #071620;
  font-weight: 700;
}
.aw-ps-btn:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}
.aw-ps-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
}
.aw-ps-switch {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.28);
  background: rgba(24, 36, 52, 0.84);
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
}
.aw-ps-switch:hover,
.aw-ps-switch:focus-visible {
  border-color: #8cd2ff;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-ps-badge {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: #1c2a3a;
  color: #d8e6f5;
}
.aw-ps-switch[aria-checked="true"] .aw-ps-badge {
  background: #7be0c3;
  color: #071620;
}
.aw-ps-primary {
  appearance: none;
  padding: 7px 14px;
  border-radius: 9px;
  border: 1px solid #7be0c3;
  background: #7be0c3;
  color: #071620;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.aw-ps-primary:hover,
.aw-ps-primary:focus-visible {
  background: #9ef0d8;
  outline: 2px solid #edf6ff;
  outline-offset: 2px;
}
.aw-ps-secondary {
  appearance: none;
  padding: 7px 12px;
  border-radius: 9px;
  border: 1px solid #38bdf8;
  background: #075985;
  color: #f8fafc;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.aw-ps-secondary:hover,
.aw-ps-secondary:focus-visible {
  background: #0369a1;
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-ps-note,
.aw-ps-status {
  font-size: 11px;
  color: #c4dcf2;
  overflow-wrap: anywhere;
}
@media (max-width: 600px) {
  .aw-ps-panel {
    width: calc(100dvw - 16px);
    max-width: calc(100dvw - 16px);
    padding: 10px;
  }
  .aw-ps-trigger,
  .aw-ps-btn,
  .aw-ps-close,
  .aw-ps-switch,
  .aw-ps-primary,
  .aw-ps-secondary {
    min-height: 36px;
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ps-dock {
  bottom: 64px;
}
:where(body:has(.aw-toast.aw-show)) .aw-ps-dock {
  bottom: 68px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty)):has(.aw-toast.aw-show)) .aw-ps-dock {
  bottom: 112px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-ps-dock {
  bottom: 116px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-ps-dock {
  bottom: 152px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-ps-dock {
  bottom: 162px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-ps-dock {
  bottom: 198px;
}
:where(body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden]))) .aw-ps-panel {
  max-height: min(58dvh, calc(100dvh - 220px));
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty), .aw-toast.aw-show)) .aw-ps-panel {
  max-height: min(56dvh, calc(100dvh - 260px));
}
:where(body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]):not(:empty), .aw-toast.aw-show)) .aw-ps-panel {
  max-height: min(50dvh, calc(100dvh - 360px));
}`;

export const PHOTO_STUDIO_MEDIA_CSS = `@media (forced-colors: active) {
  .aw-ps-panel,
  .aw-ps-stamp-preview,
  .aw-ps-badge,
  .aw-ps-context-tag,
  .aw-ps-context-tag[data-ps-strip-badge="land"],
  .aw-ps-context-tag[data-ps-strip-badge="window"] {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-ps-title,
  .aw-ps-label,
  .aw-ps-note,
  .aw-ps-status {
    color: inherit;
  }
  .aw-ps-trigger,
  .aw-ps-trigger:hover:not(:disabled),
  .aw-ps-btn,
  .aw-ps-btn:hover:not(:disabled),
  .aw-ps-switch,
  .aw-ps-switch:hover:not(:disabled),
  .aw-ps-secondary,
  .aw-ps-secondary:hover:not(:disabled),
  .aw-ps-close,
  .aw-ps-close:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ps-trigger:hover:not(:disabled),
  .aw-ps-btn:hover:not(:disabled),
  .aw-ps-switch:hover:not(:disabled),
  .aw-ps-secondary:hover:not(:disabled),
  .aw-ps-close:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ps-trigger:disabled,
  .aw-ps-trigger:disabled:hover,
  .aw-ps-btn:disabled,
  .aw-ps-btn:disabled:hover,
  .aw-ps-switch:disabled,
  .aw-ps-switch:disabled:hover,
  .aw-ps-primary:disabled,
  .aw-ps-primary:disabled:hover,
  .aw-ps-secondary:disabled,
  .aw-ps-secondary:disabled:hover,
  .aw-ps-close:disabled,
  .aw-ps-close:disabled:hover {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ps-btn[aria-pressed="true"],
  .aw-ps-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-ps-btn[aria-pressed="true"]:focus-visible,
  .aw-ps-switch[aria-checked="true"] .aw-ps-badge,
  .aw-ps-primary,
  .aw-ps-primary:hover:not(:disabled),
  .aw-ps-primary:focus-visible {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ps-trigger:focus-visible,
  .aw-ps-btn:focus-visible,
  .aw-ps-switch:focus-visible,
  .aw-ps-primary:focus-visible,
  .aw-ps-secondary:focus-visible,
  .aw-ps-close:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ps-trigger,
  .aw-ps-btn,
  .aw-ps-switch,
  .aw-ps-primary,
  .aw-ps-secondary,
  .aw-ps-close {
    transition: none;
  }
}`;
