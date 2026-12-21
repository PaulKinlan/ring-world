// The troubleshooting panel for "the browser would not give us a graphics card" (issue #4834).
// A calm, centred card over the page instead of the red "The renderer stopped" banner. Plain
// DOM, no innerHTML. It is not hidden by Clean View: without it the page is a black screen.
// Shown as a manual popover, so it needs no z-index (tools/check hud-z-ladder).
import {
  GPU_HELP_PAGE,
  type GpuHelpPlatform,
  gpuHelpDetails,
  gpuHelpText,
  type RenderFatalCategory,
  WEBGPU_SAMPLE_URL,
} from './text.ts';

export const GPU_HELP_ID = 'aw-gpu-help';
export const GPU_HELP_STYLE_ID = 'aw-gpu-help-style';
/** The phone screen from `mobile/quality/unsupported.ts`; when it is up we stay out of the way. */
const PHONE_UNSUPPORTED_ID = 'quality-unsupported';

export const GPU_HELP_CSS = `
#${GPU_HELP_ID} {
  position: fixed;
  left: 50%;
  top: 50%;
  right: auto;
  bottom: auto;
  margin: 0;
  transform: translate(-50%, -50%);
  box-sizing: border-box;
  width: min(560px, calc(100vw - 24px));
  max-height: calc(100dvh - 24px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 18px 20px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(16, 20, 28, 0.97);
  color: #f2f4f8;
  font: 14.5px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.55);
}
#${GPU_HELP_ID} h2 { margin: 0 0 6px; font-size: 1.2rem; line-height: 1.28; font-weight: 650; }
#${GPU_HELP_ID} p { margin: 0 0 8px; color: #d5dbe6; }
#${GPU_HELP_ID} ol { margin: 0 0 10px; padding-left: 1.4em; }
#${GPU_HELP_ID} li { margin: 0 0 4px; }
#${GPU_HELP_ID} pre {
  margin: 0 0 10px;
  padding: 10px 12px;
  border-radius: 8px;
  background: #0a0d13;
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #e6ecf5;
  font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  max-width: 100%;
  box-sizing: border-box;
  white-space: pre;
  overflow-x: auto;
  user-select: all;
}
#${GPU_HELP_ID} .aw-gh-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
#${GPU_HELP_ID} .aw-gh-actions {
  position: sticky;
  bottom: 0;
  margin: 4px 0 10px;
  padding: 6px 0 4px;
  background: rgba(16, 20, 28, 0.98);
}
#${GPU_HELP_ID} button,
#${GPU_HELP_ID} a.aw-gh-btn {
  box-sizing: border-box;
  min-height: 44px;
  padding: 9px 14px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.3);
  background: rgba(255, 255, 255, 0.08);
  color: #f2f4f8;
  font: inherit;
  font-weight: 600;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  cursor: pointer;
}
#${GPU_HELP_ID} a.aw-gh-btn[data-primary] {
  background: #ffc872;
  border-color: #ffc872;
  color: #1a1408;
}
#${GPU_HELP_ID} button:hover,
#${GPU_HELP_ID} a.aw-gh-btn:hover { filter: brightness(1.12); }
#${GPU_HELP_ID} a { color: #9fd0ff; }
#${GPU_HELP_ID}:focus-visible,
#${GPU_HELP_ID} :focus-visible { outline: 2px solid #ffc872; outline-offset: 2px; }
#${GPU_HELP_ID} .aw-gh-detail { font-size: 0.87em; color: #aab3c2; margin: 4px 0 0; overflow-wrap: anywhere; }
@media (max-width: 480px), (max-height: 700px) {
  #${GPU_HELP_ID} { padding: 14px 16px; font-size: 14px; line-height: 1.4; }
  #${GPU_HELP_ID} h2 { font-size: 1.12rem; }
  #${GPU_HELP_ID} pre { font-size: 12px; padding: 8px 10px; }
  #${GPU_HELP_ID} button, #${GPU_HELP_ID} a.aw-gh-btn { padding: 8px 12px; }
}
/* While the fatal alertdialog is up (#5331), yield non-functional game HUD chrome and the
   delayed boot warning behind it so the screen shows one focused surface instead of ghosts. */
body:has(#${GPU_HELP_ID}) #arcward-ui,
body:has(#${GPU_HELP_ID}) .aw-ui,
body:has(#${GPU_HELP_ID}) #aw-hud-dock,
body:has(#${GPU_HELP_ID}) #skeleton-status,
body:has(#${GPU_HELP_ID}) #boot-message,
body:has(#${GPU_HELP_ID}) #aw-graphics-note,
body:has(#${GPU_HELP_ID}) #aw-pressure-note,
body:has(#${GPU_HELP_ID}) .aw-first-light,
body:has(#${GPU_HELP_ID}) .aw-ring-time,
body:has(#${GPU_HELP_ID}) .aw-oneill-pill,
body:has(#${GPU_HELP_ID}) .aw-mobile-hint,
body:has(#${GPU_HELP_ID}) .aw-mobile-full,
body:has(#${GPU_HELP_ID}) .aw-p-telemetry-notice,
body:has(#${GPU_HELP_ID}) > [class^="aw-"]:not(#${GPU_HELP_ID}):not(#aw-stale-chunk-notice):not(#${PHONE_UNSUPPORTED_ID}),
body:has(#${GPU_HELP_ID}) > [class*=" aw-"]:not(#${GPU_HELP_ID}):not(#aw-stale-chunk-notice):not(#${PHONE_UNSUPPORTED_ID}) {
  display: none;
}
@media (forced-colors: active) {
  #${GPU_HELP_ID} {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  #${GPU_HELP_ID} p, #${GPU_HELP_ID} .aw-gh-detail, #${GPU_HELP_ID} pre { color: CanvasText; }
  #${GPU_HELP_ID} .aw-gh-actions { background: Canvas; }
  #${GPU_HELP_ID} button, #${GPU_HELP_ID} a.aw-gh-btn {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  #${GPU_HELP_ID}:focus-visible,
  #${GPU_HELP_ID} :focus-visible { outline-color: Highlight; }
}
`;

