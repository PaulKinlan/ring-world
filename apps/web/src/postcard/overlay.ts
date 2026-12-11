// Floating translucent Postcard pill and popover mounted strictly under `?flags=postcard` (#251).
// Visually aligns beside `@arcward/ui`'s top-right `Share` pill without editing shared UI files.
import { obs } from '@arcward/obs';
import { type CapturedFrame, captureCanvasFrame, type FrameCaptureProvider } from './capture.ts';
import {
  composePostcardBlob,
  formatPostcardCaption,
  MAX_POSTCARD_DIM_PX,
  type PostcardCaptionInput,
  postcardFilename,
} from './compose.ts';

const STYLE_ID = 'aw-postcard-style';
const TOAST_MS = 4500;

/** Window event dispatched after a postcard capture succeeds. */
export const POSTCARD_CAPTURED_EVENT = 'arcward:postcard';

export interface PostcardCapturedEventDetail {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly url: string;
}

/** Scoped zero-`!important` stylesheet for `?flags=postcard` (live 4-panel `.aw-top-right` clearance + 390×844 mobile + 4-selector Clean View + forced-colors). */
export const POSTCARD_OVERLAY_CSS = `
.aw-postcard-host {
  position: fixed;
  top: 60px;
  right: 12px;
  z-index: 15;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
  box-sizing: border-box;
  font: 13px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: rgb(242 245 250 / 0.95);
}
.aw-postcard-host[hidden],
html.aw-clean .aw-postcard-host,
body.aw-clean .aw-postcard-host,
.aw-clean .aw-postcard-host,
.aw-ui.aw-clean .aw-postcard-host,
body:has(.aw-ui.aw-clean) .aw-postcard-host {
  display: none;
}
.aw-postcard-pill,
.aw-postcard-popover,
.aw-postcard-toast {
  pointer-events: auto;
  box-sizing: border-box;
  background: rgb(10 13 20 / 0.78);
  border: 1px solid rgb(255 255 255 / 0.14);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.36);
  color: inherit;
}
.aw-postcard-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  padding: 0.54em 0.95em;
  border-radius: 999px;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}
.aw-postcard-pill:hover:not(:disabled) { background: rgb(22 28 40 / 0.88); }
.aw-postcard-pill:focus-visible,
.aw-postcard-action:focus-visible,
.aw-postcard-link:focus-visible,
.aw-postcard-check input:focus-visible {
  outline: 2px solid #e8b86d;
  outline-offset: 2px;
}
.aw-postcard-popover {
  width: min(272px, calc(100dvw - 24px));
  max-width: calc(100vw - 24px);
  max-height: max(180px, calc(100vh - 280px));
  overflow-y: auto;
  padding: 12px 14px;
  border-radius: 12px;
  background: rgb(10 13 20 / 0.92);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.aw-postcard-popover[hidden] { display: none; }
.aw-postcard-preview-line {
  font-size: 11px;
  color: rgb(208 216 230 / 0.78);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 6px 8px;
  border-radius: 6px;
  background: rgb(255 255 255 / 0.05);
  border: 1px solid rgb(255 255 255 / 0.08);
}
.aw-postcard-check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  cursor: pointer;
  user-select: none;
}
.aw-postcard-check input {
  margin: 0;
  accent-color: #e8b86d;
}
.aw-postcard-hint {
  margin-left: auto;
  font-size: 11px;
  color: rgb(198 208 224 / 0.62);
}
.aw-postcard-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 12px;
  border: 1px solid rgb(232 184 109 / 0.55);
  border-radius: 8px;
  background: rgb(232 184 109 / 0.18);
  color: rgb(252 242 224);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-postcard-action:hover:not(:disabled) { background: rgb(232 184 109 / 0.28); }
.aw-postcard-action:disabled { opacity: 0.6; cursor: progress; }
.aw-postcard-kbd {
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgb(255 255 255 / 0.12);
  font-weight: 500;
}
.aw-postcard-link {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid rgb(255 255 255 / 0.18);
  background: rgb(0 0 0 / 0.35);
  color: inherit;
  font: 11px/1.3 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
.aw-postcard-link[hidden] { display: none; }
.aw-postcard-toast {
  display: flex;
  align-items: center;
  gap: 9px;
  max-width: min(290px, calc(100dvw - 24px));
  padding: 7px 10px;
  border-radius: 10px;
  background: rgb(10 13 20 / 0.94);
  font-size: 12px;
}
.aw-postcard-toast[hidden] { display: none; }
.aw-postcard-thumb {
  width: 52px;
  height: 30px;
  object-fit: cover;
  border-radius: 4px;
  border: 1px solid rgb(255 255 255 / 0.16);
  flex-shrink: 0;
}
.aw-postcard-thumb[hidden] { display: none; }
:where(body:has(.aw-p-help:not([hidden]))) .aw-postcard-host,
:where(body:has(.aw-ac-host:not([hidden]))) .aw-postcard-host {
  top: 108px;
}
:where(body:has(.aw-p-options:not([hidden]))) .aw-postcard-host,
:where(body:has(.aw-ac-host:not([hidden])):has(.aw-p-help:not([hidden]))) .aw-postcard-host {
  top: 156px;
}
:where(body:has(.aw-p-tool-dock:not([hidden]))) .aw-postcard-host,
:where(body:has(.aw-ac-host:not([hidden])):has(.aw-p-options:not([hidden]))) .aw-postcard-host {
  top: 204px;
}
:where(body:has(.aw-ac-host:not([hidden])):has(.aw-p-tool-dock:not([hidden]))) .aw-postcard-host {
  top: 248px;
}
@media (max-width: 600px) {
  .aw-postcard-host {
    right: 12px;
    left: 12px;
    max-width: calc(100vw - 24px);
  }
  .aw-postcard-popover {
    width: 100%;
    max-width: calc(100vw - 24px);
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-postcard-popover {
  max-height: max(180px, calc(100vh - 380px));
}
:where(body:has(.aw-toast.aw-show)) .aw-postcard-popover,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-postcard-popover {
  max-height: max(180px, calc(100vh - 448px));
}
@media (prefers-reduced-motion: reduce) {
  .aw-postcard-pill,
  .aw-postcard-action {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-postcard-host,
  .aw-postcard-pill,
  .aw-postcard-popover,
  .aw-postcard-preview-line,
  .aw-postcard-action,
  .aw-postcard-link,
  .aw-postcard-toast {
    forced-color-adjust: auto;
  }
  .aw-postcard-popover,
  .aw-postcard-preview-line,
  .aw-postcard-link,
  .aw-postcard-toast {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-postcard-hint,
  .aw-postcard-kbd {
    color: CanvasText;
  }
  .aw-postcard-pill,
  .aw-postcard-pill:hover:not(:disabled),
  .aw-postcard-action,
  .aw-postcard-action:hover:not(:disabled) {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-postcard-pill:hover:not(:disabled),
  .aw-postcard-action:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-postcard-pill:disabled,
  .aw-postcard-action:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-postcard-pill:focus-visible,
  .aw-postcard-action:focus-visible,
  .aw-postcard-link:focus-visible,
  .aw-postcard-check input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = POSTCARD_OVERLAY_CSS;

export interface PostcardCaptureResult {
  readonly blob: Blob;
  readonly filename: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly via: CapturedFrame['via'];
  readonly clipboardCopied: boolean;
}

export interface PostcardOverlayOptions {
  readonly canvas: HTMLCanvasElement;
  readonly readCaptionInput: () => PostcardCaptionInput;
  readonly container?: HTMLElement;
  readonly provider?: FrameCaptureProvider;
  /** True when `provider` performs native-resolution rendering at the requested scale (`1×`/`2×`). */
  readonly nativeScaleCapture?: boolean;
  /** Fall back to `captureStream()` if `provider` rejects. Default false. */
  readonly fallbackOnProviderError?: boolean;
  readonly copyText?: (text: string) => Promise<void>;
  readonly downloadBlob?: (blob: Blob, filename: string) => void;
  readonly onExitPointerLock?: () => void;
}

export interface PostcardOverlayHandle {
  readonly element: HTMLElement;
  capture(): Promise<PostcardCaptureResult | null>;
  dispose(): void;
}

function cameraIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const body = document.createElementNS(ns, 'path');
  body.setAttribute(
    'd',
    'M2.2 5.2A1.4 1.4 0 0 1 3.6 3.8h1.5l.9-1.3h4l.9 1.3h1.5a1.4 1.4 0 0 1 1.4 1.4v6.4A1.4 1.4 0 0 1 12.4 13H3.6a1.4 1.4 0 0 1-1.4-1.4V5.2Z',
  );
  const lens = document.createElementNS(ns, 'circle');
  lens.setAttribute('cx', '8');
  lens.setAttribute('cy', '8.3');
  lens.setAttribute('r', '2.4');
  svg.append(body, lens);
  return svg;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el =
    target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return el.isContentEditable;
}

function defaultDownload(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  // Defer revocation one turn so Chromium finishes queueing the download stream.
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** Mounts the floating Postcard trigger pill, options popover, `P` shortcut, and confirmation toast. */
export function mountPostcardOverlay(options: PostcardOverlayOptions): PostcardOverlayHandle {
  const doc = options.canvas.ownerDocument;
  const parent = options.container ?? doc.body;

  let styleEl = doc.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = CSS;
    styleEl.dataset.refCount = '1';
    doc.head.append(styleEl);
  } else {
    const prev = Number(styleEl.dataset.refCount ?? '1');
    styleEl.dataset.refCount = String((Number.isFinite(prev) && prev >= 0 ? prev : 1) + 1);
  }

  const host = doc.createElement('div');
  host.className = 'aw-postcard-host';
  host.dataset.awPostcard = 'true';

  const trigger = doc.createElement('button');
  trigger.type = 'button';
  trigger.className = 'aw-postcard-pill';
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.title = 'Save a clean postcard screenshot (P)';
  const triggerLabel = doc.createElement('span');
  triggerLabel.textContent = 'Postcard';
  trigger.append(cameraIcon(), triggerLabel);

  const popover = doc.createElement('div');
  popover.className = 'aw-postcard-popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Postcard capture options');
  popover.hidden = true;

  const previewLine = doc.createElement('div');
  previewLine.className = 'aw-postcard-preview-line';

  const captionLabel = doc.createElement('label');
  captionLabel.className = 'aw-postcard-check';
  const captionInput = doc.createElement('input');
  captionInput.type = 'checkbox';
  captionInput.checked = true;
  const captionText = doc.createElement('span');
  captionText.textContent = 'Include address caption';
  captionLabel.append(captionInput, captionText);

  const scaleLabel = doc.createElement('label');
  scaleLabel.className = 'aw-postcard-check';
  scaleLabel.title = options.nativeScaleCapture
    ? 'Renders one unobstructed frame at 2× resolution (capped at 4096 px)'
    : 'Upscales the captured canvas frame 2× (capped at 4096 px)';
  const scaleInput = doc.createElement('input');
  scaleInput.type = 'checkbox';
  scaleInput.checked = false;
  const scaleText = doc.createElement('span');
  scaleText.textContent = options.nativeScaleCapture ? 'Render at 2× quality' : 'Export at 2× size';
  const scaleHint = doc.createElement('span');
  scaleHint.className = 'aw-postcard-hint';
  scaleHint.textContent = options.nativeScaleCapture ? '2× GPU' : 'upscale';
  scaleLabel.append(scaleInput, scaleText, scaleHint);

  const actionBtn = doc.createElement('button');
  actionBtn.type = 'button';
  actionBtn.className = 'aw-postcard-action';
  const actionText = doc.createElement('span');
  actionText.textContent = 'Save postcard';
  const actionKbd = doc.createElement('span');
  actionKbd.className = 'aw-postcard-kbd';
  actionKbd.textContent = 'P';
  actionBtn.append(actionText, actionKbd);

  const fallbackLink = doc.createElement('input');
  fallbackLink.type = 'text';
  fallbackLink.readOnly = true;
  fallbackLink.className = 'aw-postcard-link';
  fallbackLink.setAttribute('aria-label', 'Postcard share link');
  fallbackLink.hidden = true;

  popover.append(previewLine, captionLabel, scaleLabel, actionBtn, fallbackLink);

  const toast = doc.createElement('div');
  toast.className = 'aw-postcard-toast';
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  toast.hidden = true;
  const thumb = doc.createElement('img');
  thumb.className = 'aw-postcard-thumb';
  thumb.alt = '';
  thumb.hidden = true;
  const toastMsg = doc.createElement('span');
  toast.append(thumb, toastMsg);

  host.append(trigger, popover, toast);
  parent.append(host);

  let open = false;
  let busy = false;
  let disposed = false;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let thumbUrl: string | undefined;

  const revokeThumb = () => {
    if (!thumbUrl) return;
    const url = thumbUrl;
    thumbUrl = undefined;
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore object URL revocation failures during teardown.
    }
    thumb.removeAttribute('src');
    thumb.hidden = true;
  };

  const showToast = (message: string, blob?: Blob) => {
    if (disposed) return;
    clearTimeout(toastTimer);
    revokeThumb();
    toastMsg.textContent = message;
    if (blob) {
      thumbUrl = URL.createObjectURL(blob);
      thumb.src = thumbUrl;
      thumb.hidden = false;
    }
    toast.hidden = false;
    toastTimer = setTimeout(() => {
      toast.hidden = true;
      revokeThumb();
      toastTimer = undefined;
    }, TOAST_MS);
  };

  const refreshPreview = () => {
    try {
      const caption = formatPostcardCaption(options.readCaptionInput());
      previewLine.textContent = captionInput.checked
        ? caption.subtitle
          ? `${caption.title} · ${caption.subtitle}`
          : caption.title
        : 'Clean frame · no caption stamp';
    } catch {
      previewLine.textContent = captionInput.checked
        ? 'Postcard preview unavailable'
        : 'Clean frame · no caption stamp';
    }
  };

  const setOpen = (next: boolean, restoreFocus = false) => {
    if (next === open) return;
    open = next;
    popover.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open) {
      options.onExitPointerLock?.();
      refreshPreview();
    } else if (restoreFocus) {
      trigger.focus();
    }
    if (!host.hidden) syncPosition();
  };

  const win = doc.defaultView;
  let shareResizeObserver: ResizeObserver | undefined;
  let observedShare: HTMLElement | undefined;

  const isPostcardCleanView = (): boolean => {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    const uiRoot = doc.querySelector('#arcward-ui .aw-ui');
    if (uiRoot?.classList.contains('aw-clean')) return true;
    return doc.querySelector('.aw-ui.aw-clean') !== null;
  };

  const syncPosition = () => {
    if (!win || win.innerWidth <= 600) {
      host.style.top = '';
      host.style.right = '';
      return;
    }
    const shareEl =
      doc.querySelector<HTMLElement>('#arcward-ui .aw-p-share') ??
      doc.querySelector<HTMLElement>('[data-panel="share"]');
    if (shareEl && shareEl !== observedShare) {
      shareResizeObserver?.disconnect();
      observedShare = shareEl;
      if (typeof ResizeObserver !== 'undefined') {
        shareResizeObserver = new ResizeObserver(syncPosition);
        shareResizeObserver.observe(shareEl);
      }
    }
    // Find the leftmost edge of any visible top-right controls (Share, Help, Options, Tool Dock)
    // so both the pill and an open popover stay strictly clear of the full `.aw-top-right` stack.
    const topRightEls = doc.querySelectorAll<HTMLElement>(
      '#arcward-ui .aw-p-share, #arcward-ui .aw-p-help, #arcward-ui .aw-p-options, #arcward-ui .aw-p-tool-dock, .aw-p-share, .aw-p-help, .aw-p-options, .aw-p-tool-dock, [data-panel="share"], [data-panel="help"], [data-panel="options"], [data-panel="tool-dock"]',
    );
    let topStackLeft = Number.POSITIVE_INFINITY;
    for (const el of topRightEls) {
      if (el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.top < 204) {
        topStackLeft = Math.min(topStackLeft, r.left);
      }
    }
    if (Number.isFinite(topStackLeft)) {
      const rightPx = Math.max(12, Math.ceil(win.innerWidth - topStackLeft + 8));
      const pillW = Math.max(112, Math.ceil(trigger.getBoundingClientRect().width));
      const requiredW = open ? Math.max(pillW, 272) : pillW;
      const candidateLeft = win.innerWidth - rightPx - requiredW;
      const compassEl =
        doc.querySelector<HTMLElement>('#arcward-ui .aw-p-compass') ??
        doc.querySelector<HTMLElement>('.aw-p-compass') ??
        doc.querySelector<HTMLElement>('[data-panel="compass"]');
      const compassRect = compassEl && !compassEl.hidden ? compassEl.getBoundingClientRect() : null;
      const compassClear =
        !compassRect || compassRect.width <= 0 || candidateLeft >= compassRect.right + 8;
      if (candidateLeft >= 12 && compassClear && topStackLeft >= win.innerWidth - 320) {
        host.style.top = '12px';
        host.style.right = `${rightPx}px`;
        return;
      }
    }
    // Wide Share/Help/Options/Tool-Dock stack or tight Compass: fall back to monotonic CSS clearance
    // (`60px -> 108px -> 156px -> 204px`, `248px` with co-mounted `.aw-ac-host`).
    host.style.top = '';
    host.style.right = '';
  };

  const syncVisibility = () => {
    const uiRoot = doc.querySelector('#arcward-ui .aw-ui');
    const clean = isPostcardCleanView();
    const locked =
      (uiRoot?.classList.contains('aw-locked') ?? false) || doc.pointerLockElement != null;
    host.hidden = clean || locked;
    if (host.hidden && open) setOpen(false);
    else if (!host.hidden) syncPosition();
  };

  let uiObserver: MutationObserver | undefined;
  const attachUiObserver = () => {
    if (uiObserver || typeof MutationObserver === 'undefined') return;
    const uiRoot = doc.querySelector('#arcward-ui .aw-ui');
    if (!uiRoot) return;
    uiObserver = new MutationObserver(syncVisibility);
    uiObserver.observe(uiRoot, { attributes: true, attributeFilter: ['class'] });
    syncVisibility();
  };
  let bodyObserver: MutationObserver | undefined;
  attachUiObserver();
  if (!uiObserver && typeof MutationObserver !== 'undefined') {
    bodyObserver = new MutationObserver(() => {
      attachUiObserver();
      if (uiObserver) {
        bodyObserver?.disconnect();
        bodyObserver = undefined;
      }
    });
    bodyObserver.observe(doc.body, { childList: true, subtree: true });
  }

  const capture = async (): Promise<PostcardCaptureResult | null> => {
    if (busy || disposed) return null;
    busy = true;
    actionBtn.disabled = true;
    actionText.textContent = 'Saving…';
    trigger.disabled = true;
    const captioned = captionInput.checked;
    const scale: 1 | 2 = scaleInput.checked ? 2 : 1;
    let frame: CapturedFrame | undefined;
    try {
      const caption = formatPostcardCaption(options.readCaptionInput());
      frame = await captureCanvasFrame(options.canvas, {
        ...(options.provider ? { provider: options.provider } : {}),
        request: { scale, maxDim: MAX_POSTCARD_DIM_PX },
        ...(options.fallbackOnProviderError !== undefined
          ? { fallbackOnProviderError: options.fallbackOnProviderError }
          : {}),
      });
      const composeScale: 1 | 2 = frame.nativeScale === scale ? 1 : scale;
      const { blob, width, height } = await composePostcardBlob(
        frame.source,
        frame.width,
        frame.height,
        {
          scale: composeScale,
          caption: captioned ? caption : null,
          embedUrl: caption.fullUrl,
          metadata: {
            url: caption.fullUrl,
            source: caption.fullUrl,
            software: 'Arcward',
            ...(captioned ? { title: caption.title } : {}),
            ...(caption.subtitle ? { description: caption.subtitle } : {}),
          },
        },
      );
      if (disposed) return null;

      const filename = postcardFilename(caption.title, caption.clock);
      (options.downloadBlob ?? defaultDownload)(blob, filename);

      let clipboardCopied = false;
      try {
        if (options.copyText) await options.copyText(caption.fullUrl);
        else await navigator.clipboard.writeText(caption.fullUrl);
        if (disposed) return null;
        clipboardCopied = true;
        fallbackLink.hidden = true;
      } catch {
        if (disposed) return null;
        fallbackLink.value = caption.fullUrl;
        fallbackLink.hidden = false;
        setOpen(true);
      }
      if (disposed) return null;

      obs.event('ui.postcard.captured', {
        captioned,
        scale,
        nativeScale: frame.nativeScale ?? 1,
        width,
        height,
        via: frame.via,
        clipboardCopied,
        bytes: blob.size,
      });

      showToast(
        clipboardCopied ? 'Postcard saved · Link copied' : 'Postcard saved · Copy link above',
        blob,
      );
      const eventTarget = win ?? (typeof window !== 'undefined' ? window : null);
      if (eventTarget && typeof CustomEvent === 'function') {
        eventTarget.dispatchEvent(
          new CustomEvent<PostcardCapturedEventDetail>(POSTCARD_CAPTURED_EVENT, {
            detail: { blob, width, height, url: caption.fullUrl },
          }),
        );
      }
      return {
        blob,
        filename,
        url: caption.fullUrl,
        width,
        height,
        via: frame.via,
        clipboardCopied,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      obs.event('ui.postcard.failed', { reason });
      if (!disposed) showToast('Could not capture postcard');
      return null;
    } finally {
      frame?.release();
      busy = false;
      actionBtn.disabled = false;
      actionText.textContent = 'Save postcard';
      trigger.disabled = false;
    }
  };

  const onTriggerClick = () => setOpen(!open);
  const onActionClick = () => {
    void capture();
  };
  const onCaptionChange = () => refreshPreview();
  const onDocPointerDown = (e: PointerEvent) => {
    if (!open) return;
    if (e.target instanceof Node && host.contains(e.target)) return;
    setOpen(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (isPostcardCleanView()) return;
    if (doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])')) return;
    if ((e.code === 'Escape' || e.key === 'Escape') && open) {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      e.preventDefault();
      setOpen(false, true);
      return;
    }
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.code !== 'KeyP') return;
    if (isEditableTarget(e.target) || isEditableTarget(doc.activeElement)) return;
    e.preventDefault();
    void capture();
  };

  trigger.addEventListener('click', onTriggerClick);
  actionBtn.addEventListener('click', onActionClick);
  captionInput.addEventListener('change', onCaptionChange);
  doc.addEventListener('pointerdown', onDocPointerDown);
  doc.addEventListener('keydown', onKeyDown);
  doc.addEventListener('pointerlockchange', syncVisibility);
  win?.addEventListener('resize', syncPosition);
  syncVisibility();

  return {
    element: host,
    capture,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(toastTimer);
      toastTimer = undefined;
      revokeThumb();
      shareResizeObserver?.disconnect();
      shareResizeObserver = undefined;
      observedShare = undefined;
      uiObserver?.disconnect();
      uiObserver = undefined;
      bodyObserver?.disconnect();
      bodyObserver = undefined;
      trigger.removeEventListener('click', onTriggerClick);
      actionBtn.removeEventListener('click', onActionClick);
      captionInput.removeEventListener('change', onCaptionChange);
      doc.removeEventListener('pointerdown', onDocPointerDown);
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('pointerlockchange', syncVisibility);
      win?.removeEventListener('resize', syncPosition);
      host.remove();
      if (styleEl) {
        const prev = Number(styleEl.dataset.refCount ?? '1');
        const next = (Number.isFinite(prev) ? prev : 1) - 1;
        if (next <= 0) {
          styleEl.remove();
        } else {
          styleEl.dataset.refCount = String(next);
        }
      }
    },
  };
}
