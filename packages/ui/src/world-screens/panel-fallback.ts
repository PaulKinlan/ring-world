// Accessible plain-panel fallback host for `ui-world-screen-surface` (#4897, design 44).
// Mounts the EXACT SAME live `element` inside an ordinary panel over the view when HTML-in-canvas
// is unavailable, reduced motion / forced colors are active, or explicit `openAsPanel()` is called.
// Zero `innerHTML`, zero `!important`, zero `.aw-ui[hidden]`.

const STYLE_ID = 'aw-world-screen-panel-style';

export const WORLD_SCREEN_PANEL_CSS = `
.aw-ws-panel {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: var(--aw-z-hud-popover, 50);
  max-width: min(92vw, 560px);
  max-height: min(82vh, 520px);
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--aw-line, rgb(255 255 255 / 0.22));
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  color: var(--aw-text, #f3f6fb);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 12px 36px rgb(0 0 0 / 0.48);
  pointer-events: auto;
  overflow: hidden;
}
.aw-ws-panel[hidden] {
  display: none;
}
body:has(.aw-ui.aw-clean) .aw-ws-panel {
  display: none;
}
.aw-ws-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 6px 12px;
  border-bottom: 1px solid var(--aw-line, rgb(255 255 255 / 0.16));
  background: var(--aw-surface-hi, rgb(255 255 255 / 0.05));
}
.aw-ws-panel-title {
  margin: 0;
  font-size: 0.84rem;
  font-weight: 600;
  color: var(--aw-text, #f3f6fb);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-ws-panel-close {
  min-width: 36px;
  min-height: 36px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.28));
  background: var(--aw-control-bg, rgb(255 255 255 / 0.09));
  color: var(--aw-text, #f3f6fb);
  font: inherit;
  font-size: 1rem;
  line-height: 1;
  cursor: pointer;
}
.aw-ws-panel-close:hover {
  background: var(--aw-control-hover, rgb(255 255 255 / 0.18));
}
.aw-ws-panel-close:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
.aw-ws-panel-body {
  padding: 10px 12px 12px;
  overflow: auto;
  overscroll-behavior: contain;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ws-panel,
  .aw-ws-panel-close {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-ws-panel {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ws-panel-close {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-ws-panel-close:hover {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ws-panel-close:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`.trim();

export interface FallbackPanelHandle {
  readonly panelEl: HTMLElement;
  readonly bodyEl: HTMLElement;
  isOpen(): boolean;
  open(): HTMLElement;
  close(): void;
  setSize(widthPx: number, heightPx: number): void;
  dispose(): void;
}

function ensurePanelStyle(doc: Document): void {
  if (!doc || typeof doc.getElementById !== 'function' || !doc.head) return;
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = WORLD_SCREEN_PANEL_CSS;
  doc.head.append(style);
}

/**
 * Creates a plain overlay panel host wrapping `element` directly when HTML-in-canvas is absent
 * or `openAsPanel()` is requested. Disposing removes both the panel and `element` cleanly.
 */
export function createFallbackPanelHost(params: {
  screenId: string;
  element: HTMLElement;
  title: string;
  widthPx: number;
  heightPx: number;
  host?: HTMLElement | null;
  onOpenChange?: (open: boolean) => void;
}): FallbackPanelHandle {
  const { screenId, element, title, host, onOpenChange } = params;
  const doc = element.ownerDocument;
  ensurePanelStyle(doc);

  const panelEl = doc.createElement('div');
  panelEl.className = 'aw-ws-panel';
  panelEl.setAttribute('role', 'region');
  panelEl.setAttribute('aria-label', title);
  panelEl.setAttribute('data-world-screen-panel', screenId);
  panelEl.hidden = true;

  const head = doc.createElement('div');
  head.className = 'aw-ws-panel-head';

  const heading = doc.createElement('p');
  heading.className = 'aw-ws-panel-title';
  heading.textContent = title;

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-ws-panel-close';
  closeBtn.setAttribute('aria-label', `Close ${title}`);
  closeBtn.textContent = '×';

  const bodyEl = doc.createElement('div');
  bodyEl.className = 'aw-ws-panel-body';

  head.append(heading, closeBtn);
  panelEl.append(head, bodyEl);

  let opened = false;
  let disposed = false;

  const applySize = (w: number, h: number): void => {
    if (Number.isFinite(w) && w > 0) bodyEl.style.minWidth = `${Math.min(w, 520)}px`;
    if (Number.isFinite(h) && h > 0) bodyEl.style.minHeight = `${Math.min(h, 420)}px`;
  };
  applySize(params.widthPx, params.heightPx);

  const close = (): void => {
    if (disposed || !opened) return;
    opened = false;
    panelEl.hidden = true;
    onOpenChange?.(false);
  };

  const onCloseClick = (): void => {
    close();
  };

  const onKeyDown = (ev: Event): void => {
    if ((ev as KeyboardEvent).key === 'Escape' && opened) {
      close();
    }
  };

  closeBtn.addEventListener('click', onCloseClick);
  panelEl.addEventListener('keydown', onKeyDown);

  return {
    panelEl,
    bodyEl,
    isOpen(): boolean {
      return opened && !disposed;
    },
    open(): HTMLElement {
      if (disposed) return panelEl;
      const mountTarget = host ?? doc.body;
      if (mountTarget && panelEl.parentNode !== mountTarget) {
        mountTarget.append(panelEl);
      }
      if (typeof element.removeAttribute === 'function') {
        element.removeAttribute('drawable');
      }
      if (element.parentNode !== bodyEl) {
        bodyEl.append(element);
      }
      panelEl.hidden = false;
      if (!opened) {
        opened = true;
        onOpenChange?.(true);
      }
      return panelEl;
    },
    close,
    setSize(widthPx: number, heightPx: number): void {
      applySize(widthPx, heightPx);
    },
    dispose(): void {
      if (disposed) return;
      if (opened) {
        opened = false;
        onOpenChange?.(false);
      }
      disposed = true;
      closeBtn.removeEventListener('click', onCloseClick);
      panelEl.removeEventListener('keydown', onKeyDown);
      if (element.parentNode === bodyEl) {
        element.remove();
      }
      panelEl.remove();
    },
  };
}
