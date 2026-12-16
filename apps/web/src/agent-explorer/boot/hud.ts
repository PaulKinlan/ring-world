import { createButton } from './guards.ts';
import type { AttachAgentExplorerOptions, ExplorerHudRefs } from './types.ts';

const STYLE_ID = 'aw-agent-explorer-styles';
const styleRefCounts = new WeakMap<Document, number>();

export const AGENT_EXPLORER_CSS = `
.aw-ae-root {
  position: fixed;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
  pointer-events: none;
}
.aw-ae-root[data-open="true"],
.aw-ae-root:has([data-open="true"]),
.aw-ae-root:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ae-root {
  bottom: 64px;
}
:where(body:has(.aw-toast.aw-show)) .aw-ae-root {
  bottom: 108px;
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ae-root {
  bottom: 112px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-ae-root {
  bottom: 116px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-ae-root {
  bottom: 152px;
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-ae-root {
  bottom: 160px;
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-ae-root {
  bottom: 196px;
}
html.aw-clean .aw-ae-root,
body.aw-clean .aw-ae-root,
body:has(.aw-ui.aw-clean) .aw-ae-root,
.aw-ui.aw-clean .aw-ae-root,
.aw-clean .aw-ae-root {
  display: none;
}
.aw-ae-pill,
.aw-ae-drawer {
  pointer-events: auto;
  background: rgba(11, 18, 32, 0.92);
  border: 1px solid rgba(110, 178, 255, 0.38);
  border-radius: 10px;
  color: #f0f6fc;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
}
.aw-ae-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 6px 12px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.aw-ae-pill:hover,
.aw-ae-btn:hover {
  background: rgba(24, 38, 66, 0.96);
  border-color: rgba(126, 200, 255, 0.72);
}
.aw-ae-pill:focus-visible,
.aw-ae-btn:focus-visible,
.aw-ae-chip:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-ae-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #5ef2ff;
  flex: none;
}
.aw-ae-drawer {
  box-sizing: border-box;
  width: min(328px, calc(100vw - 28px));
  width: min(328px, calc(100dvw - 28px));
  max-height: min(560px, calc(100vh - 82px));
  max-height: min(560px, calc(100dvh - 82px));
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 12px;
  line-height: 1.4;
}
.aw-ae-drawer[hidden] {
  display: none;
}
.aw-ae-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ae-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #f4f8ff;
}
.aw-ae-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-ae-btn,
.aw-ae-chip {
  min-height: 30px;
  padding: 4px 9px;
  border-radius: 7px;
  border: 1px solid rgba(140, 185, 240, 0.35);
  background: rgba(18, 30, 52, 0.92);
  color: #eef5ff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.aw-ae-chip[aria-pressed="true"],
.aw-ae-btn[aria-pressed="true"] {
  background: rgba(34, 88, 134, 0.95);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-ae-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.aw-ae-lens-wrap {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  background: rgba(7, 12, 22, 0.78);
  border: 1px solid rgba(120, 165, 220, 0.24);
  border-radius: 8px;
  padding: 8px;
}
.aw-ae-canvas {
  width: 119px;
  height: 119px;
  flex: none;
  border-radius: 6px;
  border: 1px solid rgba(126, 200, 255, 0.35);
  image-rendering: pixelated;
  background: #0b1220;
}
.aw-ae-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.aw-ae-stat {
  color: #d0e2f8;
  font-variant-numeric: tabular-nums;
}
.aw-ae-intent {
  color: #a7e4ff;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.aw-ae-badge {
  display: inline-block;
  align-self: flex-start;
  padding: 2px 6px;
  border-radius: 5px;
  background: rgba(42, 74, 112, 0.85);
  color: #e6f4ff;
  font-size: 11px;
  font-weight: 600;
}
.aw-ae-log {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aw-ae-log li {
  background: rgba(15, 24, 42, 0.85);
  border-left: 2px solid #5ef2ff;
  padding: 4px 7px;
  border-radius: 0 5px 5px 0;
  color: #ddeaf8;
  font-size: 11px;
}
.aw-ae-note {
  margin: 0;
  color: #bfd3ec;
  font-size: 11px;
}
.aw-ae-section-label {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #b7d3f5;
}
.aw-ae-persona-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.aw-ae-perception {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  background: rgba(7, 12, 22, 0.88);
  border: 1px solid rgba(120, 165, 220, 0.28);
  border-radius: 8px;
  padding: 8px;
}
.aw-ae-perception-head {
  grid-column: 1 / -1;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #b7d3f5;
}
.aw-ae-metric {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.aw-ae-metric-full {
  grid-column: 1 / -1;
}
.aw-ae-metric-k {
  font-size: 10px;
  font-weight: 600;
  color: #a9c6e8;
}
.aw-ae-metric-v {
  font-size: 11px;
  font-weight: 600;
  color: #f0f6fc;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.aw-ae-mcp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.aw-ae-copy-btn {
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid #7dd3fc;
  background: #075985;
  color: #f8fafc;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.aw-ae-copy-btn:hover {
  background: #035388;
  border-color: #7dd3fc;
}
.aw-ae-copy-btn:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-ae-circuit-bar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid rgba(126, 200, 255, 0.32);
  background: rgba(11, 24, 42, 0.88);
}
.aw-ae-circuit-bar[hidden] {
  display: none;
}
.aw-ae-circuit-status {
  font-size: 11px;
  font-weight: 600;
  color: #bae6fd;
  font-variant-numeric: tabular-nums;
}
.aw-ae-copy-status {
  font-size: 11px;
  color: #bae6fd;
  min-height: 15px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ae-pill,
  .aw-ae-btn,
  .aw-ae-chip,
  .aw-ae-copy-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ae-drawer,
  .aw-ae-perception,
  .aw-ae-lens-wrap,
  .aw-ae-badge,
  .aw-ae-log li,
  .aw-ae-circuit-bar {
    forced-color-adjust: auto;
    border: 1px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-ae-pill,
  .aw-ae-pill:hover,
  .aw-ae-btn,
  .aw-ae-btn:hover,
  .aw-ae-chip,
  .aw-ae-chip:hover,
  .aw-ae-copy-btn,
  .aw-ae-copy-btn:hover {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-ae-btn:disabled,
  .aw-ae-btn:disabled:hover,
  .aw-ae-chip:disabled,
  .aw-ae-chip:disabled:hover,
  .aw-ae-copy-btn:disabled,
  .aw-ae-copy-btn:disabled:hover {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ae-chip[aria-pressed="true"],
  .aw-ae-chip[aria-pressed="true"]:hover,
  .aw-ae-chip[aria-pressed="true"]:focus-visible,
  .aw-ae-btn[aria-pressed="true"],
  .aw-ae-btn[aria-pressed="true"]:hover,
  .aw-ae-btn[aria-pressed="true"]:focus-visible {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ae-metric-k,
  .aw-ae-metric-v,
  .aw-ae-stat,
  .aw-ae-intent,
  .aw-ae-note,
  .aw-ae-circuit-status,
  .aw-ae-copy-status {
    color: inherit;
  }
  .aw-ae-pill:focus-visible,
  .aw-ae-btn:focus-visible,
  .aw-ae-chip:focus-visible,
  .aw-ae-copy-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

function ensureStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = AGENT_EXPLORER_CSS;
  (doc.head ?? doc.documentElement ?? doc.body)?.appendChild(style);
}

export function releaseStyles(doc: Document): void {
  const next = (styleRefCounts.get(doc) ?? 0) - 1;
  if (next <= 0) {
    styleRefCounts.delete(doc);
    doc.getElementById(STYLE_ID)?.remove();
  } else {
    styleRefCounts.set(doc, next);
  }
}

export function mountAgentExplorerRoot(
  doc: Document,
  refs: ExplorerHudRefs,
  drawer: HTMLElement,
  open: boolean,
  onToggleOpen: () => void,
): void {
  ensureStyles(doc);
  const root = doc.createElement('div');
  root.className = 'aw-ae-root';
  root.dataset.panel = 'agent-explorer';
  const pillBtn = createButton(doc, '', 'aw-ae-pill');
  pillBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  const dot = doc.createElement('span');
  dot.className = 'aw-ae-dot';
  dot.setAttribute('aria-hidden', 'true');
  const pillLabel = doc.createElement('span');
  pillBtn.append(dot, pillLabel);
  pillBtn.addEventListener('click', onToggleOpen);
  root.append(drawer, pillBtn);
  doc.body.appendChild(root);
  refs.root = root;
  refs.pillBtn = pillBtn;
  refs.pillLabel = pillLabel;
}

export async function writeClipboardText(
  text: string,
  safeOpts: AttachAgentExplorerOptions,
  win: Window | undefined,
  doc: Document | undefined,
): Promise<boolean> {
  if (safeOpts.copyText) {
    try {
      await safeOpts.copyText(text);
      return true;
    } catch {
      return false;
    }
  }
  try {
    const clip = win?.navigator?.clipboard;
    if (clip && typeof clip.writeText === 'function') {
      await clip.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand('copy') fallback below.
  }
  if (doc?.body && typeof doc.execCommand === 'function') {
    const ta = doc.createElement('textarea');
    try {
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.setAttribute('aria-hidden', 'true');
      if (ta.style) {
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
      }
      doc.body.appendChild(ta);
      ta.select?.();
      return Boolean(doc.execCommand('copy'));
    } catch {
      return false;
    } finally {
      ta.remove();
    }
  }
  return false;
}