export interface GpuHelpPanelOptions {
  /** The render worker's own words, shown small at the bottom and copied with the details. */
  readonly reason: string;
  readonly category: RenderFatalCategory;
  readonly platform: GpuHelpPlatform;
  readonly userAgent: string;
  /** Reloads the page ("Try again"). */
  readonly onRetry?: () => void;
  /** Writes text to the clipboard; resolves true when it worked. */
  readonly copy?: (text: string) => Promise<boolean>;
}

export interface GpuHelpPanel {
  readonly element: HTMLElement;
  remove(): void;
}

const NON_INERT_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TEMPLATE', 'NOSCRIPT']);
const EXCLUDED_INERT_IDS = new Set([GPU_HELP_ID, PHONE_UNSUPPORTED_ID, 'aw-stale-chunk-notice']);
const activeCleanupByDoc = new WeakMap<Document, () => void>();

function focusElement(el: { focus?: (opts?: FocusOptions) => void } | null | undefined): void {
  if (!el || typeof el.focus !== 'function') return;
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
}

function focusableInside(root: HTMLElement): HTMLElement[] {
  const candidates = root.querySelectorAll<HTMLElement>(
    'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
  );
  return Array.from(candidates).filter((el) => {
    if (el.hidden) return false;
    return typeof el.getClientRects !== 'function' || el.getClientRects().length > 0;
  });
}

