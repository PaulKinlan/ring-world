// Expedition traces (#5986): shared styles and tiny DOM helpers for the cue, the follow panel
// and the author panel. Text is only ever set with `textContent`.

const TRACE_PANEL_STYLE_ID = 'aw-traces-style';

const TRACE_STYLE = `
.aw-traces-cue,.aw-traces,.aw-traces-launch{box-sizing:border-box;pointer-events:auto;
  font:13px/1.4 system-ui,sans-serif;color:#e2e8f0;background:rgb(11 15 22 / .88);
  border:1px solid rgb(148 163 184 / .35);border-radius:10px}
.aw-traces-cue{position:fixed;left:50%;bottom:88px;transform:translateX(-50%);
  z-index:var(--aw-z-hud-pill, 15);display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;
  max-width:min(420px,calc(100dvw - 24px));padding:6px 10px}
.aw-traces-cue p{margin:0;flex:1 1 180px}
.aw-traces-launch{position:fixed;left:12px;bottom:88px;z-index:var(--aw-z-hud-pill, 15);
  min-height:32px;padding:4px 10px;cursor:pointer}
.aw-traces{position:fixed;right:12px;bottom:88px;z-index:var(--aw-z-hud-popover, 50);
  width:min(340px,calc(100dvw - 24px));max-height:min(70dvh,560px);overflow-y:auto;
  overscroll-behavior:contain;padding:8px 12px}
.aw-traces h2{margin:0 0 4px;font-size:14px;font-weight:650;color:#f8fafc}
.aw-traces p{margin:4px 0}
.aw-traces ul,.aw-traces ol{margin:4px 0;padding-left:18px}
.aw-traces .aw-traces-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.aw-traces .aw-traces-muted{color:#cbd5e1}
.aw-traces [role=status]{min-height:1.4em;color:#fde68a}
.aw-traces label{display:flex;gap:6px;align-items:center;margin:4px 0}
.aw-traces h3{margin:8px 0 2px;font-size:13px;font-weight:600}
.aw-traces summary{min-height:32px;display:flex;align-items:center;cursor:pointer}
.aw-traces-cue button,.aw-traces button,.aw-traces select{min-height:32px;min-width:32px;
  padding:4px 10px;font:inherit;color:inherit;cursor:pointer;background:rgb(30 41 59 / .9);
  border:1px solid rgb(148 163 184 / .45);border-radius:7px}
.aw-traces button[aria-pressed=true]{border-color:#fbbf24;background:rgb(251 191 36 / .16)}
.aw-traces button:disabled{opacity:.45;cursor:default}
.aw-traces-cue button:focus-visible,.aw-traces button:focus-visible,.aw-traces select:focus-visible,
.aw-traces-launch:focus-visible,.aw-traces h2:focus-visible,.aw-traces summary:focus-visible{outline:2px solid #fbbf24;outline-offset:2px}
.aw-traces-cue[hidden],.aw-traces[hidden],.aw-traces-launch[hidden],.aw-traces [hidden]{display:none}
html.aw-clean .aw-traces-cue,body.aw-clean .aw-traces-cue,body:has(.aw-ui.aw-clean) .aw-traces-cue,
html.aw-clean .aw-traces-launch,body.aw-clean .aw-traces-launch,body:has(.aw-ui.aw-clean) .aw-traces-launch,
html.aw-clean .aw-traces,body.aw-clean .aw-traces,body:has(.aw-ui.aw-clean) .aw-traces{display:none}
@media (pointer: coarse){
  .aw-traces-cue button,.aw-traces button,.aw-traces select,.aw-traces summary,.aw-traces-launch{min-height:44px;min-width:44px}
}
@media (prefers-reduced-motion: reduce){
  .aw-traces-cue,.aw-traces,.aw-traces-launch{transition:none;animation:none}
}
@media (forced-colors: active){
  .aw-traces-cue,.aw-traces,.aw-traces-launch{border:1px solid CanvasText;background:Canvas;color:CanvasText}
  .aw-traces-cue button,.aw-traces button,.aw-traces select{border:1px solid ButtonText}
  .aw-traces-cue button:focus-visible,.aw-traces button:focus-visible,.aw-traces select:focus-visible,
  .aw-traces-launch:focus-visible{outline:2px solid Highlight}
}
`;

export function ensureTraceStyle(doc: Document): void {
  if (doc.getElementById(TRACE_PANEL_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = TRACE_PANEL_STYLE_ID;
  style.textContent = TRACE_STYLE;
  doc.head.append(style);
}

export function makeButton(doc: Document, label: string, action: string): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.dataset.action = action;
  return b;
}

export function makeText<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  text: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}

/** Non-modal dialog shell: a heading, a body, a live status line; Escape closes it. */
interface TraceDialogShell {
  readonly root: HTMLElement;
  readonly heading: HTMLHeadingElement;
  readonly body: HTMLElement;
  readonly status: HTMLElement;
  open(title: string): void;
  close(): void;
  isOpen(): boolean;
  remove(): void;
}

export function mountDialogShell(
  doc: Document,
  id: string,
  onEscape: () => void,
): TraceDialogShell {
  ensureTraceStyle(doc);
  const root = doc.createElement('section');
  root.className = 'aw-traces';
  root.id = id;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'false');
  root.hidden = true;
  const heading = doc.createElement('h2');
  heading.id = `${id}-title`;
  heading.tabIndex = -1;
  root.setAttribute('aria-labelledby', heading.id);
  const body = doc.createElement('div');
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  root.append(heading, body, status);
  doc.body.append(root);

  let returnFocus: HTMLElement | null = null;
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    onEscape();
  });

  const shell: TraceDialogShell = {
    root,
    heading,
    body,
    status,
    open(title) {
      heading.textContent = title;
      if (root.hidden) {
        const active = doc.activeElement;
        returnFocus = active && active !== doc.body ? (active as HTMLElement) : null;
        root.hidden = false;
        try {
          heading.focus({ preventScroll: true });
        } catch {
          // Headless documents may not support focus options.
        }
      }
    },
    close() {
      if (root.hidden) return;
      root.hidden = true;
      status.textContent = '';
      const back = returnFocus;
      returnFocus = null;
      if (back?.isConnected) {
        try {
          back.focus({ preventScroll: true });
        } catch {
          // Ignore focus failures on detached elements.
        }
      }
    },
    isOpen: () => !root.hidden,
    remove() {
      root.remove();
    },
  };
  return shell;
}
