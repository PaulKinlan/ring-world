// Stylesheet for opt-in Survival Cues, Check yourself view, and Blackout screen
// (`docs/design/67-ui-house-style.md`, `docs/design/30-accessibility.md`, #5963).
export const SURVIVAL_STYLE_ID = 'aw-survival-style';

export const SURVIVAL_HUD_CSS = `
.aw-panel.aw-p-survival {
  min-width: 17em;
  max-width: min(23.5em, calc(100vw - 24px));
  max-width: min(23.5em, calc(100dvw - 24px));
  padding: 0.62em 0.8em;
  border-radius: var(--aw-radius, 0.8em);
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.86)));
  background-color: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.86)));
  color: var(--aw-text, #f3f6fb);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.28));
}
.aw-panel.aw-p-survival[hidden],
html.aw-clean .aw-panel.aw-p-survival,
body.aw-clean .aw-panel.aw-p-survival,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-survival,
.aw-ui.aw-clean .aw-panel.aw-p-survival,
.aw-clean .aw-panel.aw-p-survival {
  display: none;
}
.aw-survival-cue-bar {
  display: flex;
  flex-direction: column;
  gap: 0.2em;
  padding: 0.42em 0.56em;
  border-radius: var(--aw-control-radius, 0.48em);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.28));
  color: var(--aw-text, #f3f6fb);
}
.aw-survival-cue-bar[data-cue-level="quarter"] {
  border-style: dashed;
  border-color: var(--aw-warn, #ffb866);
}
.aw-survival-cue-bar[data-cue-level="tenth"] {
  border-width: 2px;
  border-color: var(--aw-bad, #ff8f8f);
}
.aw-survival-cue-bar[hidden] {
  display: none;
}
.aw-survival-cue-top {
  display: flex;
  align-items: center;
  gap: 0.42em;
}
.aw-survival-cue-tier {
  padding: 0.08em 0.42em;
  border-radius: 999px;
  font-size: max(0.75em, 0.6875rem);
  font-weight: 700;
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.28));
  background: #141a28;
  color: var(--aw-text, #f3f6fb);
}
.aw-survival-cue-bar[data-cue-level="quarter"] .aw-survival-cue-tier {
  border-style: dashed;
  border-color: var(--aw-warn, #ffb866);
  color: #ffd089;
}
.aw-survival-cue-bar[data-cue-level="tenth"] .aw-survival-cue-tier {
  border-width: 1.5px;
  border-color: var(--aw-bad, #ff8f8f);
  background: #3d1820;
  color: #ffd4d4;
}
.aw-survival-cue-text {
  font-size: 0.86em;
  font-weight: 700;
  color: var(--aw-text, #f3f6fb);
}
.aw-survival-cue-caption {
  font-size: 0.76em;
  color: var(--aw-dim, #c3ccdc);
}
.aw-survival-launcher-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
  margin-top: 0.35em;
}
.aw-survival-launcher-row[hidden] {
  display: none;
}
.aw-survival-check-card[hidden] {
  display: none;
}
.aw-survival-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
}
.aw-survival-title {
  font-size: 0.9em;
  font-weight: 700;
  color: var(--aw-text, #f3f6fb);
}
.aw-survival-badges {
  display: flex;
  align-items: center;
  gap: 0.32em;
}
.aw-survival-alert {
  padding: 0.12em 0.48em;
  border-radius: 999px;
  font-size: max(0.75em, 0.6875rem);
  font-weight: 700;
  border: 1px solid #485b7a;
  background: #141a28;
  color: var(--aw-good, #86e0a2);
}
.aw-survival-alert[data-alert="advisory"] {
  background: #232a18;
  color: #fde68a;
  border-color: #eab308;
}
.aw-survival-alert[data-alert="warning"] {
  background: #332312;
  color: #ffd089;
  border-color: #f59e0b;
}
.aw-survival-alert[data-alert="critical"] {
  background: #3d1820;
  color: #ffd4d4;
  border-color: #f87171;
}
.aw-survival-shelter {
  font-size: 0.74em;
  font-weight: 600;
  color: #bfe6ff;
}
.aw-survival-env,
.aw-survival-pack {
  margin-top: 0.24em;
  font-size: 0.76em;
  font-variant-numeric: tabular-nums;
  color: var(--aw-dim, #c3ccdc);
}
.aw-survival-meters {
  display: flex;
  flex-direction: column;
  gap: 0.26em;
  margin-top: 0.42em;
}
.aw-survival-meter-row {
  display: grid;
  grid-template-columns: 4.1em 1fr 2.4em 2.7em;
  align-items: center;
  gap: 0.4em;
  font-size: 0.78em;
  font-variant-numeric: tabular-nums;
}
.aw-survival-meter-row[hidden] {
  display: none;
}
.aw-survival-meter-label {
  color: #dbe7f5;
  font-weight: 600;
}
.aw-survival-bar {
  height: 0.42em;
  border-radius: 999px;
  background: #1c2538;
  border: 1px solid #3c4d6b;
  overflow: hidden;
}
.aw-survival-fill {
  height: 100%;
  width: 100%;
  background: var(--aw-good, #86e0a2);
  border-radius: 999px;
}
.aw-survival-fill[data-tier="LOW"] {
  background: var(--aw-accent, #ffc872);
}
.aw-survival-fill[data-tier="CRIT"] {
  background: var(--aw-bad, #ff8f8f);
}
.aw-survival-pct {
  text-align: right;
  color: var(--aw-text, #f3f6fb);
}
.aw-survival-tier {
  text-align: center;
  font-size: 0.85em;
  font-weight: 700;
  color: var(--aw-good, #86e0a2);
}
.aw-survival-tier[data-tier="LOW"] {
  color: #ffd089;
}
.aw-survival-tier[data-tier="CRIT"] {
  color: #ffb8b8;
}
.aw-survival-hazards {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3em;
  margin-top: 0.38em;
}
.aw-survival-hazards[hidden] {
  display: none;
}
.aw-survival-hazard-chip {
  padding: 0.1em 0.44em;
  border-radius: 0.35em;
  background: #3d1820;
  border: 1px solid #f87171;
  color: #ffe2e2;
  font-size: 0.74em;
  font-weight: 700;
}
.aw-survival-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.34em;
  margin-top: 0.44em;
}
.aw-survival-blackout {
  margin-top: 0.42em;
  padding: 0.56em 0.66em;
  border-radius: var(--aw-control-radius, 0.48em);
  background: #0a0d14;
  border: 1px solid var(--aw-bad, #ff8f8f);
  color: var(--aw-text, #f3f6fb);
}
.aw-survival-blackout[hidden] {
  display: none;
}
.aw-survival-blackout-title {
  font-size: 0.9em;
  font-weight: 700;
  color: #ffd4d4;
}
.aw-survival-blackout-note {
  margin-top: 0.2em;
  margin-bottom: 0.42em;
  font-size: 0.78em;
  color: var(--aw-dim, #c3ccdc);
}
.aw-ui button.aw-survival-btn,
button.aw-survival-btn {
  min-height: max(28px, 2.0em);
  padding: 0.24em 0.58em;
  border-radius: var(--aw-control-radius, 0.48em);
  border: 1px solid #596c8c;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-survival-btn[aria-pressed="true"],
button.aw-survival-btn[aria-pressed="true"] {
  border-color: var(--aw-accent, #ffc872);
  background: #232a18;
  background-color: #232a18;
  color: #fde68a;
}
.aw-ui button.aw-survival-btn:hover:not(:disabled),
button.aw-survival-btn:hover:not(:disabled) {
  background: #1f2a40;
  background-color: #1f2a40;
  border-color: var(--aw-accent, #ffc872);
}
.aw-ui button.aw-survival-btn:disabled,
button.aw-survival-btn:disabled {
  background: #1d2433;
  background-color: #1d2433;
  color: #9ba8bf;
  border-color: #3a4559;
  cursor: not-allowed;
}
.aw-ui button.aw-survival-respawn,
button.aw-survival-respawn {
  min-height: max(28px, 2.0em);
  padding: 0.26em 0.68em;
  border-radius: var(--aw-control-radius, 0.48em);
  border: 1px solid #ffd28a;
  background: #f0b65a;
  background-color: #f0b65a;
  color: #0b111c;
  font-size: 0.76em;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-survival-respawn[hidden],
button.aw-survival-respawn[hidden] {
  display: none;
}
.aw-ui button.aw-survival-respawn:hover:not(:disabled),
button.aw-survival-respawn:hover:not(:disabled) {
  background: #ffc872;
  background-color: #ffc872;
}
.aw-ui button.aw-survival-btn:focus-visible,
.aw-ui button.aw-survival-respawn:focus-visible,
button.aw-survival-btn:focus-visible,
button.aw-survival-respawn:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
@media (pointer: coarse) {
  .aw-ui button.aw-survival-btn,
  .aw-ui button.aw-survival-respawn,
  button.aw-survival-btn,
  button.aw-survival-respawn {
    min-height: 44px;
    padding: 0.42em 0.8em;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-panel.aw-p-survival,
  .aw-survival-cue-bar,
  .aw-survival-fill,
  .aw-ui button.aw-survival-btn,
  .aw-ui button.aw-survival-respawn {
    transition: none;
    animation: none;
  }
}
@media (prefers-reduced-transparency: reduce) {
  .aw-panel.aw-p-survival,
  .aw-survival-cue-bar {
    background: #0a0d14;
    background-color: #0a0d14;
  }
}
@media (prefers-contrast: more) {
  .aw-panel.aw-p-survival,
  .aw-survival-cue-bar {
    border-color: rgb(255 255 255 / 0.75);
    color: #ffffff;
  }
  .aw-survival-cue-caption,
  .aw-survival-env,
  .aw-survival-pack {
    color: #e4eaf5;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-survival,
  .aw-survival-cue-bar,
  .aw-survival-blackout,
  .aw-survival-alert,
  .aw-survival-alert[data-alert="advisory"],
  .aw-survival-alert[data-alert="warning"],
  .aw-survival-alert[data-alert="critical"] {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-survival-cue-tier,
  .aw-survival-hazard-chip {
    forced-color-adjust: auto;
    border: 1px solid Highlight;
  }
  .aw-survival-fill {
    background: Highlight;
    forced-color-adjust: none;
  }
  .aw-ui button.aw-survival-btn,
  .aw-ui button.aw-survival-btn:hover:not(:disabled),
  button.aw-survival-btn,
  button.aw-survival-btn:hover:not(:disabled),
  .aw-ui button.aw-survival-respawn,
  .aw-ui button.aw-survival-respawn:hover:not(:disabled),
  button.aw-survival-respawn,
  button.aw-survival-respawn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
  }
  .aw-ui button.aw-survival-btn:hover:not(:disabled),
  button.aw-survival-btn:hover:not(:disabled),
  .aw-ui button.aw-survival-respawn:hover:not(:disabled),
  button.aw-survival-respawn:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ui button.aw-survival-btn:disabled,
  button.aw-survival-btn:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border: 2px solid GrayText;
  }
  .aw-ui button.aw-survival-btn:focus-visible,
  .aw-ui button.aw-survival-respawn:focus-visible,
  button.aw-survival-btn:focus-visible,
  button.aw-survival-respawn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleRefs = new WeakMap<Document, { style: HTMLStyleElement; refs: number }>();

/** Injects the survival stylesheet once per Document using refcounting. */
export function acquireSurvivalHeadStyle(doc: Document): boolean {
  if (!doc || typeof doc.createElement !== 'function') return false;
  const host = doc.head ?? doc.documentElement;
  if (!host) return false;
  const existing = styleRefs.get(doc);
  if (existing) {
    existing.refs += 1;
    if (!existing.style.isConnected) host.appendChild(existing.style);
    return true;
  }
  const byId =
    typeof doc.getElementById === 'function'
      ? (doc.getElementById(SURVIVAL_STYLE_ID) as HTMLStyleElement | null)
      : null;
  if (byId) {
    styleRefs.set(doc, { style: byId, refs: 1 });
    return true;
  }
  const style = doc.createElement('style');
  style.id = SURVIVAL_STYLE_ID;
  style.textContent = SURVIVAL_HUD_CSS;
  host.appendChild(style);
  styleRefs.set(doc, { style, refs: 1 });
  return true;
}

/** Releases one survival stylesheet reference for `doc`, removing the tag at zero. */
export function releaseSurvivalHeadStyle(doc: Document): void {
  const existing = styleRefs.get(doc);
  if (!existing) return;
  existing.refs -= 1;
  if (existing.refs <= 0) {
    existing.style.remove();
    styleRefs.delete(doc);
  }
}
