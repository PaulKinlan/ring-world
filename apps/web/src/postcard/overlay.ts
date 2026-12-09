// Floating translucent Postcard pill and popover mounted strictly under `?flags=postcard` (#251).
// Visually aligns beside `@arcward/ui`'s top-right `Share` pill without editing shared UI files.
import { obs } from '@arcward/obs';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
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

const CSS = `
.aw-postcard-host {
  position: fixed;
  top: 12px;
  right: 184px;
  z-index: 15;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
  font: 13px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: rgb(242 245 250 / 0.95);
}
.aw-postcard-host[hidden] { display: none; }
.aw-postcard-pill,
.aw-postcard-popover,
.aw-postcard-toast {
  pointer-events: auto;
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
@media (max-width: 600px) {
  .aw-postcard-host { top: 52px; right: 8px; }
}
`;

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
  };

  const win = doc.defaultView;
  let shareResizeObserver: ResizeObserver | undefined;
  let observedShare: HTMLElement | undefined;

  const syncPosition = () => {
    if (!win || win.innerWidth <= 600) {
      host.style.right = '';
      return;
    }
    const shareEl = doc.querySelector<HTMLElement>('#arcward-ui .aw-p-share');
    if (shareEl && shareEl !== observedShare) {
      shareResizeObserver?.disconnect();
      observedShare = shareEl;
      if (typeof ResizeObserver !== 'undefined') {
        shareResizeObserver = new ResizeObserver(syncPosition);
        shareResizeObserver.observe(shareEl);
      }
    }
    if (shareEl && !shareEl.hidden) {
      const rect = shareEl.getBoundingClientRect();
      if (rect.width > 0) {
        const rightPx = Math.max(12, Math.ceil(win.innerWidth - rect.left + 8));
        host.style.right = `${rightPx}px`;
        return;
      }
    }
    host.style.right = '';
  };

  const syncVisibility = () => {
    const uiRoot = doc.querySelector('#arcward-ui .aw-ui');
    const clean = uiRoot?.classList.contains('aw-clean') ?? false;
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
    if (hasOpenModalDialog(doc)) return;
    if (typeof doc.querySelector === 'function') {
      try {
        if (doc.querySelector('[aria-modal="true"]:not([hidden])') !== null) return;
      } catch {
        // Ignore querySelector failures on non-standard documents.
      }
    }
    if (e.code === 'Escape' && open) {
      e.preventDefault();
      setOpen(false, true);
      return;
    }
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.code !== 'KeyP') return;
    if (doc.documentElement?.classList?.contains('aw-clean')) return;
    if (typeof doc.querySelector === 'function') {
      try {
        if (doc.querySelector('.aw-ui.aw-clean') !== null) return;
      } catch {
        // Ignore querySelector failures on non-standard documents.
      }
    }
    let composedTarget: EventTarget | null = null;
    if (typeof e.composedPath === 'function') {
      try {
        composedTarget = e.composedPath()[0] ?? null;
      } catch {
        composedTarget = null;
      }
    }
    if (
      isEditableKeyTarget(composedTarget) ||
      isEditableKeyTarget(e.target) ||
      isEditableKeyTarget(doc.activeElement)
    ) {
      return;
    }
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
