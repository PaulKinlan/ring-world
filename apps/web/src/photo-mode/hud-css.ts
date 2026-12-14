export const PHOTO_MODE_HUD_BASE_CSS = `
.aw-photo-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--aw-z-hud-pill, 15);
  pointer-events: none;
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  color: #f4f6f8;
}
.aw-photo-overlay:has(.aw-photo-drawer:not([hidden])) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-photo-overlay[hidden] {
  display: none;
}
html.aw-clean:not(.aw-photo-hide-hud) .aw-photo-overlay,
body.aw-clean .aw-photo-overlay,
.aw-clean:not(.aw-photo-hide-hud) .aw-photo-overlay,
html:not(.aw-photo-hide-hud):has(.aw-ui.aw-clean) .aw-photo-overlay {
  display: none;
}
.aw-photo-guides {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.aw-photo-guides[hidden] {
  display: none;
}
.aw-photo-line-v,
.aw-photo-line-h {
  position: absolute;
  background: rgba(255, 255, 255, 0.28);
}
.aw-photo-line-v {
  top: 0;
  bottom: 0;
  width: 1px;
}
.aw-photo-line-h {
  left: 0;
  right: 0;
  height: 1px;
}
.aw-photo-bar-top,
.aw-photo-bar-bottom {
  position: absolute;
  left: 0;
  right: 0;
  height: max(0px, calc((100dvh - (100vw / 2.39)) * 0.5));
  background: rgba(5, 8, 12, 0.88);
}
.aw-photo-bar-top {
  top: 0;
}
.aw-photo-bar-bottom {
  bottom: 0;
}
.aw-photo-drawer {
  position: absolute;
  left: 50%;
  bottom: 1rem;
  transform: translateX(-50%);
  width: min(23.5rem, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
  max-height: calc(100dvh - 108px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.85rem 1rem;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(14, 18, 24, 0.92);
  pointer-events: auto;
  display: grid;
  gap: 0.6rem;
  box-sizing: border-box;
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  color: #f4f6f8;
}
.aw-photo-drawer[hidden] {
  display: none;
}
@media (max-width: 600px) {
  .aw-photo-drawer {
    width: calc(100vw - 24px);
    bottom: 12px;
    padding: 0.7rem 0.8rem;
    max-height: calc(100dvh - 128px);
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-photo-drawer,
:where(body:has(.aw-toast.aw-show)) .aw-photo-drawer {
  bottom: 120px;
  max-height: calc(100dvh - 216px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-photo-drawer,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-photo-drawer {
  bottom: 152px;
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-photo-drawer {
  bottom: 196px;
  max-height: calc(100dvh - 292px);
}
html.aw-photo-hide-hud .aw-ui .aw-area > :not(.aw-photo-drawer),
html.aw-photo-hide-hud .aw-ui .aw-lock-hint,
html.aw-photo-hide-hud .aw-ui .aw-restore {
  display: none;
}
.aw-photo-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.aw-photo-title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
  color: #f4f6f8;
}
.aw-photo-clock {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: #f2b33d;
}
.aw-photo-biome {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.45rem 0.55rem;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
}
.aw-photo-biome[hidden] {
  display: none;
}
.aw-photo-biome-copy {
  display: grid;
  gap: 0.12rem;
  min-width: 0;
}
.aw-photo-biome-label {
  font-size: 0.78rem;
  font-weight: 600;
  color: #f2b33d;
}
.aw-photo-biome-note {
  margin: 0;
  font-size: 0.76rem;
  color: #d6e0ec;
  overflow-wrap: anywhere;
}
.aw-photo-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.aw-photo-slider {
  width: 100%;
  accent-color: #f2b33d;
}
.aw-ui button.aw-photo-btn,
button.aw-photo-btn,
.aw-photo-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #f4f6f8;
  font: inherit;
  min-height: 28px;
  padding: 0.3rem 0.55rem;
  cursor: pointer;
}
.aw-ui button.aw-photo-btn:hover:not(:disabled),
button.aw-photo-btn:hover:not(:disabled),
.aw-photo-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.16);
  border-color: rgba(255, 255, 255, 0.42);
}
.aw-ui button.aw-photo-btn[aria-pressed='true'],
button.aw-photo-btn[aria-pressed='true'],
.aw-photo-btn[aria-pressed='true'] {
  background: #f2b33d;
  color: #101418;
  border-color: #f2b33d;
  font-weight: 600;
}
.aw-ui button.aw-photo-btn-primary,
button.aw-photo-btn-primary,
.aw-photo-btn-primary {
  background: #f2b33d;
  color: #101418;
  border-color: #f2b33d;
  font-weight: 600;
}
.aw-ui button.aw-photo-btn-primary:hover:not(:disabled),
button.aw-photo-btn-primary:hover:not(:disabled),
.aw-photo-btn-primary:hover:not(:disabled) {
  background: #f7c45e;
  border-color: #f7c45e;
}
.aw-photo-btn:focus-visible,
.aw-photo-slider:focus-visible {
  outline: 2px solid #f2b33d;
  outline-offset: 2px;
}
.aw-photo-status {
  margin: 0;
  min-height: 1.2em;
  font-size: 0.8rem;
  color: #c9d4e0;
  overflow-wrap: anywhere;
}
@media (max-width: 600px), (pointer: coarse) {
  .aw-ui button.aw-photo-btn,
  button.aw-photo-btn,
  .aw-photo-btn {
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-photo-overlay,
  .aw-photo-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-photo-drawer,
  .aw-photo-biome {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-photo-title,
  .aw-photo-clock,
  .aw-photo-biome-label,
  .aw-photo-biome-note,
  .aw-photo-status {
    color: CanvasText;
  }
  .aw-ui button.aw-photo-btn,
  button.aw-photo-btn,
  .aw-photo-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-photo-btn:hover:not(:disabled),
  button.aw-photo-btn:hover:not(:disabled),
  .aw-photo-btn:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ui button.aw-photo-btn[aria-pressed='true'],
  button.aw-photo-btn[aria-pressed='true'],
  .aw-photo-btn[aria-pressed='true'],
  .aw-ui button.aw-photo-btn[aria-pressed='true']:hover:not(:disabled),
  button.aw-photo-btn[aria-pressed='true']:hover:not(:disabled),
  .aw-photo-btn[aria-pressed='true']:hover:not(:disabled),
  .aw-ui button.aw-photo-btn-primary,
  button.aw-photo-btn-primary,
  .aw-photo-btn-primary,
  .aw-ui button.aw-photo-btn-primary:hover:not(:disabled),
  button.aw-photo-btn-primary:hover:not(:disabled),
  .aw-photo-btn-primary:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-photo-btn:disabled,
  button.aw-photo-btn:disabled,
  .aw-photo-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-photo-btn:focus-visible,
  .aw-photo-slider:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-photo-line-v,
  .aw-photo-line-h {
    background: CanvasText;
  }
  .aw-photo-bar-top,
  .aw-photo-bar-bottom {
    background: Canvas;
    border-color: CanvasText;
  }
}
.aw-photo-viewpoints {
  display: grid;
  gap: 0.35rem;
  padding: 0.45rem 0.55rem;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.04);
}
.aw-photo-viewpoints[hidden] {
  display: none;
}
.aw-photo-vp-head {
  font-size: 0.74rem;
  font-weight: 600;
  color: #f2b33d;
}
.aw-photo-vp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.3rem;
  max-height: 7.5rem;
  overflow-y: auto;
}
.aw-photo-vp-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
}
.aw-photo-vp-meta {
  font-size: 0.75rem;
  color: #d6e0ec;
  overflow-wrap: anywhere;
}
.aw-photo-vp-actions {
  display: inline-flex;
  gap: 0.25rem;
  flex-shrink: 0;
}
`;

