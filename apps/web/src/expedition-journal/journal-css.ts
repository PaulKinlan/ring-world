export const EXPEDITION_JOURNAL_BASE_CSS = `
.aw-ej-host {
  position: fixed;
  left: 14px;
  top: 326px;
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  color: #edf6ff;
  pointer-events: auto;
}
.aw-ej-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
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
.aw-ej-trigger:hover,
.aw-ej-trigger:focus-visible {
  background: rgba(24, 38, 56, 0.96);
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
dialog.aw-ej-dialog {
  box-sizing: border-box;
  width: min(468px, calc(100vw - 24px));
  max-height: min(84dvh, calc(100dvh - 36px));
  margin: auto;
  padding: 14px 16px;
  border-radius: 14px;
  border: 1px solid rgba(180, 224, 255, 0.36);
  background: #0a1018;
  color: #edf6ff;
  box-shadow: 0 20px 44px rgba(0, 0, 0, 0.68);
  overflow-y: auto;
  overscroll-behavior: contain;
  font: 500 12px/1.4 system-ui, -apple-system, sans-serif;
}
dialog.aw-ej-dialog::backdrop {
  background: rgba(4, 8, 14, 0.68);
}
.aw-ej-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.aw-ej-title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: #edf6ff;
  overflow-wrap: anywhere;
}
.aw-ej-close {
  appearance: none;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
}
.aw-ej-close:hover,
.aw-ej-close:focus-visible {
  background: #253852;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-ej-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}
.aw-ej-stat {
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid rgba(180, 224, 255, 0.2);
  background: #121c2a;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-ej-stat[hidden] {
  display: none;
}
.aw-ej-stat-k {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.aw-ej-stat-v {
  font-size: 14px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #edf6ff;
}
.aw-ej-section-title {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.aw-ej-list {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.aw-ej-milestone {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.16);
  background: #121c2a;
}
.aw-ej-ms-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.aw-ej-ms-name {
  font-weight: 600;
  color: #edf6ff;
}
.aw-ej-ms-desc {
  font-size: 11px;
  color: #c4dcf2;
}
.aw-ej-badge {
  flex: none;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: #1c2a3a;
  color: #d8e6f5;
}
.aw-ej-badge--on {
  background: #7be0c3;
  color: #071620;
}
.aw-ej-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ej-ai-summary {
  margin-top: 10px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid rgba(123, 224, 195, 0.42);
  background: rgba(16, 40, 48, 0.88);
  color: #edf6ff;
}
.aw-ej-ai-summary[hidden] {
  display: none;
}
.aw-ej-ai-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.aw-ej-ai-body {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: #dff5ee;
}
.aw-ej-primary {
  appearance: none;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid #7be0c3;
  background: #7be0c3;
  color: #071620;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.aw-ej-primary:hover,
.aw-ej-primary:focus-visible {
  background: #9ef0d8;
  outline: 2px solid #edf6ff;
  outline-offset: 2px;
}
.aw-ej-secondary {
  appearance: none;
  padding: 7px 12px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-ej-secondary:hover,
.aw-ej-secondary:focus-visible {
  background: #253852;
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
dialog.aw-ej-dialog button.aw-ej-copy-log-btn {
  appearance: none;
  padding: 7px 12px;
  border-radius: 999px;
  border: 1px solid #38bdf8;
  background: #075985;
  color: #f8fafc;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
dialog.aw-ej-dialog button.aw-ej-copy-log-btn:hover,
dialog.aw-ej-dialog button.aw-ej-copy-log-btn:focus-visible {
  background: #0369a1;
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-ej-stamp-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
}
.aw-ej-stamp-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.28);
  background: #162435;
  color: #d8e6f5;
  font-size: 10px;
  font-weight: 700;
}
.aw-ej-stamp-chip--gen {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #9fd0ff;
}
.aw-ej-stamp-chip--strip {
  color: #9ef0d8;
}
.aw-ej-stamp-chip[hidden] {
  display: none;
}
.aw-ej-entry-form {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}
dialog.aw-ej-dialog input.aw-ej-note-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #121c2a;
  color: #edf6ff;
  font: inherit;
}
dialog.aw-ej-dialog input.aw-ej-note-input::placeholder {
  color: #9fb8d4;
}
dialog.aw-ej-dialog input.aw-ej-note-input:focus-visible {
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
dialog.aw-ej-dialog button.aw-ej-log-btn {
  appearance: none;
  flex: none;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid #7be0c3;
  background: #7be0c3;
  color: #071620;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
dialog.aw-ej-dialog button.aw-ej-log-btn:hover,
dialog.aw-ej-dialog button.aw-ej-log-btn:focus-visible {
  background: #9ef0d8;
  outline: 2px solid #edf6ff;
  outline-offset: 1px;
}
.aw-ej-search-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
dialog.aw-ej-dialog input.aw-ej-search-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #121c2a;
  color: #edf6ff;
  font: inherit;
  font-size: 11px;
}
dialog.aw-ej-dialog input.aw-ej-search-input::placeholder {
  color: #9fb8d4;
}
dialog.aw-ej-dialog input.aw-ej-search-input:focus-visible {
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
dialog.aw-ej-dialog button.aw-ej-search-clear {
  appearance: none;
  flex: none;
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
dialog.aw-ej-dialog button.aw-ej-search-clear[hidden] {
  display: none;
}
dialog.aw-ej-dialog button.aw-ej-search-clear:hover,
dialog.aw-ej-dialog button.aw-ej-search-clear:focus-visible {
  background: #253852;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
`;