async function defaultCopy(text: string): Promise<boolean> {
  try {
    await globalThis.navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Shows the panel (replacing an earlier one). Returns null when there is no document, or when
 * the phone "cannot run Arcward" screen is already up.
 */
export function showGpuHelpPanel(doc: Document, opts: GpuHelpPanelOptions): GpuHelpPanel | null {
  if (!doc || typeof doc.createElement !== 'function' || !doc.body) return null;
  if (doc.getElementById(PHONE_UNSUPPORTED_ID)) return null;
  activeCleanupByDoc.get(doc)?.();
  doc.getElementById(GPU_HELP_ID)?.remove();
  const previousFocus =
    doc.activeElement &&
    doc.activeElement !== doc.body &&
    typeof (doc.activeElement as HTMLElement).focus === 'function'
      ? (doc.activeElement as HTMLElement)
      : null;

  const existingStyle = doc.getElementById(GPU_HELP_STYLE_ID);
  if (!existingStyle) {
    const style = doc.createElement('style');
    style.id = GPU_HELP_STYLE_ID;
    style.textContent = GPU_HELP_CSS;
    (doc.head ?? doc.body).append(style);
  } else if (existingStyle.textContent !== GPU_HELP_CSS) {
    existingStyle.textContent = GPU_HELP_CSS;
  }
  const text = gpuHelpText(opts.category, opts.platform, opts.reason);
  const copy = opts.copy ?? defaultCopy;

  const root = doc.createElement('section');
  root.id = GPU_HELP_ID;
  root.setAttribute('role', 'alertdialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', `${GPU_HELP_ID}-title`);
  root.setAttribute('aria-describedby', `${GPU_HELP_ID}-body`);
  root.dataset.category = opts.category;
  root.dataset.platform = opts.platform;
  root.tabIndex = -1;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, content?: string) => {
    const node = doc.createElement(tag);
    if (content !== undefined) node.textContent = content;
    return node;
  };
  const copyButton = (label: string, value: string, action: string): HTMLButtonElement => {
    const b = el('button', label);
    b.type = 'button';
    b.dataset.action = action;
    b.addEventListener('click', () => {
      void copy(value).then((ok) => {
        b.textContent = ok ? 'Copied' : 'Could not copy. Select the text instead.';
      });
    });
    return b;
  };

  const title = el('h2', text.title);
  title.id = `${GPU_HELP_ID}-title`;
  const body = el('p', text.body);
  body.id = `${GPU_HELP_ID}-body`;
  const lead = el('p', 'Things to try, in order:');
  const steps = el('ol');
  for (const s of text.steps) steps.append(el('li', s));

  // Primary actions sit directly after the steps and before long platform notes/commands so
  // guide, test triangle, and retry remain visible above the fold at 1280x800 and 390x844 (#5333).
  const actions = el('div');
  actions.className = 'aw-gh-row aw-gh-actions';
  const guide = el('a', 'Open the full guide');
  guide.className = 'aw-gh-btn';
  guide.dataset.primary = '';
  guide.href = GPU_HELP_PAGE;
  guide.target = '_blank';
  guide.rel = 'noopener';
  const sample = el('a', 'WebGPU test triangle');
  sample.className = 'aw-gh-btn';
  sample.href = WEBGPU_SAMPLE_URL;
  sample.target = '_blank';
  sample.rel = 'noopener noreferrer';
  const retry = el('button', 'Try again');
  retry.type = 'button';
  retry.dataset.action = 'retry';
  retry.addEventListener('click', () => {
    if (opts.onRetry) opts.onRetry();
    else globalThis.location?.reload();
  });
  actions.append(
    guide,
    sample,
    retry,
    copyButton(
      'Copy details',
      gpuHelpDetails(opts.reason, opts.category, opts.userAgent),
      'copy-details',
    ),
  );
  root.append(title, body, lead, steps, actions);

  if (text.platformNote) root.append(el('p', text.platformNote));
  if (text.command) {
    const pre = el('pre', text.command);
    pre.tabIndex = 0;
    pre.setAttribute('aria-label', 'Command to start Chrome on the Intel graphics chip');
    const cmdRow = el('div');
    cmdRow.className = 'aw-gh-row';
    cmdRow.style.margin = '0 0 10px';
    cmdRow.append(copyButton('Copy command', text.command, 'copy-command'));
    root.append(pre, cmdRow);
  }

  const detail = el('p', `What the browser said: ${opts.reason}`);
  detail.className = 'aw-gh-detail';
  root.append(detail);

  // A manual popover: the browser's top layer puts it above the whole page, while sibling chrome
  // yields cleanly behind it and Tab stays inside the alertdialog until retry or reload.
  root.setAttribute('popover', 'manual');
  doc.body.append(root);
  try {
    root.showPopover();
  } catch {
    // No popover support: it still shows as a fixed card; sibling chrome yields via CSS + inert.
    root.removeAttribute('popover');
  }

  const inerted = new Set<HTMLElement>();
  const inertSibling = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const sibling = node as HTMLElement;
    if (sibling === root || sibling.nodeType !== 1) return;
    if (EXCLUDED_INERT_IDS.has(sibling.id) || NON_INERT_TAGS.has(sibling.tagName)) return;
    if (inerted.has(sibling) || !('inert' in sibling) || sibling.inert) return;
    sibling.inert = true;
    inerted.add(sibling);
  };
  for (const child of Array.from(doc.body.children)) inertSibling(child);
  const observer =
    typeof MutationObserver === 'function'
      ? new MutationObserver((mutations) => {
          if (!root.isConnected) {
            observer?.disconnect();
            return;
          }
          for (const m of mutations) {
            for (const added of Array.from(m.addedNodes)) inertSibling(added);
          }
        })
      : null;
  observer?.observe(doc.body, { childList: true });

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const focusables = focusableInside(root);
    if (focusables.length === 0) {
      e.preventDefault();
      focusElement(root);
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!first || !last) return;
    const active = doc.activeElement;
    if (e.shiftKey) {
      if (active === root || active === first || !root.contains(active)) {
        e.preventDefault();
        focusElement(last);
      }
    } else if (active === last || !root.contains(active)) {
      e.preventDefault();
      focusElement(first);
    }
  };
  root.addEventListener('keydown', onKeyDown);

  let removed = false;
  // Keep focus out of the import task that just styled and inerted the page.
  const view = doc.defaultView;
  if (view?.requestAnimationFrame) {
    view.requestAnimationFrame(() => {
      if (!removed && root.isConnected && !root.contains(doc.activeElement)) focusElement(root);
    });
  } else {
    focusElement(root);
  }

  const remove = (): void => {
    if (removed) return;
    removed = true;
    if (activeCleanupByDoc.get(doc) === remove) {
      activeCleanupByDoc.delete(doc);
    }
    observer?.disconnect();
    root.removeEventListener('keydown', onKeyDown);
    for (const sibling of inerted) {
      try {
        sibling.inert = false;
      } catch {
        // Ignore disconnected/stub element teardown errors.
      }
    }
    inerted.clear();
    const active = doc.activeElement;
    const hadFocus = active === root || (active != null && root.contains(active));
    try {
      root.remove();
    } catch {
      // Ignore removal errors on detached/torn-down documents.
    }
    if (hadFocus && previousFocus?.isConnected) {
      focusElement(previousFocus);
    }
  };
  activeCleanupByDoc.set(doc, remove);

  return {
    element: root,
    remove,
  };
}
