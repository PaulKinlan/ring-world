// Shared stylesheet, Clean-View/DOM safety helpers, and event bus utilities for
// `tool-dock/discovery-goals.ts` (`#5375`, `#5977`, `#5979`, `#5106-safe`).
import type { RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';

const DISCOVERY_GOALS_STYLE_ID = 'aw-tool-dock-discovery-style';
export const FIRST_LIGHT_NEXT_HOST_CLASS = 'aw-fl-next';
export const FIRST_LIGHT_NEXT_EVENT = 'first-light:next';
export const LORE_JOURNEY_CLUE_EVENT = 'arcward:journey-clue';
export const LORE_OPEN_CLUE_EVENT = 'arcward:open-journey-clue';
export const LORE_SET_WAYPOINT_EVENT = 'arcward:set-journey-waypoint';
export const NEXT_PROMPT_TIMEOUT_MS = 12_000;

export const DISCOVERY_GOAL_TOOL_IDS: ReadonlySet<string> = new Set([
  'vista-hunts',
  'first-lap',
  'waypoints',
]);

const DISCOVERY_GOALS_CSS = `
details.aw-tooldock-discovery {
  border: 1px solid rgba(147, 229, 255, 0.24);
  border-radius: 0.55em;
  background: #0f1625;
  padding: 0.3rem 0.45rem;
}
summary.aw-tooldock-discovery-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-height: 36px;
  padding: 0.2rem 0.35rem;
  font-size: 0.88em;
  font-weight: 600;
  color: #cfe8ff;
  cursor: pointer;
  list-style: none;
  border-radius: 0.4em;
}
summary.aw-tooldock-discovery-summary::-webkit-details-marker { display: none; }
summary.aw-tooldock-discovery-summary::after {
  content: '+';
  font-size: 1em;
  color: #93e5ff;
}
details.aw-tooldock-discovery[open] > summary.aw-tooldock-discovery-summary::after {
  content: '−';
}
summary.aw-tooldock-discovery-summary:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
.aw-tooldock-discovery-items {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  margin-top: 0.35rem;
}
.aw-tooldock-clue-row {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.4rem 0.5rem;
  border-radius: 0.45em;
  border: 1px solid rgba(147, 229, 255, 0.34);
  background: rgba(19, 32, 51, 0.92);
  color: #dbeafe;
  font-size: 0.84em;
}
.aw-tooldock-clue-label {
  font-weight: 600;
  line-height: 1.35;
}
.aw-tooldock-clue-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.aw-tooldock-clue-btn {
  appearance: none;
  min-height: 28px;
  padding: 2px 10px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.5);
  background: rgba(147, 229, 255, 0.14);
  color: #e6f6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-tooldock-clue-btn:hover { background: rgba(147, 229, 255, 0.24); }
.aw-tooldock-clue-btn:focus-visible { outline: 2px solid #9be6ff; outline-offset: 2px; }
.${FIRST_LIGHT_NEXT_HOST_CLASS} {
  position: fixed;
  --aw-fl-base: 64px;
  --aw-fl-o: 0px;
  --aw-fl-f: 0px;
  --aw-fl-s: 0px;
  --aw-fl-l: 0px;
  --aw-fl-cg: 0px;
  --aw-fl-opt: 0px;
  --aw-fl-atlas: 0px;
  top: calc(
    var(--aw-fl-base) + var(--aw-fl-o) + var(--aw-fl-f) + var(--aw-fl-s) + var(--aw-fl-l) +
      var(--aw-fl-cg) + var(--aw-fl-opt) + var(--aw-fl-atlas)
  );
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-popover, 50);
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  max-width: min(520px, calc(100dvw - 24px));
  padding: 7px 12px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.38);
  background: rgba(11, 15, 24, 0.88);
  color: #f1f5f9;
  backdrop-filter: blur(8px);
  font: 500 12.5px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.38);
}
body:has(.aw-oneill-pill:not([hidden])) .${FIRST_LIGHT_NEXT_HOST_CLASS} { --aw-fl-o: 44px; }
body:has(.aw-first-light:not([hidden])) .${FIRST_LIGHT_NEXT_HOST_CLASS} { --aw-fl-f: 44px; }
body:has(.aw-sg-wrap:not([hidden])) .${FIRST_LIGHT_NEXT_HOST_CLASS} { --aw-fl-s: 44px; }
body:has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden])) .${FIRST_LIGHT_NEXT_HOST_CLASS} { --aw-fl-l: 44px; }
body:has(.aw-atlas-trigger:not([hidden])) .${FIRST_LIGHT_NEXT_HOST_CLASS} { --aw-fl-atlas: 52px; }
@media (max-width: 980px) {
  body:has(.aw-opt-trigger:not([hidden]):not(#arcward-ui *)) .${FIRST_LIGHT_NEXT_HOST_CLASS} { --aw-fl-opt: 70px; }
}
@media (max-width: 720px) {
  body:has(.aw-cg-trigger:not([hidden])) .${FIRST_LIGHT_NEXT_HOST_CLASS} { --aw-fl-cg: 52px; }
  body:has(.aw-cg-trigger:not([hidden])):has(.aw-opt-trigger:not([hidden]):not(#arcward-ui *)) .${FIRST_LIGHT_NEXT_HOST_CLASS} { --aw-fl-opt: 58px; }
}
.${FIRST_LIGHT_NEXT_HOST_CLASS}[hidden],
html.aw-clean .${FIRST_LIGHT_NEXT_HOST_CLASS},
body.aw-clean .${FIRST_LIGHT_NEXT_HOST_CLASS},
.aw-clean .${FIRST_LIGHT_NEXT_HOST_CLASS},
body:has(.aw-ui.aw-clean) .${FIRST_LIGHT_NEXT_HOST_CLASS} {
  display: none;
}
.aw-fl-next-btn {
  appearance: none;
  min-height: 28px;
  padding: 2px 10px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.55);
  background: rgba(147, 229, 255, 0.16);
  color: #e6f6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-fl-next-btn:hover { background: rgba(147, 229, 255, 0.28); }
.aw-fl-next-btn:focus-visible { outline: 2px solid #9be6ff; outline-offset: 2px; }
.aw-fl-next-close {
  appearance: none;
  min-width: 28px;
  min-height: 28px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.36);
  background: transparent;
  color: #cbd5e1;
  font: inherit;
  cursor: pointer;
}
.aw-fl-next-close:focus-visible { outline: 2px solid #9be6ff; outline-offset: 2px; }
@media (max-width: 640px), (pointer: coarse) {
  summary.aw-tooldock-discovery-summary,
  .aw-tooldock-clue-btn { min-height: 44px; }
  .aw-fl-next-btn, .aw-fl-next-close { min-height: 44px; min-width: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .${FIRST_LIGHT_NEXT_HOST_CLASS},
  details.aw-tooldock-discovery,
  .aw-tooldock-clue-row,
  .aw-tooldock-clue-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  details.aw-tooldock-discovery,
  .aw-tooldock-clue-row,
  .${FIRST_LIGHT_NEXT_HOST_CLASS} {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  summary.aw-tooldock-discovery-summary,
  .aw-tooldock-clue-btn,
  .aw-tooldock-clue-btn:hover,
  .aw-fl-next-btn,
  .aw-fl-next-btn:hover,
  .aw-fl-next-close,
  .aw-fl-next-close:hover {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  summary.aw-tooldock-discovery-summary:focus-visible,
  .aw-tooldock-clue-btn:focus-visible,
  .aw-fl-next-btn:focus-visible,
  .aw-fl-next-close:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

const styleUsers = new WeakMap<Document, number>();

export function acquireDiscoveryStyle(doc: Document): void {
  const count = styleUsers.get(doc) ?? 0;
  styleUsers.set(doc, count + 1);
  const host = doc.head ?? doc.documentElement;
  if (
    !host ||
    typeof doc.getElementById !== 'function' ||
    doc.getElementById(DISCOVERY_GOALS_STYLE_ID)
  ) {
    return;
  }
  const style = doc.createElement('style');
  style.id = DISCOVERY_GOALS_STYLE_ID;
  style.textContent = DISCOVERY_GOALS_CSS;
  host.append(style);
}

export function releaseDiscoveryStyle(doc: Document): void {
  const count = styleUsers.get(doc) ?? 0;
  const next = Math.max(0, count - 1);
  if (next === 0) {
    styleUsers.delete(doc);
    if (typeof doc.getElementById === 'function') {
      doc.getElementById(DISCOVERY_GOALS_STYLE_ID)?.remove();
    }
    return;
  }
  styleUsers.set(doc, next);
}

export function isCleanDoc(doc: Document): boolean {
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
    if (doc.body?.classList?.contains('aw-clean')) return true;
    if (
      typeof doc.querySelector === 'function' &&
      doc.querySelector('.aw-ui.aw-clean, .aw-clean')
    ) {
      return true;
    }
  } catch {
    // Isolate synthetic Document accessors.
  }
  return false;
}

export function safeRingKey(spec: RingSpec | undefined): string | null {
  if (!spec) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

export function dispatchBusEvent(
  win: Window | undefined,
  doc: Document | undefined,
  type: string,
  detail: unknown,
): void {
  const send = (target: EventTarget | undefined): void => {
    if (!target || typeof target.dispatchEvent !== 'function') return;
    try {
      if (typeof CustomEvent === 'function') {
        target.dispatchEvent(new CustomEvent(type, { detail }));
      } else {
        target.dispatchEvent({ type, detail } as unknown as Event);
      }
    } catch {
      // Ignore synthetic listener failures.
    }
  };
  send(doc as unknown as EventTarget | undefined);
  send(win as unknown as EventTarget | undefined);
}

export function attachBusListener(
  win: Window | undefined,
  doc: Document | undefined,
  type: string,
  handler: (ev: Event) => void,
): () => void {
  const handled = new WeakSet<Event>();
  const wrapped = (ev: Event): void => {
    if (ev && typeof ev === 'object') {
      if (handled.has(ev)) return;
      handled.add(ev);
    }
    handler(ev);
  };
  const targets: EventTarget[] = [];
  if (win && typeof win.addEventListener === 'function') targets.push(win);
  if (
    doc &&
    (doc as unknown) !== (win as unknown) &&
    typeof (doc as unknown as EventTarget).addEventListener === 'function'
  ) {
    targets.push(doc as unknown as EventTarget);
  }
  for (const target of targets) {
    try {
      target.addEventListener(type, wrapped);
    } catch {
      // Ignore synthetic listener failures.
    }
  }
  return () => {
    for (const target of targets) {
      if (typeof target.removeEventListener !== 'function') continue;
      try {
        target.removeEventListener(type, wrapped);
      } catch {
        // Ignore teardown errors.
      }
    }
  };
}

export function closeOpenDialog(doc: Document): void {
  if (typeof doc.querySelector !== 'function') return;
  const dialog = doc.querySelector<HTMLDialogElement>('dialog.aw-tooldock-dialog');
  if (!dialog?.open) return;
  try {
    if (typeof dialog.close === 'function') dialog.close();
    else {
      dialog.open = false;
      dialog.removeAttribute?.('open');
    }
  } catch {
    dialog.open = false;
  }
}

export function nodeContains(
  parent: Node | null | undefined,
  child: Node | null | undefined,
): boolean {
  if (!parent || !child) return false;
  if (typeof (parent as { contains?: (n: Node) => boolean }).contains === 'function') {
    return (parent as { contains: (n: Node) => boolean }).contains(child);
  }
  let cur: Node | null = child.parentNode;
  while (cur) {
    if (cur === parent) return true;
    cur = cur.parentNode;
  }
  return false;
}
