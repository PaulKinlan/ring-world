// Options dialog 1-click toggle for WebGPU HTML-in-Canvas Frosted-Glass HUD (`?flags=glass-hud`, #5378).
// Observes `dialog.aw-opt-dialog` (matching persistence-ui / bindings-editor) so players can switch
// `?flags=glass-hud` on/off in 1 click from Options & Settings with zero cold-boot bloat on bare `/`.
import { probeWorldScreenSupport } from '@arcward/ui';

export const OPTIONS_DIALOG_SELECTOR = 'dialog.aw-opt-dialog';
export const GLASS_HUD_OPTION_SECTION_ATTR = 'data-opt-section';
export const GLASS_HUD_OPTION_SECTION_VALUE = 'glass-hud';
export const GLASS_HUD_TOGGLE_EVENT = 'arcward:glass-hud-toggle';

export interface GlassHudOptionsSectionOptions {
  readonly doc?: Document;
  readonly host: HTMLElement;
  readonly insertBefore?: Node | null;
  readonly activeFlags?: readonly string[];
  readonly getHref?: () => string;
  readonly navigate?: (nextUrl: string) => void;
  readonly forcedSupported?: boolean;
}

export interface GlassHudOptionsSectionHandle {
  readonly section: HTMLElement;
  sync(enabled?: boolean): void;
  stop(): void;
}

export interface GlassHudOptionsToggleBootOptions {
  readonly doc?: Document;
  readonly activeFlags?: readonly string[];
  readonly getHref?: () => string;
  readonly navigate?: (nextUrl: string) => void;
  readonly forcedSupported?: boolean;
}

