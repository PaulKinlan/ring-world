import { type SharedRafHandle, subscribeSharedRaf } from '../../shared/raf-loop.ts';
import { DIG_HOW_TO_HINT } from '../excavation-bridge.ts';
import {
  DIG_MISS_LABEL,
  type DigHudCallbacks,
  type DigHudHandles,
  RADIUS_STEP_M,
} from './types.ts';

/** Stylesheet element ID for the ref-counted Terrain Digging HUD rules. */
export const DIGGING_HUD_STYLE_ID = 'aw-digging-hud-styles';

export const DIGGING_HUD_CSS = `
html.aw-clean .aw-digging-hud,
body.aw-clean .aw-digging-hud,
.aw-clean .aw-digging-hud,
body:has(.aw-ui.aw-clean) .aw-digging-hud,
.aw-ui.aw-clean .aw-digging-hud,
html.aw-clean .aw-digging-reticle,
body.aw-clean .aw-digging-reticle,
.aw-clean .aw-digging-reticle,
body:has(.aw-ui.aw-clean) .aw-digging-reticle,
.aw-ui.aw-clean .aw-digging-reticle {
  display: none;
}
.aw-digging-live {
  position: fixed;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.aw-digging-hud {
  position: fixed;
  left: 14px;
  bottom: 64px;
  z-index: var(--aw-z-hud-pill, 15);
  box-sizing: border-box;
  min-width: 0;
  width: min(300px, calc(100dvw - 28px));
  max-width: min(300px, calc(100dvw - 28px));
  overflow-wrap: anywhere;
  overflow-x: hidden;
  padding: 9px 11px;
  border-radius: 10px;
  background: rgba(12, 18, 28, 0.94);
  color: #f0f6fc;
  font: 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  border: 1px solid rgba(147, 197, 253, 0.36);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.48);
  backdrop-filter: blur(6px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])), body:has(.aw-toast.aw-show)) > .aw-digging-hud {
  bottom: 116px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) > .aw-digging-hud {
  bottom: 148px;
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) > .aw-digging-hud {
  bottom: 168px;
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) > .aw-digging-hud {
  bottom: 196px;
}
.aw-ui .aw-area .aw-digging-hud,
.aw-area .aw-digging-hud {
  position: static;
  left: auto;
  right: auto;
  bottom: auto;
  pointer-events: auto;
  min-width: 0;
  width: min(300px, calc(100dvw - 24px));
  max-width: 100%;
  overflow-x: hidden;
}
.aw-digging-hint {
  margin: 0 0 6px;
  font: 500 11px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #cbd5e1;
}
.aw-digging-hud[hidden] {
  display: none;
}
.aw-digging-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 2px 8px;
  margin-bottom: 6px;
}
.aw-digging-shortcut {
  font-size: 11px;
  color: #cbd5e1;
  min-width: 0;
  max-width: 100%;
}
.aw-digging-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}
.aw-digging-btn {
  appearance: none;
  min-height: 28px;
  max-width: 100%;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid rgba(147, 197, 253, 0.42);
  background: rgba(20, 34, 56, 0.94);
  color: #f0f6fc;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  white-space: normal;
  text-align: center;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-digging-btn:hover:not(:disabled) {
  background: rgba(30, 52, 86, 0.96);
  border-color: rgba(125, 211, 252, 0.85);
}
.aw-digging-btn[aria-pressed="true"] {
  background: #0e6f8c;
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-digging-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.aw-digging-btn:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-digging-radius {
  align-self: center;
  min-width: 3.4em;
  text-align: center;
  font-variant-numeric: tabular-nums;
  color: #e2e8f0;
}
.aw-digging-strata {
  font: 600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  margin-bottom: 4px;
}
.aw-digging-counts {
  font-size: 11px;
  color: #cbd5e1;
  margin-bottom: 3px;
  font-variant-numeric: tabular-nums;
}
.aw-digging-status {
  font-size: 11.5px;
  color: #f8fafc;
}
.aw-digging-reticle {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  z-index: 9;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  user-select: none;
}
.aw-digging-reticle[hidden] {
  display: none;
}
.aw-digging-reticle-ring {
  position: relative;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 2px solid rgba(226, 232, 240, 0.72);
  box-shadow: 0 0 0 1px rgba(10, 15, 24, 0.75);
  transition: border-color 110ms ease, transform 110ms ease, box-shadow 110ms ease;
}
.aw-digging-reticle-dot {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 4px;
  height: 4px;
  transform: translate(-50%, -50%);
  border-radius: 999px;
  background: rgba(248, 250, 252, 0.92);
  box-shadow: 0 0 2px rgba(0, 0, 0, 0.8);
}
/* The three states differ by shape and size as well as colour (#4830):
   can dig = a larger solid ring with a filled centre; can't reach = a small dashed ring
   struck through; bedrock = a square with a bar across it. */
.aw-digging-reticle-ring::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  width: 0;
  height: 3px;
  border-radius: 2px;
  background: currentColor;
  transform: translate(-50%, -50%);
}
.aw-digging-reticle[data-state="hit"] .aw-digging-reticle-ring {
  width: 34px;
  height: 34px;
  border-width: 3px;
  border-color: #7ee7ff;
  box-shadow: 0 0 0 1px rgba(10, 15, 24, 0.8), 0 0 10px rgba(126, 231, 255, 0.45);
  animation: aw-digging-reticle-in 140ms ease-out;
}
.aw-digging-reticle[data-state="hit"] .aw-digging-reticle-dot {
  width: 10px;
  height: 10px;
  background: #7ee7ff;
}
.aw-digging-reticle[data-state="foundation"] .aw-digging-reticle-ring {
  border-color: #fbbf24;
  border-width: 3px;
  border-radius: 5px;
  color: #fbbf24;
}
.aw-digging-reticle[data-state="foundation"] .aw-digging-reticle-ring::after {
  width: 14px;
  height: 4px;
}
.aw-digging-reticle[data-state="foundation"] .aw-digging-reticle-dot {
  display: none;
}
.aw-digging-reticle[data-state="miss"] .aw-digging-reticle-ring {
  border-color: rgba(226, 232, 240, 0.8);
  border-style: dashed;
  color: rgba(226, 232, 240, 0.9);
}
.aw-digging-reticle[data-state="miss"] .aw-digging-reticle-ring::after {
  width: 30px;
  height: 2px;
  transform: translate(-50%, -50%) rotate(-45deg);
  box-shadow: 0 0 0 1px rgba(10, 15, 24, 0.7);
}
.aw-digging-reticle[data-state="miss"] .aw-digging-reticle-dot {
  display: none;
}
@keyframes aw-digging-reticle-in {
  from { transform: scale(0.7); }
  to { transform: scale(1); }
}
.aw-digging-reticle[data-flash="true"] .aw-digging-reticle-ring {
  transform: scale(1.38);
  border-color: #ffffff;
  box-shadow: 0 0 0 2px rgba(126, 231, 255, 0.9), 0 0 16px rgba(126, 231, 255, 0.85);
}
.aw-digging-reticle-label {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(12, 18, 28, 0.84);
  border: 1px solid rgba(147, 197, 253, 0.32);
  color: #f0f6fc;
  font: 600 12.5px/1.3 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.65);
}
.aw-digging-reticle[data-state="miss"] .aw-digging-reticle-label {
  color: #cbd5e1;
  border-color: rgba(148, 163, 184, 0.28);
}
.aw-digging-reticle[data-state="foundation"] .aw-digging-reticle-label {
  color: #fde68a;
  border-color: rgba(251, 191, 36, 0.45);
}
@media (max-width: 600px) {
  .aw-digging-hud {
    left: 10px;
    right: 10px;
    min-width: 0;
    max-width: calc(100vw - 20px);
  }
  .aw-digging-btn {
    min-height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-digging-btn,
  .aw-digging-reticle-ring {
    transition: none;
  }
  .aw-digging-reticle[data-flash="true"] .aw-digging-reticle-ring {
    transform: none;
  }
  .aw-digging-reticle[data-state="hit"] .aw-digging-reticle-ring {
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-digging-hud,
  .aw-digging-strata,
  .aw-digging-reticle-label {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-digging-reticle-ring,
  .aw-digging-reticle[data-state] .aw-digging-reticle-ring {
    forced-color-adjust: auto;
    border-color: CanvasText;
    color: CanvasText;
    box-shadow: none;
  }
  .aw-digging-reticle[data-state="hit"] .aw-digging-reticle-dot {
    background: CanvasText;
  }
  .aw-digging-reticle-dot {
    forced-color-adjust: auto;
    background: CanvasText;
    box-shadow: none;
  }
  .aw-digging-shortcut,
  .aw-digging-hint,
  .aw-digging-radius,
  .aw-digging-counts,
  .aw-digging-status {
    color: CanvasText;
  }
  .aw-digging-btn,
  .aw-digging-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-digging-btn[aria-pressed="true"],
  .aw-digging-btn[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-digging-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-digging-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const diggingStyleRefCounts = new WeakMap<Document, number>();

function acquireDiggingStyles(doc: Document | undefined): boolean {
  if (!doc || typeof doc.createElement !== 'function') return false;
  const target = doc.head ?? doc.documentElement;
  if (!target || typeof target.appendChild !== 'function') return false;
  const prev = diggingStyleRefCounts.get(doc) ?? 0;
  diggingStyleRefCounts.set(doc, prev + 1);
  if (
    prev === 0 &&
    (typeof doc.getElementById !== 'function' || !doc.getElementById(DIGGING_HUD_STYLE_ID))
  ) {
    const style = doc.createElement('style');
    style.id = DIGGING_HUD_STYLE_ID;
    style.textContent = DIGGING_HUD_CSS;
    target.appendChild(style);
  }
  return true;
}

function releaseDiggingStyles(doc: Document | undefined): void {
  if (!doc) return;
  const count = diggingStyleRefCounts.get(doc) ?? 0;
  if (count <= 0) return;
  if (count === 1) {
    diggingStyleRefCounts.delete(doc);
    if (typeof doc.getElementById === 'function') {
      doc.getElementById(DIGGING_HUD_STYLE_ID)?.remove();
    }
  } else {
    diggingStyleRefCounts.set(doc, count - 1);
  }
}

export function mountDiggingHud(
  doc: Document,
  win: Window | undefined,
  callbacks: DigHudCallbacks,
): DigHudHandles {
  let hasHudStyles = acquireDiggingStyles(doc);
  let mountObserver: MutationObserver | null = null;
  let reticleRaf: SharedRafHandle | null = null;

  const liveEl = doc.createElement('div');
  liveEl.className = 'aw-digging-live';
  liveEl.setAttribute('role', 'status');
  liveEl.setAttribute('aria-live', 'polite');
  liveEl.setAttribute('aria-atomic', 'true');
  doc.body.append(liveEl);

  const pill = doc.createElement('section');
  pill.className = 'aw-digging-hud';
  pill.setAttribute('aria-label', 'Terrain Digging Controls');
  pill.hidden = !callbacks.isPanelOpen();

  const header = doc.createElement('div');
  header.className = 'aw-digging-head';
  const title = doc.createElement('strong');
  title.textContent = 'Terrain Digging';
  const shortcut = doc.createElement('span');
  shortcut.className = 'aw-digging-shortcut';
  shortcut.textContent = 'Q carve · Shift+Q panel';
  header.append(title, shortcut);
  pill.append(header);

  const hintEl = doc.createElement('p');
  hintEl.className = 'aw-digging-hint';
  hintEl.setAttribute('data-dig-hint', 'true');
  hintEl.textContent = DIG_HOW_TO_HINT;
  pill.append(hintEl);

  const makeHudBtn = (
    label: string,
    onClick: () => void,
    ariaLabel?: string,
  ): HTMLButtonElement => {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-digging-btn';
    btn.textContent = label;
    if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
    btn.addEventListener('click', (ev: Event) => {
      if ((ev as MouseEvent).detail > 0) btn.blur?.();
      onClick();
    });
    return btn;
  };

  const row = doc.createElement('div');
  row.className = 'aw-digging-row';
  const kindBtn = makeHudBtn('dig', callbacks.onCycleKind);
  const radDownBtn = makeHudBtn(
    '-',
    () => callbacks.onStepRadius(-RADIUS_STEP_M),
    'Decrease brush radius',
  );
  const radSpan = doc.createElement('span');
  radSpan.className = 'aw-digging-radius';
  const radUpBtn = makeHudBtn(
    '+',
    () => callbacks.onStepRadius(RADIUS_STEP_M),
    'Increase brush radius',
  );
  row.append(kindBtn, radDownBtn, radSpan, radUpBtn);
  pill.append(row);

  const actions = doc.createElement('div');
  actions.className = 'aw-digging-row';
  const applyBtn = makeHudBtn('Apply (Q)', callbacks.onApply);
  const undoBtn = makeHudBtn('Undo', callbacks.onUndo);
  const seamBtn = makeHudBtn('Seam Grid: Off', callbacks.onToggleSeam);
  seamBtn.setAttribute('aria-pressed', 'false');
  const clearBtn = makeHudBtn('Reset', callbacks.onReset);
  actions.append(applyBtn, undoBtn, seamBtn, clearBtn);
  pill.append(actions);

  const strataEl = doc.createElement('div');
  strataEl.className = 'aw-digging-strata';
  strataEl.setAttribute('data-dig-strata', 'true');
  const countsEl = doc.createElement('div');
  countsEl.className = 'aw-digging-counts';
  const statusEl = doc.createElement('div');
  statusEl.className = 'aw-digging-status';
  pill.append(strataEl, countsEl, statusEl);

  const attachToArea = (): boolean => {
    // Play controls together on the right (#4827): the brush opens in the right column,
    // directly under Walk / Fly / Craft (or under the Tools dock when those are elsewhere).
    const right = doc.querySelector?.('.aw-area.aw-top-right');
    if (right) {
      const above =
        right.querySelector?.(':scope > .aw-p-mode') ??
        right.querySelector?.(':scope > .aw-p-tool-dock');
      if (above) above.after(pill);
      else right.append(pill);
      return true;
    }
    const area =
      doc.querySelector?.('.aw-area.aw-bottom-left') ??
      doc.querySelector?.('.aw-area.aw-bottom-right');
    if (!area) return false;
    area.append(pill);
    return true;
  };

  let mounted = true;
  if (!attachToArea()) {
    doc.body.append(pill);
    if (typeof MutationObserver !== 'undefined') {
      const obsMut = new MutationObserver(() => {
        if (callbacks.isStopped() || !mounted) {
          obsMut.disconnect();
          mountObserver = null;
          return;
        }
        if (attachToArea()) {
          obsMut.disconnect();
          mountObserver = null;
        }
      });
      obsMut.observe(doc.body, { childList: true, subtree: true });
      mountObserver = obsMut;
    }
  }

  const reticle = doc.createElement('div');
  reticle.className = 'aw-digging-reticle';
  reticle.setAttribute('data-dig-reticle', 'true');
  reticle.setAttribute('data-state', 'miss');
  reticle.setAttribute('data-flash', 'false');
  reticle.setAttribute('aria-hidden', 'true');
  reticle.hidden = !callbacks.isPanelOpen();

  const ringEl = doc.createElement('div');
  ringEl.className = 'aw-digging-reticle-ring';
  const dotEl = doc.createElement('div');
  dotEl.className = 'aw-digging-reticle-dot';
  ringEl.append(dotEl);

  const labelEl = doc.createElement('div');
  labelEl.className = 'aw-digging-reticle-label';
  labelEl.setAttribute('data-dig-reticle-label', 'true');
  labelEl.textContent = DIG_MISS_LABEL;

  reticle.append(ringEl, labelEl);
  doc.body.append(reticle);

  if (
    win &&
    typeof win.requestAnimationFrame === 'function' &&
    typeof win.cancelAnimationFrame === 'function'
  ) {
    reticleRaf = subscribeSharedRaf(
      () => {
        if (!callbacks.isStopped() && callbacks.isPanelOpen()) callbacks.onReticleFrame();
      },
      {
        win,
        doc,
        intervalMs: 120,
        startPaused: !callbacks.isPanelOpen(),
      },
    );
  }

  return {
    liveRegionEl: liveEl,
    hudRootEl: pill,
    hudStrataEl: strataEl,
    hudStatusEl: statusEl,
    hudKindEl: kindBtn,
    hudRadiusEl: radSpan,
    hudCountsEl: countsEl,
    hudSeamBtn: seamBtn,
    reticleEl: reticle,
    reticleLabelEl: labelEl,
    reticleRaf,
    unmount(): void {
      mounted = false;
      mountObserver?.disconnect();
      mountObserver = null;
      reticleRaf?.dispose();
      reticleRaf = null;
      reticle.remove();
      pill.remove();
      liveEl.remove();
      if (hasHudStyles) {
        hasHudStyles = false;
        releaseDiggingStyles(doc);
      }
    },
  };
}
