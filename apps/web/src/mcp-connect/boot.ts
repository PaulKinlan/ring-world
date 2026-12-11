// Runtime controller & WCAG 2.2 AA `<dialog>` for `?flags=mcp-connect` ("Invite an AI Agent").
// Zero `innerHTML`, `#5106`-compliant CSS (zero `.aw-ui[hidden]`, `body:has(.aw-ui.aw-clean)`),
// capture-phase `Escape` close, backdrop close, and zero HUD overlap.
import { obs } from '@arcward/obs';
import { listWorldGeneratorMeta } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  type KeyboardEventLike,
  type KeyboardGuardDocumentLike,
  shouldHandlePanelEscape,
} from '../keyboard-guards.ts';
import {
  buildExpeditionBriefUri,
  buildExplorerPrompt,
  buildMcpExplorerCliSnippets,
  buildMcpServerConfigJson,
  buildOptionBPreviewHint,
  buildSharedWorldRelativeUrl,
  buildTerrainProfileUri,
  buildTransitCavesUri,
  describeWorldPreset,
  detectWebMcpStatus,
  fetchMcpConnectHealth,
  isSafeRelativeNavigationUrl,
  MCP_CONNECT_HOTKEY_LABEL,
  MCP_PROMPT_DIRECTORY,
  MCP_RESOURCE_DIRECTORY,
  type McpCliSnippet,
  type McpConnectHealthMetadata,
  type McpConnectKeyEvent,
  type NavigatorModelContextLike,
  REMOTE_MCP_TOOL_NAMES,
  SAFE_AGENT_GUARDRAILS,
  shouldToggleMcpConnectKey,
} from './model.ts';

export const MCP_CONNECT_STYLE_ID = 'aw-mcp-connect-style';
export const MCP_CONNECT_TRIGGER_CLASS = 'aw-mcpc-trigger';
export const MCP_CONNECT_DIALOG_CLASS = 'aw-mcpc-dialog';