/** Toggles `?flags=glass-hud` on a URL while preserving route, query params, hash, and sibling flags. */
export function buildGlassHudToggleUrl(href: string, enable: boolean): string {
  const url = new URL(href || '/', 'https://arcward.app');
  const raw = url.searchParams.get('flags') ?? '';
  const tokens = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => {
      if (!s) return false;
      const lower = s.toLowerCase();
      return lower !== 'glass-hud' && lower !== 'no-glass-hud' && lower !== '-glass-hud';
    });
  if (enable) {
    tokens.push('glass-hud');
  }
  if (tokens.length > 0) {
    url.searchParams.set('flags', tokens.join(','));
  } else {
    url.searchParams.delete('flags');
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

function defaultHref(doc: Document | null): string {
  return doc?.defaultView?.location?.href ?? globalThis.window?.location?.href ?? '/';
}

function defaultNavigate(doc: Document | null, nextUrl: string): void {
  const loc = doc?.defaultView?.location ?? globalThis.window?.location;
  if (loc && typeof loc.assign === 'function') {
    loc.assign(nextUrl);
  }
}

function isGlassHudEnabledFromFlagsOrUrl(
  activeFlags: readonly string[] | undefined,
  href: string,
): boolean {
  if (Array.isArray(activeFlags)) {
    return activeFlags.includes('glass-hud');
  }
  try {
    const url = new URL(href, 'https://arcward.app');
    const tokens = (url.searchParams.get('flags') ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    let on = false;
    for (const token of tokens) {
      if (token === 'glass-hud') on = true;
      else if (token === 'no-glass-hud' || token === '-glass-hud') on = false;
    }
    return on;
  } catch {
    return false;
  }
}

function detectCanvasDrawElementSupport(
  doc: Document,
  forcedSupported: boolean | undefined,
): boolean {
  if (typeof forcedSupported === 'boolean') return forcedSupported;
  try {
    const probeCanvas = doc.createElement('canvas');
    probeCanvas.setAttribute('content', 'drawable');
    return probeWorldScreenSupport(probeCanvas).supported;
  } catch {
    return false;
  }
}

export function mountGlassHudOptionsSection(
  opts: GlassHudOptionsSectionOptions,
): GlassHudOptionsSectionHandle {
  const doc = opts.doc ?? opts.host.ownerDocument;
  const getHref = opts.getHref ?? (() => defaultHref(doc));
  const navigate = opts.navigate ?? ((nextUrl: string) => defaultNavigate(doc, nextUrl));
  const hasHtmlInCanvas = detectCanvasDrawElementSupport(doc, opts.forcedSupported);

  const section = doc.createElement('section');
  section.className = 'aw-opt-section aw-opt-section-wide';
  section.setAttribute(GLASS_HUD_OPTION_SECTION_ATTR, GLASS_HUD_OPTION_SECTION_VALUE);

  const title = doc.createElement('h3');
  title.className = 'aw-opt-section-title';
  title.textContent = 'Frosted Glass HUD (WebGPU Visor)';

  const row = doc.createElement('div');
  row.className = 'aw-opt-row';
  row.setAttribute('data-opt-row', 'glass-hud');

  const label = doc.createElement('span');
  label.className = 'aw-opt-label';
  label.textContent = 'Shader-Composited Glass HUD';

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-opt-chip';
  toggleBtn.setAttribute('data-opt-toggle', 'glass-hud');

  const hint = doc.createElement('p');
  hint.className = 'aw-opt-hint';
  hint.setAttribute('data-glass-hud-status', '');

  row.append(label, toggleBtn);
  section.append(title, row, hint);

  if (opts.insertBefore && opts.insertBefore.parentNode === opts.host) {
    opts.host.insertBefore(section, opts.insertBefore);
  } else {
    opts.host.appendChild(section);
  }

  let stopped = false;

  const sync = (explicitEnabled?: boolean): void => {
    if (stopped) return;
    const enabled =
      typeof explicitEnabled === 'boolean'
        ? explicitEnabled
        : isGlassHudEnabledFromFlagsOrUrl(opts.activeFlags, getHref());
    toggleBtn.textContent = enabled ? 'On' : 'Off';
    toggleBtn.setAttribute('aria-pressed', String(enabled));
    toggleBtn.dataset.state = enabled ? 'on' : 'off';
    if (enabled) {
      hint.textContent = hasHtmlInCanvas
        ? 'Active with WebGPU HTML-in-Canvas refraction (accessible DOM stays live; click to disable & reload).'
        : 'Flag enabled (this browser lacks HTML-in-Canvas so crisp DOM fallback is shown; click to disable & reload).';
    } else {
      hint.textContent = hasHtmlInCanvas
        ? 'Optional WebGPU frosted-glass HUD using HTML-in-Canvas (keeps full keyboard & ARIA DOM; click to enable & reload).'
        : 'Optional WebGPU frosted-glass HUD (auto-falls back to plain accessible DOM on unsupported browsers; click to enable & reload).';
    }
  };

  const onClick = (): void => {
    if (stopped) return;
    const currentEnabled = isGlassHudEnabledFromFlagsOrUrl(opts.activeFlags, getHref());
    const nextEnable = !currentEnabled;
    const nextUrl = buildGlassHudToggleUrl(getHref(), nextEnable);
    let prevented = false;
    if (typeof doc.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      const ev = new CustomEvent(GLASS_HUD_TOGGLE_EVENT, {
        bubbles: true,
        cancelable: true,
        detail: { enable: nextEnable, url: nextUrl },
      });
      prevented = !doc.dispatchEvent(ev);
    }
    if (!prevented) {
      navigate(nextUrl);
    }
  };

  toggleBtn.addEventListener('click', onClick);
  sync();

  return {
    section,
    sync,
    stop() {
      if (stopped) return;
      stopped = true;
      toggleBtn.removeEventListener('click', onClick);
      section.remove?.();
    },
  };
}

/** Attaches the 1-click Frosted Glass HUD toggle cleanly inside `dialog.aw-opt-dialog` modals. */
export function attachGlassHudOptionsToggle(
  opts: GlassHudOptionsToggleBootOptions = {},
): () => void {
  const doc = opts.doc ?? (typeof document === 'undefined' ? null : document);
  if (!doc) return () => {};

  const mounted = new WeakMap<Element, GlassHudOptionsSectionHandle>();
  const handles = new Set<GlassHudOptionsSectionHandle>();
  let bodyObserver: MutationObserver | undefined;
  let stopped = false;

  const tryMountDialog = (dialog: Element): void => {
    if (stopped || mounted.has(dialog)) return;
    const existing = dialog.querySelector?.(
      `[${GLASS_HUD_OPTION_SECTION_ATTR}="${GLASS_HUD_OPTION_SECTION_VALUE}"]`,
    );
    if (existing) return;
    const grid = dialog.querySelector?.('.aw-opt-grid') as HTMLElement | null;
    const graphics = dialog.querySelector?.('[data-opt-section="graphics"]');
    const statusFooter = dialog.querySelector?.(':scope > .aw-opt-status') ?? null;
    const host = grid ?? (dialog as HTMLElement);
    const insertBefore = grid ? (graphics?.nextSibling ?? null) : statusFooter;
    const handle = mountGlassHudOptionsSection({
      doc,
      host,
      insertBefore,
      activeFlags: opts.activeFlags,
      getHref: opts.getHref,
      navigate: opts.navigate,
      forcedSupported: opts.forcedSupported,
    });
    mounted.set(dialog, handle);
    handles.add(handle);
  };

  const scanDialogs = (): void => {
    if (stopped) return;
    const dialogs = doc.querySelectorAll?.(OPTIONS_DIALOG_SELECTOR);
    if (!dialogs) return;
    for (let i = 0; i < dialogs.length; i += 1) {
      const dialog = dialogs[i];
      if (dialog) tryMountDialog(dialog);
    }
  };

  scanDialogs();

  if (typeof MutationObserver === 'function') {
    const observeRoot = doc.body ?? doc.documentElement;
    if (observeRoot) {
      bodyObserver = new MutationObserver(() => {
        if (!stopped) scanDialogs();
      });
      bodyObserver.observe(observeRoot, { childList: true, subtree: true });
    }
  }

  return () => {
    if (stopped) return;
    stopped = true;
    bodyObserver?.disconnect();
    for (const handle of handles) {
      handle.stop();
    }
    handles.clear();
  };
}
