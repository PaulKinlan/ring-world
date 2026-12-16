export const WORLD_LAB_BASE_CSS = `
.aw-panel.aw-p-world-lab {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-world-lab[hidden],
.aw-clean .aw-panel.aw-p-world-lab,
html.aw-clean .aw-panel.aw-p-world-lab,
body.aw-clean .aw-panel.aw-p-world-lab,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-world-lab,
.aw-ui.aw-clean .aw-panel.aw-p-world-lab,
.aw-clean dialog.aw-worldlab-dialog,
html.aw-clean dialog.aw-worldlab-dialog,
body.aw-clean dialog.aw-worldlab-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-worldlab-dialog,
.aw-ui.aw-clean dialog.aw-worldlab-dialog {
  display: none;
}
.aw-ui button.aw-worldlab-open,
button.aw-worldlab-open {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: 32px;
  padding: 0.36em 0.78em;
  border-radius: 999px;
  border: 1px solid #ffc872;
  background: #101726;
  color: #f4f7fc;
  font-size: 0.85em;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-worldlab-open:hover:not(:disabled),
button.aw-worldlab-open:hover:not(:disabled) {
  background: #1a253a;
  border-color: #ffe0a8;
}
dialog.aw-worldlab-dialog {
  box-sizing: border-box;
  width: min(38rem, calc(100dvw - 2rem));
  max-height: calc(100dvh - 36px);
  margin: auto;
  padding: 1rem 1.15rem;
  border-radius: 0.85em;
  border: 1px solid #d4a656;
  background: #0d1320;
  color: #f4f7fc;
  box-shadow: 0 22px 48px rgb(0 0 0 / 0.72);
  overflow-y: auto;
  overscroll-behavior: contain;
  font-size: calc(0.86rem * clamp(0.75, var(--aw-scale, 1), 2));
}
/* dialog.aw-worldlab-dialog opens via showModal() in the top layer with max-height: calc(100dvh - 36px),
   so it must not shrink by 140-328px for underlying canvas-layer toasts, captions, or banner pills. */
dialog.aw-worldlab-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-worldlab-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.45rem;
}
.aw-worldlab-title {
  margin: 0;
  font-size: 1.08em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-worldlab-sub {
  margin: 0 0 0.8rem;
  font-size: 0.86em;
  color: #c2d2e8;
}
.aw-worldlab-section {
  margin-bottom: 0.85rem;
}
.aw-worldlab-label {
  display: block;
  margin: 0 0 0.38rem;
  font-size: 0.78em;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #a9bed9;
}
.aw-worldlab-presets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: 0.45rem;
}
.aw-worldlab-showcase-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.36rem;
}
.aw-worldlab-showcase-head .aw-worldlab-label {
  margin: 0;
}
.aw-worldlab-showcase-count {
  font-size: 0.76em;
  font-weight: 600;
  color: #c2d2e8;
  font-variant-numeric: tabular-nums;
}
.aw-worldlab-search-row {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin-bottom: 0.42rem;
}
.aw-worldlab-search {
  box-sizing: border-box;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 32px;
  padding: 0.28rem 0.62rem;
  border-radius: 0.48em;
  border: 1px solid #486285;
  background: #090e18;
  color: #f4f7fc;
  font-size: 0.8em;
}
.aw-worldlab-search::placeholder {
  color: #9db4d2;
}
.aw-worldlab-search:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
.aw-ui button.aw-worldlab-search-clear,
button.aw-worldlab-search-clear {
  min-height: 30px;
  padding: 0.22rem 0.56rem;
  border-radius: 0.45em;
  border: 1px solid #486285;
  background: #141c2c;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-search-clear[hidden],
button.aw-worldlab-search-clear[hidden],
.aw-worldlab-showcase-item[hidden],
.aw-worldlab-showcase-empty[hidden] {
  display: none;
}
.aw-worldlab-cat-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.32rem;
  margin-bottom: 0.45rem;
}
.aw-ui button.aw-worldlab-cat-filter,
button.aw-worldlab-cat-filter {
  min-height: 28px;
  padding: 0.22rem 0.58rem;
  border-radius: 999px;
  border: 1px solid #486285;
  background: #141c2c;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-cat-filter[aria-pressed="true"],
button.aw-worldlab-cat-filter[aria-pressed="true"] {
  background: #1e3a5f;
  border-color: #93e5ff;
  color: #f8fafc;
}
.aw-worldlab-showcases {
  display: flex;
  flex-wrap: wrap;
  gap: 0.38rem;
}
.aw-worldlab-showcase-item {
  display: inline-flex;
  align-items: stretch;
  gap: 2px;
}
.aw-ui button.aw-worldlab-showcase[hidden],
button.aw-worldlab-showcase[hidden] {
  display: none;
}
.aw-ui button.aw-worldlab-showcase-copy,
button.aw-worldlab-showcase-copy {
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0.24rem 0.52rem;
  border-radius: 999px;
  border: 1px solid #7dd3fc;
  background: #075985;
  color: #f8fafc;
  font-size: 0.72em;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-showcase-copy:hover,
button.aw-worldlab-showcase-copy:hover {
  background: #0369a1;
  border-color: #bae6fd;
}
.aw-worldlab-showcase-empty {
  margin: 0.25rem 0 0;
  font-size: 0.8em;
  color: #c2d2e8;
}
.aw-ui button.aw-worldlab-showcase,
button.aw-worldlab-showcase {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-height: 32px;
  padding: 0.28rem 0.62rem;
  border-radius: 999px;
  border: 1px solid #486285;
  background: #141c2c;
  color: #f4f7fc;
  font-size: 0.8em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-showcase[aria-pressed="true"],
button.aw-worldlab-showcase[aria-pressed="true"] {
  background: #1e2a42;
  border-color: #ffc872;
  box-shadow: inset 0 0 0 1px #ffc872;
}
.aw-worldlab-showcase-tag {
  font-size: 0.82em;
  font-weight: 700;
  color: #ffe0a8;
}
.aw-ui button.aw-worldlab-card,
button.aw-worldlab-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.2rem;
  padding: 0.55rem 0.68rem;
  min-height: 44px;
  text-align: start;
  border-radius: 0.55em;
  border: 1px solid rgb(255 255 255 / 0.16);
  background: #141c2c;
  color: #f4f7fc;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-card[aria-pressed="true"],
button.aw-worldlab-card[aria-pressed="true"] {
  background: #1e2a42;
  border-color: #ffc872;
  box-shadow: inset 0 0 0 1px #ffc872;
}
.aw-worldlab-card-name {
  font-weight: 700;
  color: #f4f7fc;
}
.aw-worldlab-card-dim {
  font-size: 0.78em;
  color: #ffc872;
  font-variant-numeric: tabular-nums;
}
.aw-worldlab-card-desc {
  font-size: 0.78em;
  color: #c2d2e8;
  line-height: 1.3;
}
.aw-worldlab-bands {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
  gap: 0.45rem;
}
.aw-ui button.aw-worldlab-band,
button.aw-worldlab-band {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.14rem;
  padding: 0.48rem 0.65rem;
  min-height: 44px;
  text-align: start;
  border-radius: 0.5em;
  border: 1px solid rgb(255 255 255 / 0.16);
  background: #141c2c;
  color: #f4f7fc;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-band[aria-pressed="true"],
button.aw-worldlab-band[aria-pressed="true"] {
  background: #1e2a42;
  border-color: #93e5ff;
}
.aw-ui button.aw-worldlab-band:disabled,
button.aw-worldlab-band:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}
.aw-worldlab-note {
  margin: 0.3rem 0 0;
  font-size: 0.8em;
  color: #a9bed9;
}
.aw-worldlab-gen-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.38rem;
}
.aw-worldlab-gen-head .aw-worldlab-label {
  margin: 0;
}
.aw-worldlab-cat-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.14rem 0.5rem;
  border-radius: 999px;
  border: 1px solid #486285;
  background: #1a2a42;
  color: #b8dcff;
  font-size: 0.72em;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.aw-worldlab-select {
  box-sizing: border-box;
  width: 100%;
  min-height: 38px;
  padding: 0.42rem 0.65rem;
  border-radius: 0.5em;
  border: 1px solid #486285;
  background: #090e18;
  color: #f4f7fc;
  font-size: 0.92em;
}
.aw-worldlab-seed-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}
.aw-worldlab-seed-input {
  box-sizing: border-box;
  flex: 1 1 12rem;
  min-height: 38px;
  padding: 0.42rem 0.65rem;
  border-radius: 0.5em;
  border: 1px solid #486285;
  background: #090e18;
  color: #f4f7fc;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.88em;
}
.aw-ui button.aw-worldlab-seed-roll,
button.aw-worldlab-seed-roll {
  flex: 0 0 auto;
  min-height: 38px;
  padding: 0.42rem 0.82rem;
}
.aw-worldlab-url {
  display: block;
  padding: 0.48rem 0.65rem;
  border-radius: 0.45em;
  border: 1px solid #3d5678;
  background: #090e18;
  color: #bae6fd;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8em;
  word-break: break-all;
}
.aw-worldlab-physics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(7.2rem, 1fr));
  gap: 0.4rem;
  padding: 0.55rem 0.65rem;
  border-radius: 0.5em;
  border: 1px solid #334866;
  background: #10192b;
  color: #f4f7fc;
}
.aw-worldlab-physics[hidden] {
  display: none;
}
.aw-worldlab-metric {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}
.aw-worldlab-metric-k {
  font-size: 0.72em;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #a9bed9;
}
.aw-worldlab-metric-v {
  font-size: 0.88em;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #ffe0a8;
}
.aw-worldlab-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  margin-top: 0.85rem;
}
.aw-worldlab-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.aw-ui button.aw-worldlab-switch,
button.aw-worldlab-switch {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: 36px;
  padding: 0.36rem 0.68rem;
  border-radius: 999px;
  border: 1px solid #486285;
  background: #141c2c;
  color: #f4f7fc;
  font-size: 0.84em;
  font-weight: 600;
  cursor: pointer;
}
.aw-worldlab-switch-badge {
  padding: 0.08rem 0.42rem;
  border-radius: 999px;
  font-size: 0.76em;
  font-weight: 700;
  background: #1c2a3a;
  color: #d8e6f5;
}
.aw-worldlab-switch[aria-checked="true"] .aw-worldlab-switch-badge {
  background: #7be0c3;
  color: #071620;
}
.aw-ui button.aw-worldlab-secondary,
button.aw-worldlab-secondary {
  min-height: 38px;
  padding: 0.45rem 0.88rem;
  border-radius: 999px;
  border: 1px solid #6b87ad;
  background: #141c2c;
  color: #f4f7fc;
  font-weight: 600;
  cursor: pointer;
}
.aw-worldlab-copy-status {
  margin: 0.35rem 0 0;
  min-height: 1.2em;
  font-size: 0.8em;
  color: #bae6fd;
  text-align: end;
}
.aw-ui button.aw-worldlab-primary,
button.aw-worldlab-primary {
  min-height: 38px;
  padding: 0.45rem 1rem;
  border-radius: 999px;
  border: 1px solid #ffc872;
  background: #ffc872;
  color: #0a0d14;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-worldlab-open:focus-visible,
.aw-worldlab-dialog button:focus-visible,
.aw-worldlab-select:focus-visible,
.aw-worldlab-seed-input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
`;