export const MCP_CONNECT_CSS = `
button.aw-mcpc-trigger {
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
  gap: 6px;
  min-height: 30px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.58);
  background: #101724;
  background-color: #101724;
  color: #f4f7fc;
  font: 600 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  cursor: pointer;
  pointer-events: auto;
}
:where(body:has(.aw-oneill-pill:not([hidden]))) button.aw-mcpc-trigger,
:where(body:has(.aw-first-light:not([hidden]))) button.aw-mcpc-trigger,
:where(body:has(.aw-webmcp-pill:not([hidden]))) button.aw-mcpc-trigger,
:where(body:has(.aw-live-presence:not([hidden]))) button.aw-mcpc-trigger,
:where(body:has(.aw-sd-host:not([hidden]))) button.aw-mcpc-trigger,
:where(body:has(.aw-se-root:not([hidden]))) button.aw-mcpc-trigger {
  top: 108px;
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-live-presence:not([hidden]))) button.aw-mcpc-trigger,
:where(body:has(.aw-webmcp-pill:not([hidden])):has(.aw-live-presence:not([hidden]))) button.aw-mcpc-trigger,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-webmcp-pill:not([hidden]))) button.aw-mcpc-trigger {
  top: 152px;
}
@media (max-width: 720px) {
  button.aw-mcpc-trigger {
    top: auto;
    right: auto;
    bottom: 56px;
    left: 50%;
    transform: translateX(-50%);
  }
}
button.aw-mcpc-trigger:hover:not(:disabled) {
  background: #1b2840;
  background-color: #1b2840;
  border-color: #baefff;
}
button.aw-mcpc-trigger:disabled,
.aw-mcpc-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
button.aw-mcpc-trigger:focus-visible,
dialog.aw-mcpc-dialog button:focus-visible {
  outline: 2px solid #ffc872;
  outline-offset: 2px;
}
html.aw-clean button.aw-mcpc-trigger,
body.aw-clean button.aw-mcpc-trigger,
body:has(.aw-ui.aw-clean) button.aw-mcpc-trigger,
.aw-ui.aw-clean button.aw-mcpc-trigger,
.aw-clean button.aw-mcpc-trigger,
html.aw-clean dialog.aw-mcpc-dialog,
body.aw-clean dialog.aw-mcpc-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-mcpc-dialog,
.aw-ui.aw-clean dialog.aw-mcpc-dialog,
.aw-clean dialog.aw-mcpc-dialog {
  display: none;
}
dialog.aw-mcpc-dialog {
  box-sizing: border-box;
  width: min(44rem, calc(100vw - 2rem));
  width: min(44rem, calc(100dvw - 2rem));
  max-height: calc(100dvh - 2.5rem);
  margin: auto;
  padding: 1.05rem 1.2rem;
  border-radius: 14px;
  border: 1px solid #6ba9d6;
  background: #0e1522;
  background-color: #0e1522;
  color: #f4f7fc;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 13px;
  line-height: 1.42;
  box-shadow: 0 24px 56px rgba(0, 0, 0, 0.72);
  overflow-y: auto;
}
dialog.aw-mcpc-dialog::backdrop {
  background: rgba(6, 9, 14, 0.68);
}
.aw-mcpc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.aw-mcpc-title {
  margin: 0;
  font-size: 1.15em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-mcpc-sub {
  margin: 0.25rem 0 0.8rem;
  font-size: 12px;
  color: #cbd7ea;
}
.aw-mcpc-section {
  padding: 0.72rem 0;
  border-top: 1px solid #29364e;
}
.aw-mcpc-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.45rem;
}
.aw-mcpc-section-title {
  margin: 0;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #93e5ff;
}
.aw-mcpc-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid #5c7094;
  background: #141c2c;
  background-color: #141c2c;
  color: #ffe3ab;
  font-size: 11px;
  font-weight: 700;
}
.aw-mcpc-code {
  margin: 0 0 0.55rem;
  padding: 0.65rem 0.75rem;
  border-radius: 8px;
  border: 1px solid #354764;
  background: #090e18;
  background-color: #090e18;
  color: #e6f0ff;
  font: 11.5px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  overflow-x: auto;
  white-space: pre;
}
.aw-mcpc-cli-list {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.aw-mcpc-cli-card {
  padding: 0.52rem 0.65rem;
  border-radius: 8px;
  border: 1px solid #29364e;
  background: #121a2a;
  background-color: #121a2a;
}
.aw-mcpc-cli-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.35rem;
}
.aw-mcpc-cli-label {
  font-size: 12px;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-mcpc-cli-card .aw-mcpc-code {
  margin: 0;
  padding: 0.45rem 0.6rem;
}
.aw-mcpc-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  align-items: center;
}
.aw-mcpc-btn {
  padding: 0.4em 0.8em;
  border-radius: 7px;
  border: 1px solid #5c7094;
  background: #141c2c;
  background-color: #141c2c;
  color: #f4f7fc;
  font: 600 12px/1.2 inherit;
  cursor: pointer;
}
.aw-mcpc-btn:hover:not(:disabled) {
  background: #1f2c44;
  background-color: #1f2c44;
  border-color: #93e5ff;
}
.aw-mcpc-btn-primary {
  background: #2c2416;
  background-color: #2c2416;
  color: #ffe3ab;
  border-color: #ffc872;
}
.aw-mcpc-btn-primary:hover:not(:disabled) {
  background: #3b2f1c;
  background-color: #3b2f1c;
}
.aw-mcpc-hint {
  margin: 0 0 0.65rem;
  padding: 0.48rem 0.65rem;
  border-radius: 8px;
  border: 1px solid #5c7094;
  background: #141c2c;
  background-color: #141c2c;
  color: #ffe3ab;
  font-size: 12px;
  line-height: 1.38;
}
.aw-mcpc-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  list-style: none;
  margin: 0 0 0.6rem;
  padding: 0;
}
.aw-mcpc-tool {
  padding: 2px 7px;
  border-radius: 5px;
  border: 1px solid #3e5273;
  background: #131d2e;
  background-color: #131d2e;
  color: #cbd7ea;
  font: 600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.aw-mcpc-guardrails {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
}
@media (max-width: 620px) {
  .aw-mcpc-guardrails {
    grid-template-columns: minmax(0, 1fr);
  }
}
.aw-mcpc-guard {
  padding: 0.5rem 0.65rem;
  border-radius: 8px;
  border: 1px solid #29364e;
  background: #121a2a;
  background-color: #121a2a;
}
.aw-mcpc-guard-title {
  display: block;
  font-size: 12px;
  font-weight: 700;
  color: #f4f7fc;
  margin-bottom: 0.15rem;
}
.aw-mcpc-guard-desc {
  display: block;
  font-size: 11.5px;
  color: #cbd7ea;
}
.aw-mcpc-rp-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
  list-style: none;
  margin: 0 0 0.55rem;
  padding: 0;
}
@media (max-width: 620px) {
  .aw-mcpc-rp-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.aw-mcpc-rp-card {
  padding: 0.48rem 0.62rem;
  border-radius: 8px;
  border: 1px solid #29364e;
  background: #121a2a;
  background-color: #121a2a;
}
.aw-mcpc-rp-uri {
  display: block;
  font: 700 11px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #93e5ff;
  margin-bottom: 0.15rem;
  word-break: break-all;
}
.aw-mcpc-rp-meta {
  display: block;
  font-size: 11px;
  color: #ffe3ab;
  margin-bottom: 0.15rem;
}
.aw-mcpc-rp-desc {
  display: block;
  font-size: 11.5px;
  color: #cbd7ea;
}
.aw-mcpc-status {
  margin: 0.4rem 0 0;
  min-height: 1.2em;
  font-size: 12px;
  color: #86e0a2;
}
@media (max-width: 600px) {
  dialog.aw-mcpc-dialog {
    width: calc(100vw - 20px);
    width: calc(100dvw - 20px);
    max-width: calc(100vw - 20px);
    max-width: calc(100dvw - 20px);
    padding: 0.85rem;
  }
  .aw-mcpc-btn {
    min-height: 36px;
  }
}
:where(body:has(.aw-p-tool-dock:not([hidden]))) dialog.aw-mcpc-dialog,
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-mcpc-dialog,
:where(body:has(.aw-toast.aw-show)) dialog.aw-mcpc-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-tool-dock:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-mcpc-dialog,
:where(body:has(.aw-p-tool-dock:not([hidden])):has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-mcpc-dialog {
  max-height: calc(100dvh - 240px);
}
@media (prefers-reduced-motion: reduce) {
  button.aw-mcpc-trigger,
  dialog.aw-mcpc-dialog,
  .aw-mcpc-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-mcpc-dialog,
  .aw-mcpc-code,
  .aw-mcpc-tool,
  .aw-mcpc-badge,
  .aw-mcpc-hint,
  .aw-mcpc-cli-card,
  .aw-mcpc-rp-card,
  .aw-mcpc-guard {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: ButtonText;
  }
  button.aw-mcpc-trigger,
  button.aw-mcpc-trigger:hover:not(:disabled),
  .aw-mcpc-btn,
  .aw-mcpc-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-mcpc-btn-primary,
  .aw-mcpc-btn-primary:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  button.aw-mcpc-trigger:disabled,
  .aw-mcpc-btn:disabled,
  .aw-mcpc-btn-primary:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  button.aw-mcpc-trigger:focus-visible,
  dialog.aw-mcpc-dialog button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-mcpc-title,
  .aw-mcpc-sub,
  .aw-mcpc-section-title,
  .aw-mcpc-cli-label,
  .aw-mcpc-guard-title,
  .aw-mcpc-guard-desc,
  .aw-mcpc-rp-uri,
  .aw-mcpc-rp-meta,
  .aw-mcpc-rp-desc,
  .aw-mcpc-status {
    color: CanvasText;
  }
}
`;

