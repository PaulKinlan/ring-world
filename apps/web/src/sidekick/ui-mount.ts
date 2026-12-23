// Right-hand play rail, text command form, voice PTT, and HUD panel mounting for `?flags=sidekick` (#4881).
import type { MainToSim, SidekickState } from '@arcward/core';
import { createSidekickCommands } from './commands/dispatch.ts';
import { mountSidekickCommands } from './commands/index.ts';
import { mountSidekickPanel, type SidekickPanelInput } from './hud/index.ts';
import { createPushToTalk } from './voice/index.ts';

type DirectCommandMsg = Extract<
  MainToSim,
  { type: 'sidekickTask' | 'sidekickRecall' | 'sidekickUndo' }
>;

interface SidekickUiMountOptions {
  readonly root?: HTMLElement;
  readonly flags: readonly string[];
  readonly ownerId: string;
  readonly sidekick: string;
  readonly initialState: Omit<SidekickState, 'pose'>;
  readonly handoffAvailable: boolean;
  readonly nextCommandId: () => string;
  readonly lastEditTaskId: () => string | undefined;
  readonly onSubmitText: (text: string) => void;
  readonly onDirectSend: (message: DirectCommandMsg) => void;
  readonly onRecall: () => void;
  readonly onUndo: (taskId: string) => void;
  readonly onHandoffChange: (enabled: boolean) => void;
}

interface SidekickUiMount {
  readonly panelElement: HTMLDialogElement | null;
  readonly openerButton: HTMLButtonElement | null;
  handleDirectCommand(text: string): boolean;
  updatePanel(input: SidekickPanelInput): void;
  say(text: string): void;
  dispose(): void;
}

const RAIL_CSS = `
.aw-sidekick-rail {
  position: fixed;
  right: 12px;
  --rail-bottom: max(72px, calc(var(--corner-offset, 0px) + 8px));
  bottom: var(--rail-bottom);
  max-block-size: calc(100dvh - var(--rail-bottom) - 12px - env(safe-area-inset-top));
  z-index: var(--aw-z-hud-pill, 15);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}
.aw-sidekick-rail:has(dialog[open]) { z-index: var(--aw-z-hud-popover, 50); }
.aw-sidekick-opener {
  /* Keep the toggle in place above the vehicle strip as the dialog grows upward. */
  order: 1;
  pointer-events: auto;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid rgba(255, 200, 114, 0.45);
  background: rgba(14, 20, 29, 0.88);
  color: #f3f7fc;
  font: 600 13px/1 system-ui, -apple-system, sans-serif;
  cursor: pointer;
}
.aw-sidekick-opener:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
.aw-sidekick-form {
  display: flex;
  gap: 6px;
  margin-block: 8px;
}
.aw-sidekick-input {
  flex: 1 1 auto;
  min-inline-size: 0;
  min-block-size: 36px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 210, 240, 0.28);
  background: rgba(10, 15, 22, 0.85);
  color: #f3f7fc;
  font: inherit;
}
`;

// The vehicle controls and privacy card share a stack that can mount after the rail.
function watchHudCorner(host: HTMLElement, rail: HTMLElement, signal: AbortSignal): void {
  const pending = new MutationObserver(connect);
  function connect() {
    const hud = host.querySelector('.aw-ui');
    const corner = hud?.querySelector('.aw-bottom-right');
    if (!hud || !corner) return;
    pending.disconnect();
    const resize = new ResizeObserver(() => {
      const viewport = host.ownerDocument.documentElement.clientHeight;
      const offset = viewport - corner.getBoundingClientRect().top;
      rail.style.setProperty('--corner-offset', `${Math.ceil(offset)}px`);
    });
    // The HUD fills the viewport. In portrait the left stack moves the right stack up.
    resize.observe(hud);
    resize.observe(corner);
    const lower = hud.querySelector('.aw-bottom-left');
    if (lower) resize.observe(lower);
    signal.addEventListener('abort', () => resize.disconnect());
  }
  pending.observe(host, { childList: true, subtree: true });
  signal.addEventListener('abort', () => pending.disconnect());
  connect();
}

/** Mounts the DOM rail, HUD dialog, text command form, voice PTT, and direct commands (or headless commands in Node). */
export function mountSidekickUi(options: SidekickUiMountOptions): SidekickUiMount {
  const doc = options.root?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const hostParent = options.root ?? doc?.body ?? null;
  const commandSession = {
    ownerId: options.ownerId,
    sidekick: options.sidekick,
    nextCommandId: options.nextCommandId,
    lastEditTaskId: options.lastEditTaskId,
    send: options.onDirectSend,
  };

  if (!doc || !hostParent) {
    const headlessCommands = createSidekickCommands(commandSession);
    return {
      panelElement: null,
      openerButton: null,
      handleDirectCommand: (text) => headlessCommands.handle(text),
      updatePanel() {},
      say() {},
      dispose() {},
    };
  }

  const domAbort = new AbortController();
  const styleEl = doc.createElement('style');
  styleEl.textContent = RAIL_CSS;
  const railEl = doc.createElement('div');
  railEl.className = 'aw-sidekick-rail';
  const openerBtn = doc.createElement('button');
  openerBtn.type = 'button';
  openerBtn.className = 'aw-sidekick-opener';
  openerBtn.textContent = 'Sidekick';
  railEl.append(openerBtn);
  hostParent.append(styleEl, railEl);
  watchHudCorner(hostParent, railEl, domAbort.signal);

  const panel = mountSidekickPanel({
    rail: railEl,
    opener: openerBtn,
    initial: {
      state: options.initialState,
      handoff: { available: options.handoffAvailable, enabled: false },
    },
    onRecall: options.onRecall,
    onUndo: options.onUndo,
    onHandoffChange: options.onHandoffChange,
  });

  const form = doc.createElement('form');
  form.className = 'aw-sidekick-form';
  const input = doc.createElement('input');
  input.type = 'text';
  input.className = 'aw-sidekick-input';
  input.placeholder = 'Tell your sidekick…';
  input.setAttribute('aria-label', 'Sidekick command');
  const sendBtn = doc.createElement('button');
  sendBtn.type = 'submit';
  sendBtn.textContent = 'Send';
  form.append(input, sendBtn);
  form.addEventListener(
    'submit',
    (ev) => {
      ev.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      options.onSubmitText(text);
    },
    { signal: domAbort.signal },
  );
  const panelEl = railEl.querySelector<HTMLDialogElement>('dialog.aw-sidekick');
  const formHost = panelEl ?? railEl;
  formHost.append(form);

  const voice = createPushToTalk({
    root: formHost,
    flags: options.flags,
    onTranscript: options.onSubmitText,
  });

  const commands = mountSidekickCommands({
    ...commandSession,
    root: hostParent,
    flags: options.flags,
  });

  return {
    panelElement: panelEl,
    openerButton: openerBtn,
    handleDirectCommand: (text) => commands?.handle(text) ?? false,
    updatePanel: (next) => panel.update(next),
    say: (text) => voice?.reply(text),
    dispose() {
      domAbort.abort();
      commands?.dispose();
      voice?.dispose();
      panel.dispose();
      railEl.remove();
      styleEl.remove();
    },
  };
}
