// Lazy-loaded `?flags=webmcp` in-browser W3C WebMCP (`document.modelContext` / `navigator.modelContext`)
// controller & Human Sovereignty "Agent Active — Pause / Take Over" pill (Lens 4 Phase 1B).
// `#5106`-clean: zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { WorkerFrameCaptureHandle } from '../postcard/worker-capture.ts';
import { createShadowWorldCache, type ShadowWorldCache } from './shadow-world.ts';
import {
  createWebMcpLiveActivityTracker,
  parseWebMcpWeatherSnapshot,
  WEBMCP_LIVE_ACTIVITY_EVENTS,
  WEBMCP_WEATHER_EVENT,
} from './telemetry.ts';
import { createWebMcpTools } from './tools.ts';
import {
  type ModelContextLike,
  WEBMCP_EVENT,
  type WebMcpController,
  type WebMcpStatusDetail,
  type WebMcpToolResult,
  type WebMcpWeatherTelemetry,
} from './types.ts';

const STYLE_ID = 'aw-webmcp-style';
const PILL_CLASS = 'aw-webmcp-pill';

export const WEBMCP_CSS = `
.${PILL_CLASS} {
  box-sizing: border-box;
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100vw - 24px);
  max-width: calc(100dvw - 24px);
  z-index: var(--aw-z-hud-pill, 15);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: rgba(12, 18, 26, 0.84);
  color: #edf6ff;
  font: 500 12px/1.25 system-ui, -apple-system, sans-serif;
  letter-spacing: 0.01em;
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
  pointer-events: auto;
}
body:has(.aw-oneill-pill:not([hidden])) .${PILL_CLASS},
body:has(.aw-first-light:not([hidden])) .${PILL_CLASS},
body:has(.aw-sd-host:not([hidden])) .${PILL_CLASS},
body:has(.aw-se-root:not([hidden])) .${PILL_CLASS} {
  top: 108px;
}
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])) .${PILL_CLASS},
body:has(.aw-oneill-pill:not([hidden])):has(.aw-sd-host:not([hidden])) .${PILL_CLASS},
body:has(.aw-oneill-pill:not([hidden])):has(.aw-se-root:not([hidden])) .${PILL_CLASS},
body:has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])) .${PILL_CLASS},
body:has(.aw-first-light:not([hidden])):has(.aw-se-root:not([hidden])) .${PILL_CLASS},
body:has(.aw-sd-host:not([hidden])):has(.aw-se-root:not([hidden])) .${PILL_CLASS} {
  top: 152px;
}
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])) .${PILL_CLASS},
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-se-root:not([hidden])) .${PILL_CLASS},
body:has(.aw-oneill-pill:not([hidden])):has(.aw-sd-host:not([hidden])):has(.aw-se-root:not([hidden])) .${PILL_CLASS},
body:has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])):has(.aw-se-root:not([hidden])) .${PILL_CLASS} {
  top: 196px;
}
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])):has(.aw-se-root:not([hidden])) .${PILL_CLASS} {
  top: 240px;
}
.${PILL_CLASS}[data-state="busy"] {
  border-color: rgba(116, 226, 178, 0.65);
}
.${PILL_CLASS}[data-state="paused"] {
  border-color: rgba(255, 198, 108, 0.65);
}
.${PILL_CLASS}__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #67d6a8;
  flex-shrink: 0;
}
.${PILL_CLASS}[data-state="paused"] .${PILL_CLASS}__dot {
  background: #f5b95b;
}
.${PILL_CLASS}__btn {
  appearance: none;
  border: 1px solid rgba(226, 240, 255, 0.35);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  color: inherit;
  font: inherit;
  padding: 3px 9px;
  cursor: pointer;
}
.${PILL_CLASS}__btn:hover:not(:disabled),
.${PILL_CLASS}__btn:focus-visible {
  background: rgba(255, 255, 255, 0.2);
  outline: 2px solid rgba(140, 210, 255, 0.75);
  outline-offset: 1px;
}
.${PILL_CLASS}__btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
html.aw-clean .${PILL_CLASS},
body.aw-clean .${PILL_CLASS},
body:has(.aw-ui.aw-clean) .${PILL_CLASS},
.aw-ui.aw-clean .${PILL_CLASS},
.aw-clean .${PILL_CLASS} {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .${PILL_CLASS},
  .${PILL_CLASS}__btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .${PILL_CLASS} {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    box-shadow: none;
  }
  .${PILL_CLASS}__dot {
    background: Highlight;
    border: 1px solid CanvasText;
  }
  .${PILL_CLASS}[data-state="paused"] .${PILL_CLASS}__dot {
    background: CanvasText;
  }
  .${PILL_CLASS}__btn,
  .${PILL_CLASS}__btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .${PILL_CLASS}__btn:hover:not(:disabled) {
    border-color: Highlight;
  }
  .${PILL_CLASS}__btn:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .${PILL_CLASS}__btn:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: Highlight;
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

export interface AttachWebMcpOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly modelContext?: ModelContextLike | null;
  readonly shadow?: ShadowWorldCache;
  readonly capture?: WorkerFrameCaptureHandle | null;
  readonly encodeCapture?: (
    rgba: ArrayBuffer,
    width: number,
    height: number,
  ) => Promise<{ mimeType: string; dataUrl?: string }>;
  readonly now?: () => number;
  readonly fetchFn?: typeof fetch | null;
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate listener, DOM, and telemetry failures from controller teardown.
  }
}

function emitStatus(doc: Pick<Document, 'dispatchEvent'>, detail: WebMcpStatusDetail): void {
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(WEBMCP_EVENT, { detail }));
    } else {
      doc.dispatchEvent({ type: WEBMCP_EVENT, detail } as unknown as Event);
    }
  } catch {
    // Isolate DOM listener throws from controller state transitions.
  }
}

/**
 * Guards `Alt+Shift+M` (Pause / Take Over WebMCP toggle) against IME, repeat, editable inputs,
 * Shadow DOM targets, open modals, and `.aw-clean` screenshot mode.
 */
export function shouldIgnoreWebMcpHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== 'KeyM') return true;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget((path[i] as EventTarget | null | undefined) ?? null)) {
            return true;
          }
        }
      }
    } catch {
      // Ignore composedPath failures on synthetic events.
    }
  }
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) {
    return true;
  }
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Ignore modal checks on minimal stub documents.
  }
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc.body?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('.aw-clean') != null
      ) {
        return true;
      }
    } catch {
      // Fall through cleanly on minimal stub documents.
    }
  }
  return false;
}

function asValidModelContext(candidate: unknown): ModelContextLike | null {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const mc = candidate as ModelContextLike;
  return typeof mc.registerTool === 'function' ? mc : null;
}

/**
 * Resolves the browser W3C WebMCP `ModelContextLike`, preferring `document.modelContext`
 * (Chrome 150+ spec) and falling back to legacy `navigator.modelContext`.
 */
export function resolveBrowserModelContext(
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
  nav: unknown = typeof navigator !== 'undefined' ? navigator : undefined,
): ModelContextLike | null {
  const docMc =
    doc && typeof doc === 'object'
      ? asValidModelContext((doc as unknown as Record<string, unknown>).modelContext)
      : null;
  if (docMc) return docMc;

  return nav && typeof nav === 'object'
    ? asValidModelContext((nav as Record<string, unknown>).modelContext)
    : null;
}

const styleRefCounts = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

function acquireStyle(doc: Document): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseStyle(doc);
  }
  if (!doc?.head || typeof doc.createElement !== 'function') return () => {};
  try {
    const existingEl =
      typeof doc.getElementById === 'function'
        ? (doc.getElementById(STYLE_ID) as HTMLStyleElement | null)
        : null;
    if (existingEl) {
      styleRefCounts.set(doc, { node: existingEl, refs: 1 });
      return () => releaseStyle(doc);
    }
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = WEBMCP_CSS;
    doc.head.appendChild(style);
    styleRefCounts.set(doc, { node: style, refs: 1 });
    return () => releaseStyle(doc);
  } catch {
    return () => {};
  }
}

function releaseStyle(doc: Document): void {
  const rec = styleRefCounts.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleRefCounts.delete(doc);
    safeCall(() => rec.node.remove());
  }
}

interface PillDom {
  readonly root: HTMLElement;
  readonly label: HTMLElement;
  readonly button: HTMLButtonElement;
  readonly remove: () => void;
}

function mountPill(doc: Document, onTogglePause: () => void): PillDom | null {
  if (!doc?.body || typeof doc.createElement !== 'function') return null;
  try {
    const release = acquireStyle(doc);
    const root = doc.createElement('div');
    root.className = PILL_CLASS;
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    root.dataset.state = 'ready';

    const dot = doc.createElement('span');
    dot.className = `${PILL_CLASS}__dot`;
    dot.setAttribute('aria-hidden', 'true');

    const label = doc.createElement('span');
    label.textContent = 'WebMCP · Ready';

    const button = doc.createElement('button');
    button.type = 'button';
    button.className = `${PILL_CLASS}__btn`;
    button.textContent = 'Pause / Take Over';
    const onClick = () => onTogglePause();
    const onKeyStop = (ev: Event) => {
      ev.stopPropagation();
    };
    button.addEventListener('click', onClick);
    root.addEventListener('keydown', onKeyStop);

    root.appendChild(dot);
    root.appendChild(label);
    root.appendChild(button);
    doc.body.appendChild(root);

    return {
      root,
      label,
      button,
      remove() {
        safeCall(() => button.removeEventListener('click', onClick));
        safeCall(() => root.removeEventListener('keydown', onKeyStop));
        safeCall(() => root.remove());
        safeCall(release);
      },
    };
  } catch {
    return null;
  }
}

/**
 * Attaches the `?flags=webmcp` controller to `app`:
 * - Registers Arcward's 9 bounded tools with `document.modelContext` (or `navigator.modelContext` fallback).
 * - Mounts the Human Sovereignty Pause / Take Over status pill (`Alt+Shift+M`).
 * - Cleans up every tool registration, DOM node, listener, and worker capture handle on `stop()`.
 */
export function attachWebMcp(app: App, opts: AttachWebMcpOptions = {}): WebMcpController {
  const safeOpts: AttachWebMcpOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const now = safeOpts.now ?? (() => performance.now());
  const shadow = safeOpts.shadow ?? createShadowWorldCache();
  const modelContext =
    safeOpts.modelContext !== undefined ? safeOpts.modelContext : resolveBrowserModelContext(doc);

  let stopped = false;
  let paused = false;
  let busyTool: string | null = null;
  let lastTool: string | null = null;
  let registeredWithBrowser = false;
  let latestWeather: WebMcpWeatherTelemetry | null = null;
  const liveActivityTracker = createWebMcpLiveActivityTracker();
  const seenPassiveEvents = new WeakSet<Event>();

  const toolAbort = typeof AbortController === 'function' ? new AbortController() : null;
  const unregisterHooks: Array<() => void> = [];

  const bundle = createWebMcpTools({
    app,
    shadow,
    now,
    isPaused: () => paused,
    isStopped: () => stopped,
    getLatestWeather: () => latestWeather,
    getLiveActivity: () => liveActivityTracker.snapshot(),
    ...(doc !== undefined ? { doc } : {}),
    ...(win !== undefined ? { win } : {}),
    ...(safeOpts.fetchFn !== undefined ? { fetchFn: safeOpts.fetchFn } : {}),
    ...(safeOpts.capture !== undefined ? { capture: safeOpts.capture } : {}),
    ...(safeOpts.encodeCapture !== undefined ? { encodeCapture: safeOpts.encodeCapture } : {}),
    onActivity(toolName) {
      if (stopped) return;
      busyTool = toolName;
      if (toolName) lastTool = toolName;
      syncUiAndBroadcast();
    },
  });

  const toolByName = new Map(bundle.tools.map((t) => [t.name, t]));

  const pushHandleUnregister = (handle: unknown, toolName: string): void => {
    if (typeof handle === 'function') {
      if (stopped) safeCall(handle as () => void);
      else unregisterHooks.push(handle as () => void);
      return;
    }
    if (
      handle &&
      typeof handle === 'object' &&
      'unregister' in handle &&
      typeof (handle as { unregister?: unknown }).unregister === 'function'
    ) {
      const fn = () => (handle as { unregister: () => void }).unregister();
      if (stopped) safeCall(fn);
      else unregisterHooks.push(fn);
      return;
    }
    if (typeof modelContext?.unregisterTool === 'function') {
      const fn = () => modelContext.unregisterTool?.(toolName);
      if (stopped) safeCall(fn);
      else unregisterHooks.push(fn);
    }
  };

  if (modelContext && typeof modelContext.registerTool === 'function') {
    let registeredAny = false;
    for (const tool of bundle.tools) {
      try {
        const regOpts = toolAbort ? { signal: toolAbort.signal } : undefined;
        const handle = modelContext.registerTool(tool, regOpts);
        registeredAny = true;
        if (
          handle &&
          typeof handle === 'object' &&
          'then' in handle &&
          typeof (handle as { then?: unknown }).then === 'function'
        ) {
          const toolName = tool.name;
          void Promise.resolve(handle as PromiseLike<unknown>)
            .then((resolved) => {
              pushHandleUnregister(resolved, toolName);
            })
            .catch(() => {
              // Isolate rejected async Chrome 151+ `document.modelContext.registerTool()` promises.
            });
        } else {
          pushHandleUnregister(handle, tool.name);
        }
      } catch {
        // Isolate partial or unsupported browser WebMCP implementations cleanly.
      }
    }
    registeredWithBrowser = registeredAny;
  }

  function buildStatus(): WebMcpStatusDetail {
    return {
      active: !stopped,
      paused,
      busyTool,
      registeredWithBrowser,
      toolCount: bundle.tools.length,
      lastTool,
      ring: app?.address?.ring ?? '',
    };
  }

  let pill: PillDom | null = null;

  function syncUiAndBroadcast(): void {
    const detail = buildStatus();
    if (pill) {
      if (detail.paused) {
        pill.root.dataset.state = 'paused';
        pill.label.textContent = 'WebMCP · Paused';
        pill.button.textContent = 'Resume Agent';
      } else if (detail.busyTool) {
        pill.root.dataset.state = 'busy';
        pill.label.textContent = `Agent Active · ${detail.busyTool.replace(/^arcward_/, '')}`;
        pill.button.textContent = 'Pause / Take Over';
      } else {
        pill.root.dataset.state = 'ready';
        pill.label.textContent = detail.registeredWithBrowser
          ? 'WebMCP · Connected'
          : 'WebMCP · Ready';
        pill.button.textContent = 'Pause / Take Over';
      }
    }
    if (doc) emitStatus(doc, detail);
  }

  function setPaused(next: boolean): void {
    if (stopped) return;
    const target = Boolean(next);
    if (target === paused) return;
    paused = target;
    if (paused) {
      bundle.abortActiveMove();
    }
    safeCall(() => obs.event('webmcp.pause', { paused }));
    syncUiAndBroadcast();
  }

  if (doc) {
    pill = mountPill(doc, () => setPaused(!paused));
  }

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreWebMcpHotkey(ev, doc)) return;
    ev.preventDefault?.();
    setPaused(!paused);
  };
  safeCall(() => win?.addEventListener('keydown', onKeyDown as EventListener));

  const onWeather = (ev: Event): void => {
    if (stopped || !ev || seenPassiveEvents.has(ev)) return;
    seenPassiveEvents.add(ev);
    const parsed = parseWebMcpWeatherSnapshot((ev as CustomEvent<unknown>).detail);
    if (parsed) latestWeather = parsed;
  };
  safeCall(() => win?.addEventListener?.(WEBMCP_WEATHER_EVENT, onWeather, { passive: true }));
  safeCall(() => doc?.addEventListener?.(WEBMCP_WEATHER_EVENT, onWeather, { passive: true }));

  const onLiveActivity = (ev: Event): void => {
    if (stopped || !ev || seenPassiveEvents.has(ev)) return;
    seenPassiveEvents.add(ev);
    liveActivityTracker.applyEvent(ev.type, (ev as CustomEvent<unknown>).detail);
  };
  for (const eventName of WEBMCP_LIVE_ACTIVITY_EVENTS) {
    safeCall(() => doc?.addEventListener?.(eventName, onLiveActivity, { passive: true }));
    safeCall(() => win?.addEventListener?.(eventName, onLiveActivity, { passive: true }));
  }

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.(() => {
      if (stopped) return;
      latestWeather = null;
      liveActivityTracker.reset();
      bundle.abortActiveMove();
      shadow.invalidate();
      syncUiAndBroadcast();
    });
  } catch {
    offRing = undefined;
  }

  safeCall(() =>
    obs.event('webmcp.attach', {
      registeredWithBrowser,
      toolCount: bundle.tools.length,
    }),
  );
  syncUiAndBroadcast();

  return {
    tools: bundle.tools,
    get paused() {
      return paused;
    },
    get registeredWithBrowser() {
      return registeredWithBrowser;
    },
    setPaused,
    async invoke(name: string, args: Record<string, unknown> = {}): Promise<WebMcpToolResult> {
      if (stopped) {
        return {
          content: [{ type: 'text', text: 'WebMCP session is stopped.' }],
          structuredContent: { error: 'WebMCP session is stopped.' },
          isError: true,
        };
      }
      const tool = toolByName.get(name);
      if (!tool) {
        return {
          content: [{ type: 'text', text: `Unknown WebMCP tool "${name}".` }],
          structuredContent: { error: `Unknown WebMCP tool "${name}".` },
          isError: true,
        };
      }
      const safeArgs: Record<string, unknown> =
        args && typeof args === 'object' && !Array.isArray(args) ? args : {};
      return tool.execute(safeArgs);
    },
    status: buildStatus,
    stop() {
      if (stopped) return;
      stopped = true;
      busyTool = null;
      safeCall(offRing);
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener));
      safeCall(() => win?.removeEventListener?.(WEBMCP_WEATHER_EVENT, onWeather));
      safeCall(() => doc?.removeEventListener?.(WEBMCP_WEATHER_EVENT, onWeather));
      for (const eventName of WEBMCP_LIVE_ACTIVITY_EVENTS) {
        safeCall(() => doc?.removeEventListener?.(eventName, onLiveActivity));
        safeCall(() => win?.removeEventListener?.(eventName, onLiveActivity));
      }
      latestWeather = null;
      liveActivityTracker.reset();
      safeCall(() => toolAbort?.abort());
      for (const unregister of unregisterHooks) safeCall(unregister);
      unregisterHooks.length = 0;
      safeCall(() => bundle.dispose());
      safeCall(() => shadow.invalidate());
      safeCall(() => pill?.remove());
      pill = null;
      if (doc) {
        emitStatus(doc, {
          active: false,
          paused: false,
          busyTool: null,
          registeredWithBrowser: false,
          toolCount: 0,
          lastTool,
          ring: app?.address?.ring ?? '',
        });
      }
    },
  };
}