export interface AttachMcpConnectOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly copyText?: (text: string) => Promise<boolean> | boolean;
  readonly navigate?: (relativeUrl: string) => void;
  readonly fetchFn?: typeof fetch | null;
}

export interface McpConnectHandle {
  isOpen(): boolean;
  open(): void;
  close(): void;
  toggle(): boolean;
  getMcpConfigJson(): string;
  getExplorerPrompt(): string;
  getSharedWorldUrl(): string;
  getCliSnippets(): readonly McpCliSnippet[];
  getHostedHealth(): McpConnectHealthMetadata | null;
  stop(): void;
}

async function defaultCopyText(
  win: (Window & typeof globalThis) | undefined,
  doc: Document | undefined,
  text: string,
): Promise<boolean> {
  try {
    if (typeof win?.navigator?.clipboard?.writeText === 'function') {
      await win.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard API denied or unavailable; fall back to execCommand.
  }
  if (
    doc &&
    typeof doc.createElement === 'function' &&
    doc.body &&
    typeof doc.body.appendChild === 'function' &&
    typeof doc.execCommand === 'function'
  ) {
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    doc.body.appendChild(ta);
    try {
      ta.select();
      return Boolean(doc.execCommand('copy'));
    } catch {
      return false;
    } finally {
      ta.remove();
    }
  }
  return false;
}

const mcpConnectStyleRefs = new WeakMap<
  Document,
  { count: number; el: HTMLStyleElement | null; owned: boolean }
>();

function safeCall(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate telemetry, DOM, and listener errors.
  }
}

function acquireMcpConnectStyle(doc: Document): void {
  const existing = mcpConnectStyleRefs.get(doc);
  if (existing) {
    existing.count += 1;
    return;
  }
  let el: HTMLStyleElement | null = null;
  let owned = false;
  try {
    const existingStyle =
      typeof doc.getElementById === 'function'
        ? (doc.getElementById(MCP_CONNECT_STYLE_ID) as HTMLStyleElement | null)
        : null;
    if (existingStyle) {
      el = existingStyle;
    } else if (doc.head && typeof doc.head.appendChild === 'function') {
      const nextStyle = doc.createElement('style');
      nextStyle.id = MCP_CONNECT_STYLE_ID;
      nextStyle.textContent = MCP_CONNECT_CSS;
      doc.head.appendChild(nextStyle);
      el = nextStyle;
      owned = true;
    }
  } catch {
    // Ignore style injection errors on minimal stubs.
  }
  mcpConnectStyleRefs.set(doc, { count: 1, el, owned });
}

function releaseMcpConnectStyle(doc: Document): void {
  const existing = mcpConnectStyleRefs.get(doc);
  if (!existing) return;
  existing.count -= 1;
  if (existing.count <= 0) {
    mcpConnectStyleRefs.delete(doc);
    if (existing.owned && existing.el) {
      safeCall(() => existing.el?.remove?.());
    }
  }
}