export const PHOTO_COMPARE_BASE_CSS = `
.aw-tan-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--aw-z-hud-popover, 50);
  background: rgba(5, 8, 13, 0.88);
  display: grid;
  place-items: center;
  padding: 16px;
  box-sizing: border-box;
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  color: #f4f6f8;
}
.aw-tan-backdrop[hidden] {
  display: none;
}
.aw-tan-dialog {
  box-sizing: border-box;
  width: min(980px, calc(100vw - 24px));
  max-height: calc(100dvh - 24px);
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: 14px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #0b111a;
  color: #f4f6f8;
  padding: 14px 16px;
  display: grid;
  gap: 10px;
  box-shadow: 0 24px 56px rgba(0, 0, 0, 0.72);
}
.aw-tan-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-tan-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
}
.aw-tan-meta {
  font-size: 0.78rem;
  color: #b7c8da;
}
.aw-tan-notice {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(242, 179, 61, 0.45);
  background: rgba(242, 179, 61, 0.12);
  color: #f8d68c;
  font-size: 0.82rem;
}
.aw-tan-notice[hidden] {
  display: none;
}
.aw-tan-stage {
  position: relative;
  width: 100%;
  max-height: min(62dvh, 620px);
  margin: 0 auto;
  overflow: hidden;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: #06090e;
  touch-action: none;
  user-select: none;
}
.aw-tan-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  pointer-events: none;
}
.aw-tan-img--then {
  clip-path: inset(0 50% 0 0);
}
.aw-tan-img[hidden] {
  display: none;
}
.aw-tan-tag {
  position: absolute;
  top: 10px;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(7, 11, 17, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.24);
  font-size: 0.74rem;
  font-weight: 600;
  pointer-events: none;
}
.aw-tan-tag--then {
  left: 10px;
}
.aw-tan-tag--now {
  right: 10px;
}
.aw-tan-tag[hidden] {
  display: none;
}
.aw-tan-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 2px;
  transform: translateX(-50%);
  background: #f2b33d;
  box-shadow: 0 0 10px rgba(0, 0, 0, 0.75);
  pointer-events: auto;
  cursor: ew-resize;
}
.aw-tan-divider[hidden] {
  display: none;
}
@media (max-width: 600px), (pointer: coarse) {
  .aw-tan-handle.aw-tan-handle {
    min-width: 44px;
    min-height: 44px;
  }
  .aw-tan-btn.aw-tan-btn {
    min-height: 44px;
    padding: 8px 12px;
  }
}
.aw-tan-handle {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  min-width: 38px;
  height: 30px;
  border-radius: 999px;
  border: 2px solid #f2b33d;
  background: #101824;
  color: #f4f6f8;
  font-size: 0.72rem;
  font-weight: 700;
  display: grid;
  place-items: center;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.6);
}
.aw-tan-divider:focus-visible {
  outline: 2px solid #8cd2ff;
  outline-offset: 4px;
}
.aw-tan-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-tan-btn-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-tan-btn {
  appearance: none;
  min-height: 34px;
  padding: 6px 11px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: rgba(255, 255, 255, 0.08);
  color: #f4f6f8;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-tan-btn:hover:not(:disabled),
.aw-tan-btn:focus-visible {
  background: rgba(255, 255, 255, 0.16);
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-tan-btn--primary {
  background: #f2b33d;
  color: #101418;
  border-color: #f2b33d;
}
.aw-tan-btn--danger {
  border-color: rgba(255, 130, 130, 0.45);
  color: #ffb8b8;
}
@media (prefers-reduced-motion: reduce) {
  .aw-tan-backdrop,
  .aw-tan-dialog,
  .aw-tan-img,
  .aw-tan-divider,
  .aw-tan-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-tan-dialog,
  .aw-tan-notice {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-tan-btn,
  .aw-tan-btn:hover:not(:disabled),
  .aw-tan-btn:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-tan-btn--primary,
  .aw-tan-btn--primary:hover:not(:disabled),
  .aw-tan-btn--primary:focus-visible {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-tan-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-tan-divider {
    background: Highlight;
  }
}
`;