export function attachMcpConnect(app: App, opts: AttachMcpConnectOptions = {}): McpConnectHandle {
  const safeOpts: AttachMcpConnectOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);

  let stopped = false;
  let openState = false;
  let returnFocusEl: HTMLElement | null = null;

  let styleAcquired = false;
  let triggerBtn: HTMLButtonElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let codeEl: HTMLPreElement | null = null;
  let cliCodeEls = new Map<string, HTMLPreElement>();
  let webMcpBadgeEl: HTMLSpanElement | null = null;
  let webMcpDescEl: HTMLParagraphElement | null = null;
  let optionBHintEl: HTMLParagraphElement | null = null;
  let healthBadgeEl: HTMLSpanElement | null = null;
  let statusEl: HTMLParagraphElement | null = null;
  let hostedHealth: McpConnectHealthMetadata | null = null;
  let healthLoadStarted = false;
  let healthAbort: AbortController | null = null;

  function liveWorldGeneratorCount(): number {
    try {
      return listWorldGeneratorMeta().length;
    } catch {
      return 26;
    }
  }

  function currentOrigin(): string {
    return win?.location?.origin ?? 'https://arcward.app';
  }

  function currentRingName(): string {
    return app.spec?.name ?? app.address?.ring ?? 'amber-reach';
  }

  function getMcpConfigJson(): string {
    return buildMcpServerConfigJson(currentOrigin());
  }

  function getSharedWorldUrl(): string {
    return buildSharedWorldRelativeUrl({
      ringName: currentRingName(),
      pathname: win?.location?.pathname,
      search: win?.location?.search,
      hash: win?.location?.hash,
      enableWebMcpSuite: true,
    });
  }

  function getExplorerPrompt(): string {
    let livePos = null;
    try {
      livePos = app?.readLiveView?.()?.pos ?? null;
    } catch {
      livePos = null;
    }
    if (!livePos) {
      try {
        livePos = app?.readCurrentView?.()?.pos ?? null;
      } catch {
        livePos = null;
      }
    }
    const inSharedWorld =
      typeof win?.location?.pathname === 'string' && /^\/w\/[^/]+/i.test(win.location.pathname);
    return buildExplorerPrompt({
      origin: currentOrigin(),
      ringName: currentRingName(),
      worldSummary: describeWorldPreset(app?.spec),
      sharedRelativeUrl: getSharedWorldUrl(),
      pos: livePos,
      spec: app?.spec,
      worldGeneratorCount: liveWorldGeneratorCount(),
      inSharedWorld,
      hostedHealth,
    });
  }

  function getCliSnippets(): readonly McpCliSnippet[] {
    return buildMcpExplorerCliSnippets({
      origin: currentOrigin(),
      ringName: currentRingName(),
      spec: app.spec,
    });
  }

  function syncDialogContent(): void {
    if (!dialog) return;
    if (codeEl) {
      codeEl.textContent = getMcpConfigJson();
    }
    const snippets = getCliSnippets();
    for (const snip of snippets) {
      const pre = cliCodeEls.get(snip.id);
      if (pre) pre.textContent = snip.command;
    }
    const status = detectWebMcpStatus(
      win?.navigator as NavigatorModelContextLike | undefined,
      app.flags ?? [],
      win?.location?.pathname,
    );
    if (webMcpBadgeEl) {
      if (status.apiAvailable && status.flagEnabled) {
        webMcpBadgeEl.textContent = `WebMCP v10 Active (${status.tools.length} tools)`;
      } else if (status.apiAvailable) {
        webMcpBadgeEl.textContent = 'navigator.modelContext Ready';
      } else {
        webMcpBadgeEl.textContent = 'Browser WebMCP Unavailable';
      }
    }
    if (healthBadgeEl) {
      if (hostedHealth?.shortCommit) {
        const envPart = hostedHealth.env ? ` · ${hostedHealth.env}` : '';
        healthBadgeEl.textContent = `Build ${hostedHealth.shortCommit}${envPart}`;
        healthBadgeEl.hidden = false;
      } else {
        healthBadgeEl.textContent = `${liveWorldGeneratorCount()} WASM generators`;
        healthBadgeEl.hidden = false;
      }
    }
    if (optionBHintEl) {
      const hint = buildOptionBPreviewHint(app.spec);
      optionBHintEl.textContent = hint ?? '';
      optionBHintEl.hidden = !hint;
    }
    if (webMcpDescEl) {
      const worldLabel = status.inSharedWorld
        ? `Connected in shared world /w/${currentRingName()}.`
        : `Currently on private /r/${currentRingName()} — switch to /w/ (?flags=shared-edits,live-presence) to explore alongside AI agents.`;
      webMcpDescEl.textContent = worldLabel;
    }
  }

  async function handleCopy(
    kind:
      | 'config'
      | 'prompt'
      | 'brief-uri'
      | 'terrain-profile-uri'
      | 'transit-caves-uri'
      | McpCliSnippet['id'],
  ): Promise<void> {
    if (stopped) return;
    let text: string;
    let label: string;
    if (kind === 'config') {
      text = getMcpConfigJson();
      label = 'MCP server JSON';
    } else if (kind === 'prompt') {
      text = getExplorerPrompt();
      label = 'Explorer prompt';
    } else if (kind === 'brief-uri') {
      text = buildExpeditionBriefUri(currentRingName());
      label = 'Expedition Brief URI';
    } else if (kind === 'terrain-profile-uri') {
      text = buildTerrainProfileUri(currentRingName());
      label = 'Terrain Profile URI';
    } else if (kind === 'transit-caves-uri') {
      text = buildTransitCavesUri(currentRingName());
      label = 'Transit & Caves URI';
    } else {
      const match = getCliSnippets().find((s) => s.id === kind);
      if (!match) return;
      text = match.command;
      label = `${match.label} CLI command`;
    }
    let ok = false;
    try {
      ok = Boolean(
        safeOpts.copyText
          ? await Promise.resolve(safeOpts.copyText(text))
          : await defaultCopyText(win, doc, text),
      );
    } catch {
      ok = false;
    }
    if (stopped || !statusEl) return;
    statusEl.textContent = ok
      ? `Copied ${label} to clipboard.`
      : `Clipboard unavailable — select and copy ${label} above.`;
    safeCall(() => obs.event('mcp_connect.copy', { kind, ok }));
  }

  function handleSwitchSharedWorld(): void {
    if (stopped) return;
    const url = getSharedWorldUrl();
    if (!isSafeRelativeNavigationUrl(url)) return;
    safeCall(() => obs.event('mcp_connect.switch_shared_world', { ring: currentRingName() }));
    if (safeOpts.navigate) {
      safeCall(() => safeOpts.navigate?.(url));
      return;
    }
    try {
      win?.location?.assign(url);
    } catch {
      // Ignore navigation failures in sandboxed test environments.
    }
  }

  function buildUi(): void {
    if (!doc || typeof doc.createElement !== 'function') return;

    acquireMcpConnectStyle(doc);
    styleAcquired = true;

    if (!doc.body || typeof doc.body.appendChild !== 'function') return;

    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = MCP_CONNECT_TRIGGER_CLASS;
    trigger.setAttribute('data-panel', 'mcp-connect');
    trigger.setAttribute(
      'aria-label',
      `Invite an AI Agent via MCP or WebMCP (${MCP_CONNECT_HOTKEY_LABEL})`,
    );
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.textContent = 'Invite AI Agent';
    trigger.addEventListener('click', () => {
      if (!stopped) toggle();
    });
    doc.body.appendChild(trigger);
    triggerBtn = trigger;

    const dlg = doc.createElement('dialog');
    dlg.className = MCP_CONNECT_DIALOG_CLASS;
    dlg.setAttribute('aria-label', 'Invite an AI Agent (MCP & WebMCP)');

    // Header
    const head = doc.createElement('div');
    head.className = 'aw-mcpc-head';
    const title = doc.createElement('h2');
    title.className = 'aw-mcpc-title';
    title.textContent = 'Invite an AI Agent';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-mcpc-btn';
    closeBtn.setAttribute('aria-label', 'Close Invite an AI Agent modal');
    closeBtn.textContent = 'Close (Esc)';
    closeBtn.addEventListener('click', () => {
      if (!stopped) close();
    });
    head.appendChild(title);
    head.appendChild(closeBtn);

    const generatorCount = liveWorldGeneratorCount();
    const sub = doc.createElement('p');
    sub.className = 'aw-mcpc-sub';
    sub.textContent = `Connect an external Remote MCP v9 agent (${REMOTE_MCP_TOOL_NAMES.length} tools · ${MCP_RESOURCE_DIRECTORY.length} resources · ${generatorCount} WASM world generators) or in-browser WebMCP v10 explorer (${MCP_CONNECT_HOTKEY_LABEL}).`;

    const buildBadge = doc.createElement('span');
    buildBadge.className = 'aw-mcpc-badge';
    buildBadge.setAttribute('data-hosted-health', '');
    buildBadge.textContent = `${generatorCount} WASM generators`;
    head.insertBefore(buildBadge, closeBtn);

    const hintEl = doc.createElement('p');
    hintEl.className = 'aw-mcpc-hint';
    hintEl.setAttribute('data-option-b-hint', '');
    hintEl.hidden = true;

    // Section 1: External MCP v9 Client Setup
    const s1 = doc.createElement('section');
    s1.className = 'aw-mcpc-section';
    const s1Head = doc.createElement('div');
    s1Head.className = 'aw-mcpc-section-head';
    const s1Title = doc.createElement('h3');
    s1Title.className = 'aw-mcpc-section-title';
    s1Title.textContent = `External MCP v9 Client Setup (POST /mcp · ${REMOTE_MCP_TOOL_NAMES.length} tools · ${generatorCount} generators)`;
    s1Head.appendChild(s1Title);

    const pre = doc.createElement('pre');
    pre.className = 'aw-mcpc-code';

    const remoteToolsList = doc.createElement('ul');
    remoteToolsList.className = 'aw-mcpc-tools';
    remoteToolsList.setAttribute('data-tool-dir', 'remote-mcp');
    for (const toolName of REMOTE_MCP_TOOL_NAMES) {
      const li = doc.createElement('li');
      li.className = 'aw-mcpc-tool';
      li.textContent = toolName;
      remoteToolsList.appendChild(li);
    }

    const s1Actions = doc.createElement('div');
    s1Actions.className = 'aw-mcpc-actions';
    const copyConfigBtn = doc.createElement('button');
    copyConfigBtn.type = 'button';
    copyConfigBtn.className = 'aw-mcpc-btn';
    copyConfigBtn.setAttribute('data-action', 'copy-config');
    copyConfigBtn.textContent = 'Copy MCP Client JSON';
    copyConfigBtn.addEventListener('click', () => {
      void handleCopy('config');
    });

    const copyPromptBtn = doc.createElement('button');
    copyPromptBtn.type = 'button';
    copyPromptBtn.className = 'aw-mcpc-btn aw-mcpc-btn-primary';
    copyPromptBtn.setAttribute('data-action', 'copy-prompt');
    copyPromptBtn.textContent = 'Copy Explorer Prompt';
    copyPromptBtn.addEventListener('click', () => {
      void handleCopy('prompt');
    });

    const copyBriefUriBtn = doc.createElement('button');
    copyBriefUriBtn.type = 'button';
    copyBriefUriBtn.className = 'aw-mcpc-btn';
    copyBriefUriBtn.setAttribute('data-action', 'copy-brief-uri');
    copyBriefUriBtn.textContent = 'Copy Brief URI';
    copyBriefUriBtn.addEventListener('click', () => {
      void handleCopy('brief-uri');
    });

    const copyCircuitCmdBtn = doc.createElement('button');
    copyCircuitCmdBtn.type = 'button';
    copyCircuitCmdBtn.className = 'aw-mcpc-btn';
    copyCircuitCmdBtn.setAttribute('data-action', 'copy-circuit-cmd');
    copyCircuitCmdBtn.textContent = 'Copy Circuit Command';
    copyCircuitCmdBtn.addEventListener('click', () => {
      void handleCopy('circuit');
    });

    const copyTransitCavesUriBtn = doc.createElement('button');
    copyTransitCavesUriBtn.type = 'button';
    copyTransitCavesUriBtn.className = 'aw-mcpc-btn';
    copyTransitCavesUriBtn.setAttribute('data-action', 'copy-transit-caves-uri');
    copyTransitCavesUriBtn.textContent = 'Copy Transit & Caves URI';
    copyTransitCavesUriBtn.addEventListener('click', () => {
      void handleCopy('transit-caves-uri');
    });

    const copyLaunchCmdBtn = doc.createElement('button');
    copyLaunchCmdBtn.type = 'button';
    copyLaunchCmdBtn.className = 'aw-mcpc-btn';
    copyLaunchCmdBtn.setAttribute('data-action', 'copy-launch-cmd');
    copyLaunchCmdBtn.textContent = 'Copy Launch Command';
    copyLaunchCmdBtn.addEventListener('click', () => {
      void handleCopy('launch');
    });

    s1Actions.appendChild(copyConfigBtn);
    s1Actions.appendChild(copyPromptBtn);
    s1Actions.appendChild(copyBriefUriBtn);
    s1Actions.appendChild(copyCircuitCmdBtn);
    s1Actions.appendChild(copyTransitCavesUriBtn);
    s1Actions.appendChild(copyLaunchCmdBtn);

    const status = doc.createElement('p');
    status.className = 'aw-mcpc-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    s1.appendChild(s1Head);
    s1.appendChild(pre);
    s1.appendChild(remoteToolsList);
    s1.appendChild(s1Actions);
    s1.appendChild(status);

    // Section 1b: Habitat-Aware `tools/mcp-explorer` CLI Snippets
    const sCli = doc.createElement('section');
    sCli.className = 'aw-mcpc-section';
    const sCliHead = doc.createElement('div');
    sCliHead.className = 'aw-mcpc-section-head';
    const sCliTitle = doc.createElement('h3');
    sCliTitle.className = 'aw-mcpc-section-title';
    const initialSnippets = getCliSnippets();
    sCliTitle.textContent = `Standalone CLI Snippets (tools/mcp-explorer v9 · ${initialSnippets.length} commands)`;
    sCliHead.appendChild(sCliTitle);

    cliCodeEls = new Map();
    const cliList = doc.createElement('div');
    cliList.className = 'aw-mcpc-cli-list';
    for (const snip of initialSnippets) {
      const card = doc.createElement('div');
      card.className = 'aw-mcpc-cli-card';
      card.setAttribute('data-cli-snippet', snip.id);

      const cHead = doc.createElement('div');
      cHead.className = 'aw-mcpc-cli-head';
      const cLabel = doc.createElement('span');
      cLabel.className = 'aw-mcpc-cli-label';
      cLabel.textContent = snip.label;
      const cCopy = doc.createElement('button');
      cCopy.type = 'button';
      cCopy.className = 'aw-mcpc-btn';
      cCopy.setAttribute('data-action', `copy-cli-${snip.id}`);
      cCopy.textContent = 'Copy';
      cCopy.addEventListener('click', () => {
        void handleCopy(snip.id);
      });
      cHead.appendChild(cLabel);
      cHead.appendChild(cCopy);

      const cPre = doc.createElement('pre');
      cPre.className = 'aw-mcpc-code';
      cPre.textContent = snip.command;
      cliCodeEls.set(snip.id, cPre);

      card.appendChild(cHead);
      card.appendChild(cPre);
      cliList.appendChild(card);
    }
    sCli.appendChild(sCliHead);
    sCli.appendChild(cliList);

    // Section 1c: Native MCP 2025-03-26 Resources & Prompts Directory
    const sRp = doc.createElement('section');
    sRp.className = 'aw-mcpc-section';
    sRp.setAttribute('data-section', 'mcp-resources-prompts');
    const sRpHead = doc.createElement('div');
    sRpHead.className = 'aw-mcpc-section-head';
    const sRpTitle = doc.createElement('h3');
    sRpTitle.className = 'aw-mcpc-section-title';
    sRpTitle.textContent = `Native MCP 2025-03-26 Resources (${MCP_RESOURCE_DIRECTORY.length}) & Prompts (${MCP_PROMPT_DIRECTORY.length})`;
    sRpHead.appendChild(sRpTitle);

    const resGrid = doc.createElement('ul');
    resGrid.className = 'aw-mcpc-rp-grid';
    resGrid.setAttribute('data-mcp-dir', 'resources');
    for (const r of MCP_RESOURCE_DIRECTORY) {
      const li = doc.createElement('li');
      li.className = 'aw-mcpc-rp-card';
      const u = doc.createElement('span');
      u.className = 'aw-mcpc-rp-uri';
      u.textContent = r.uri;
      const m = doc.createElement('span');
      m.className = 'aw-mcpc-rp-meta';
      m.textContent = `${r.kind} · ${r.mimeType}`;
      const d = doc.createElement('span');
      d.className = 'aw-mcpc-rp-desc';
      d.textContent = r.summary;
      li.appendChild(u);
      li.appendChild(m);
      li.appendChild(d);
      resGrid.appendChild(li);
    }

    const promptGrid = doc.createElement('ul');
    promptGrid.className = 'aw-mcpc-rp-grid';
    promptGrid.setAttribute('data-mcp-dir', 'prompts');
    for (const p of MCP_PROMPT_DIRECTORY) {
      const li = doc.createElement('li');
      li.className = 'aw-mcpc-rp-card';
      const n = doc.createElement('span');
      n.className = 'aw-mcpc-rp-uri';
      n.textContent = p.name;
      const a = doc.createElement('span');
      a.className = 'aw-mcpc-rp-meta';
      a.textContent = `prompt · ${p.args}`;
      const d = doc.createElement('span');
      d.className = 'aw-mcpc-rp-desc';
      d.textContent = p.summary;
      li.appendChild(n);
      li.appendChild(a);
      li.appendChild(d);
      promptGrid.appendChild(li);
    }

    sRp.appendChild(sRpHead);
    sRp.appendChild(resGrid);
    sRp.appendChild(promptGrid);

    // Section 2: Live WebMCP v8 Status Card
    const s2 = doc.createElement('section');
    s2.className = 'aw-mcpc-section';
    const s2Head = doc.createElement('div');
    s2Head.className = 'aw-mcpc-section-head';
    const s2Title = doc.createElement('h3');
    s2Title.className = 'aw-mcpc-section-title';
    const initialStatus = detectWebMcpStatus(
      win?.navigator as NavigatorModelContextLike | undefined,
      app.flags ?? [],
      win?.location?.pathname,
    );
    s2Title.textContent = `Live WebMCP v10 Browser Tools (${initialStatus.tools.length} tools)`;
    const badge = doc.createElement('span');
    badge.className = 'aw-mcpc-badge';
    s2Head.appendChild(s2Title);
    s2Head.appendChild(badge);

    const s2Desc = doc.createElement('p');
    s2Desc.className = 'aw-mcpc-sub';

    const toolsList = doc.createElement('ul');
    toolsList.className = 'aw-mcpc-tools';
    toolsList.setAttribute('data-tool-dir', 'webmcp');
    for (const toolName of initialStatus.tools) {
      const li = doc.createElement('li');
      li.className = 'aw-mcpc-tool';
      li.textContent = toolName;
      toolsList.appendChild(li);
    }

    const switchBtn = doc.createElement('button');
    switchBtn.type = 'button';
    switchBtn.className = 'aw-mcpc-btn aw-mcpc-btn-primary';
    switchBtn.setAttribute('data-action', 'switch-shared');
    switchBtn.textContent = 'Open Shared World (/w/ + shared-edits + live-presence + WebMCP)';
    switchBtn.addEventListener('click', handleSwitchSharedWorld);

    s2.appendChild(s2Head);
    s2.appendChild(s2Desc);
    s2.appendChild(toolsList);
    s2.appendChild(switchBtn);

    // Section 3: Safe Agent Guardrails
    const s3 = doc.createElement('section');
    s3.className = 'aw-mcpc-section';
    const s3Title = doc.createElement('h3');
    s3Title.className = 'aw-mcpc-section-title';
    s3Title.textContent = 'Safe Agent Guardrails';
    s3Title.style.marginBottom = '0.45rem';

    const guardList = doc.createElement('ul');
    guardList.className = 'aw-mcpc-guardrails';
    for (const g of SAFE_AGENT_GUARDRAILS) {
      const li = doc.createElement('li');
      li.className = 'aw-mcpc-guard';
      const gTitle = doc.createElement('span');
      gTitle.className = 'aw-mcpc-guard-title';
      gTitle.textContent = g.label;
      const gDesc = doc.createElement('span');
      gDesc.className = 'aw-mcpc-guard-desc';
      gDesc.textContent = g.detail;
      li.appendChild(gTitle);
      li.appendChild(gDesc);
      guardList.appendChild(li);
    }
    s3.appendChild(s3Title);
    s3.appendChild(guardList);

    dlg.appendChild(head);
    dlg.appendChild(sub);
    dlg.appendChild(hintEl);
    dlg.appendChild(s1);
    dlg.appendChild(sCli);
    dlg.appendChild(sRp);
    dlg.appendChild(s2);
    dlg.appendChild(s3);

    dlg.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      if (!stopped) close();
    });
    dlg.addEventListener('close', () => {
      if (stopped || !openState) return;
      syncClosedUiState();
      obs.event('mcp_connect.toggle', { open: false });
    });
    dlg.addEventListener('click', (ev) => {
      if (stopped || ev.target !== dlg) return;
      if (typeof dlg.getBoundingClientRect === 'function') {
        try {
          const rect = dlg.getBoundingClientRect();
          if (rect && rect.width > 0 && rect.height > 0) {
            const me = ev as MouseEvent;
            const inside =
              me.clientX >= rect.left &&
              me.clientX <= rect.right &&
              me.clientY >= rect.top &&
              me.clientY <= rect.bottom;
            if (inside) return;
          }
        } catch {
          // Fall through on minimal DOM stubs.
        }
      }
      close();
    });

    doc.body.appendChild(dlg);
    dialog = dlg;
    codeEl = pre;
    webMcpBadgeEl = badge;
    webMcpDescEl = s2Desc;
    optionBHintEl = hintEl;
    healthBadgeEl = buildBadge;
    statusEl = status;
    syncDialogContent();
  }

  function ensureHostedHealthLoaded(): void {
    if (stopped || healthLoadStarted) return;
    const explicitFetch = safeOpts.fetchFn;
    const protocol = win?.location?.protocol ?? '';
    const canAutoFetch =
      explicitFetch !== undefined
        ? explicitFetch !== null
        : protocol === 'https:' || protocol === 'http:';
    if (!canAutoFetch) return;
    healthLoadStarted = true;
    healthAbort = typeof AbortController === 'function' ? new AbortController() : null;
    void fetchMcpConnectHealth({
      origin: win?.location?.origin,
      ...(explicitFetch !== undefined ? { fetchFn: explicitFetch } : {}),
      ...(healthAbort ? { signal: healthAbort.signal } : {}),
    }).then((result) => {
      if (stopped || !result) return;
      hostedHealth = result;
      syncDialogContent();
    });
  }

  function restoreFocusIfVisible(): void {
    const target = returnFocusEl;
    returnFocusEl = null;
    if (isCleanViewActive(doc) || doc?.body?.classList?.contains?.('aw-clean')) return;
    if (target?.isConnected && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // Ignore focus errors on detached or minimal DOM stubs.
      }
    }
  }

  function syncClosedUiState(): void {
    openState = false;
    triggerBtn?.setAttribute('aria-expanded', 'false');
    restoreFocusIfVisible();
  }

  function open(): void {
    if (stopped || openState) return;
    openState = true;
    syncDialogContent();
    ensureHostedHealthLoaded();
    if (statusEl) statusEl.textContent = '';
    returnFocusEl = (doc?.activeElement as HTMLElement | null) ?? triggerBtn;
    try {
      app.exitPointerLock?.();
    } catch {
      // Ignore pointer-lock exit failures.
    }
    if (dialog) {
      if (dialog.isConnected && typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
    }
    triggerBtn?.setAttribute('aria-expanded', 'true');
    obs.event('mcp_connect.toggle', { open: true });
  }

  function close(): void {
    const isDomOpen = Boolean(dialog?.open || dialog?.hasAttribute?.('open'));
    if (!openState && !isDomOpen) return;
    syncClosedUiState();
    if (dialog) {
      if (typeof dialog.close === 'function' && dialog.open) {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      } else {
        dialog.removeAttribute('open');
      }
    }
    if (!stopped) {
      obs.event('mcp_connect.toggle', { open: false });
    }
  }

  function toggle(): boolean {
    if (stopped) return false;
    if (openState) close();
    else open();
    return openState;
  }

  function hasStackedModalOpen(): boolean {
    if (!doc) return false;
    if (typeof doc.querySelectorAll === 'function') {
      try {
        for (const el of doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])')) {
          if (el !== dialog) return true;
        }
        return false;
      } catch {
        // Fall through.
      }
    }
    if (hasOpenModalDialog(doc)) return true;
    return false;
  }

  // Guarded document view excluding our own `<dialog>` and isolating `activeElement` to
  // descendants of `dialog`, so a background `<input>` outside the modal never blocks Escape
  // while stacked-modal, IME 229, modifier, and full Clean View guards still apply cleanly.
  const escapeGuardDoc: KeyboardGuardDocumentLike | undefined = doc
    ? {
        get activeElement() {
          const ae = doc.activeElement;
          return ae && dialog && typeof dialog.contains === 'function' && dialog.contains(ae)
            ? ae
            : null;
        },
        get documentElement() {
          return doc.documentElement;
        },
        querySelector(selector: string) {
          if (selector === 'dialog[open]' || selector === '[aria-modal="true"]:not([hidden])') {
            return hasStackedModalOpen() ? ({} as Element) : null;
          }
          return typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null;
        },
      }
    : undefined;

  const onCaptureKeyDown = (ev: Event): void => {
    if (stopped) return;
    const ke = ev as unknown as McpConnectKeyEvent & {
      key?: string;
      preventDefault?: () => void;
      stopPropagation?: () => void;
    };
    const isCurrentlyOpen = openState || Boolean(dialog?.open || dialog?.hasAttribute?.('open'));
    if (isCurrentlyOpen && (ke.code === 'Escape' || ke.key === 'Escape')) {
      if (doc?.body?.classList?.contains?.('aw-clean')) return;
      if (!shouldHandlePanelEscape(ke as KeyboardEventLike, escapeGuardDoc)) return;
      ke.preventDefault?.();
      ke.stopPropagation?.();
      close();
      return;
    }
    if (!shouldToggleMcpConnectKey(ke, doc, dialog)) return;
    ke.preventDefault?.();
    toggle();
  };

  buildUi();
  safeCall(() => win?.addEventListener('keydown', onCaptureKeyDown, true));
  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.(() => {
      if (!stopped && openState) syncDialogContent();
    });
  } catch {
    offRing = undefined;
  }

  return {
    isOpen: () => openState,
    open,
    close,
    toggle,
    getMcpConfigJson,
    getExplorerPrompt,
    getSharedWorldUrl,
    getCliSnippets,
    getHostedHealth: () => hostedHealth,
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(() => healthAbort?.abort());
      healthAbort = null;
      close();
      safeCall(() => win?.removeEventListener('keydown', onCaptureKeyDown, true));
      safeCall(offRing);
      safeCall(() => triggerBtn?.remove());
      safeCall(() => dialog?.remove());
      if (styleAcquired && doc) {
        styleAcquired = false;
        releaseMcpConnectStyle(doc);
      }
      triggerBtn = null;
      dialog = null;
      codeEl = null;
      cliCodeEls.clear();
      webMcpBadgeEl = null;
      webMcpDescEl = null;
      optionBHintEl = null;
      healthBadgeEl = null;
      statusEl = null;
      returnFocusEl = null;
    },
  };
}
