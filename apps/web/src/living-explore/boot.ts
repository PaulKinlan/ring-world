// Lazy-loaded Explore Modes drawer for `?flags=living-explore` (Concept Sweep Lens 1 #1, #2822).
// `#5106`-clean: zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, `body:has(.aw-ui.aw-clean)`.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { buildFlagHubUrl } from '../flag-hub/url.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  EXPLORE_MODE_PRESETS,
  type ExploreModePreset,
  LIVING_EXPLORE_FLAGS,
  type LivingExplorePlan,
} from './compose.ts';

export const LIVING_EXPLORE_EVENT = 'arcward:living-explore';

const STYLE_ID = 'aw-living-explore-style';
const WRAP_CLASS = 'aw-explore-modes';

const EXPLORE_MODES_CSS = `
.${WRAP_CLASS} {
  position: fixed;
  top: 12px;
  right: 168px;
  z-index: 41;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  font: 500 12px/1.3 system-ui, -apple-system, sans-serif;
  color: #edf6ff;
  pointer-events: auto;
}
.${WRAP_CLASS}__trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: rgba(12, 18, 26, 0.82);
  color: inherit;
  font: inherit;
  cursor: pointer;
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
}
.${WRAP_CLASS}__trigger:hover,
.${WRAP_CLASS}__trigger:focus-visible {
  background: rgba(24, 38, 54, 0.92);
  outline: 2px solid rgba(140, 210, 255, 0.8);
  outline-offset: 2px;
}
.${WRAP_CLASS}__drawer {
  width: min(268px, calc(100vw - 24px));
  padding: 10px;
  border-radius: 12px;
  border: 1px solid rgba(180, 224, 255, 0.28);
  background: rgba(10, 16, 24, 0.92);
  backdrop-filter: blur(12px);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.42);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.${WRAP_CLASS}__drawer[hidden] {
  display: none;
}
.${WRAP_CLASS}__meta {
  font-size: 11px;
  color: rgba(212, 232, 252, 0.78);
  padding: 0 2px 2px;
}
.${WRAP_CLASS}__item {
  appearance: none;
  text-align: left;
  width: 100%;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.18);
  background: rgba(255, 255, 255, 0.05);
  color: inherit;
  font: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.${WRAP_CLASS}__item:hover,
.${WRAP_CLASS}__item:focus-visible {
  background: rgba(128, 200, 255, 0.16);
  border-color: rgba(140, 210, 255, 0.5);
  outline: none;
}
.${WRAP_CLASS}__item-title {
  font-weight: 600;
}
.${WRAP_CLASS}__item-desc {
  font-size: 11px;
  color: rgba(216, 234, 252, 0.78);
}
body:has(.aw-ui.aw-clean) .${WRAP_CLASS},
.aw-clean .${WRAP_CLASS} {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .${WRAP_CLASS}__trigger,
  .${WRAP_CLASS}__item {
    transition: none;
  }
}
`;

export interface LivingExploreStatusDetail {
  readonly active: boolean;
  readonly open: boolean;
  readonly activeCount: number;
  readonly totalCount: number;
  readonly activeNames: readonly string[];
  readonly disabledNames: readonly string[];
  readonly missingNames: readonly string[];
}

export interface LivingExploreController {
  readonly open: boolean;
  readonly plan: LivingExplorePlan;
  setOpen(open: boolean): void;
  selectPreset(presetId: string): string | null;
  stop(): void;
}

export interface AttachLivingExploreOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly presets?: readonly ExploreModePreset[];
  readonly navigate?: (url: string) => void;
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate DOM, listener, navigation, and telemetry errors cleanly.
  }
}

function emitEvent(doc: Pick<Document, 'dispatchEvent'>, detail: LivingExploreStatusDetail): void {
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(LIVING_EXPLORE_EVENT, { detail }));
    } else {
      doc.dispatchEvent({ type: LIVING_EXPLORE_EVENT, detail } as unknown as Event);
    }
  } catch {
    // Isolate listener throws from controller transitions.
  }
}

/** Guards `Alt+Shift+L` (Explore Modes drawer toggle) against IME, repeat, inputs, modals & `.aw-clean`. */
export function shouldIgnoreExploreModesHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== 'KeyL') return true;
  const rawTarget =
    typeof e.composedPath === 'function' ? (e.composedPath()[0] ?? e.target) : e.target;
  if (
    isEditableKeyTarget(rawTarget as EventTarget | null | undefined) ||
    isEditableKeyTarget(doc.activeElement)
  ) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-ui.aw-clean') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on minimal DOM stubs.
    }
  }
  return false;
}

function ensureStyle(doc: Document): void {
  if (!doc?.head || typeof doc.createElement !== 'function') return;
  try {
    if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = EXPLORE_MODES_CSS;
    doc.head.appendChild(style);
  } catch {
    // Ignore style injection failures on minimal stubs.
  }
}

interface DrawerDom {
  readonly root: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly drawer: HTMLElement;
  readonly remove: () => void;
}

function mountDrawer(
  doc: Document,
  presets: readonly ExploreModePreset[],
  activeCount: number,
  totalCount: number,
  onToggle: () => void,
  onSelect: (presetId: string) => void,
): DrawerDom | null {
  if (!doc?.body || typeof doc.createElement !== 'function') return null;
  try {
    ensureStyle(doc);
    const root = doc.createElement('div');
    root.className = WRAP_CLASS;
    root.dataset.panel = 'living-explore';

    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = `${WRAP_CLASS}__trigger`;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-keyshortcuts', 'Alt+Shift+L');
    trigger.textContent = `Explore Modes · ${activeCount}/${totalCount}`;

    const drawer = doc.createElement('div');
    drawer.className = `${WRAP_CLASS}__drawer`;
    drawer.setAttribute('role', 'region');
    drawer.setAttribute('aria-label', 'Explore Modes');
    drawer.hidden = true;

    const meta = doc.createElement('div');
    meta.className = `${WRAP_CLASS}__meta`;
    meta.textContent = `Living Explore (${activeCount}/${totalCount} modules active · Shift+F for all flags)`;
    drawer.appendChild(meta);

    const removers: Array<() => void> = [];
    for (const preset of presets) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = `${WRAP_CLASS}__item`;
      btn.dataset.preset = preset.id;

      const title = doc.createElement('span');
      title.className = `${WRAP_CLASS}__item-title`;
      title.textContent = preset.label;

      const desc = doc.createElement('span');
      desc.className = `${WRAP_CLASS}__item-desc`;
      desc.textContent = preset.summary;

      btn.appendChild(title);
      btn.appendChild(desc);

      const onClick = () => onSelect(preset.id);
      btn.addEventListener('click', onClick);
      removers.push(() => btn.removeEventListener('click', onClick));
      drawer.appendChild(btn);
    }

    const onTriggerClick = () => onToggle();
    const onKeyStop = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if (
        ke.code === 'Escape' ||
        (ke.altKey && ke.shiftKey && !ke.ctrlKey && !ke.metaKey && ke.code === 'KeyL')
      ) {
        return;
      }
      ev.stopPropagation();
    };
    trigger.addEventListener('click', onTriggerClick);
    root.addEventListener('keydown', onKeyStop);

    root.appendChild(trigger);
    root.appendChild(drawer);
    doc.body.appendChild(root);

    return {
      root,
      trigger,
      drawer,
      remove() {
        safeCall(() => trigger.removeEventListener('click', onTriggerClick));
        safeCall(() => root.removeEventListener('keydown', onKeyStop));
        for (const fn of removers) safeCall(fn);
        safeCall(() => root.remove());
      },
    };
  } catch {
    return null;
  }
}

/** Attaches the Living Explore Modes drawer cleanly to `app`. */
export function attachLivingExploreDrawer(
  app: App,
  plan: LivingExplorePlan,
  opts: AttachLivingExploreOptions = {},
): LivingExploreController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const presets = safeOpts.presets ?? EXPLORE_MODE_PRESETS;
  const totalCount = LIVING_EXPLORE_FLAGS.length;

  let stopped = false;
  let open = false;
  let dom: DrawerDom | null = null;

  function broadcast(): void {
    if (dom) {
      dom.drawer.hidden = !open;
      dom.trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    if (doc) {
      emitEvent(doc, {
        active: !stopped,
        open,
        activeCount: plan.activeNames.length,
        totalCount,
        activeNames: plan.activeNames,
        disabledNames: plan.disabledNames,
        missingNames: plan.missingNames,
      });
    }
  }

  function setOpen(next: boolean): void {
    if (stopped) return;
    open = Boolean(next);
    broadcast();
  }

  function selectPreset(presetId: string): string | null {
    if (stopped) return null;
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) return null;
    const url = buildFlagHubUrl(
      app,
      preset.flags,
      win?.location
        ? {
            pathname: win.location.pathname ?? '/',
            search: win.location.search ?? '',
            hash: win.location.hash ?? '',
          }
        : undefined,
    );
    safeCall(() => obs.event('living-explore.mode', { preset: preset.id }));
    if (typeof safeOpts.navigate === 'function') {
      safeCall(() => safeOpts.navigate?.(url));
    } else if (
      win?.location &&
      'assign' in win.location &&
      typeof win.location.assign === 'function'
    ) {
      safeCall(() => win.location.assign(url));
    }
    return url;
  }

  if (doc) {
    dom = mountDrawer(
      doc,
      presets,
      plan.activeNames.length,
      totalCount,
      () => setOpen(!open),
      (id) => {
        selectPreset(id);
      },
    );
  }

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (open && ev.code === 'Escape' && !ev.defaultPrevented) {
      ev.preventDefault();
      setOpen(false);
      return;
    }
    if (shouldIgnoreExploreModesHotkey(ev, doc)) return;
    ev.preventDefault();
    setOpen(!open);
  };
  // Register in capture phase so Escape closes Explore Modes before boot-time `capture.ts` calls preventDefault().
  win?.addEventListener('keydown', onKeyDown as EventListener, true);

  safeCall(() =>
    obs.event('living-explore.attach', {
      activeCount: plan.activeNames.length,
      missingCount: plan.missingNames.length,
    }),
  );
  broadcast();

  return {
    get open() {
      return open;
    },
    plan,
    setOpen,
    selectPreset,
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));
      safeCall(() => dom?.remove());
      dom = null;
      if (doc) {
        emitEvent(doc, {
          active: false,
          open: false,
          activeCount: 0,
          totalCount,
          activeNames: [],
          disabledNames: [],
          missingNames: [],
        });
      }
    },
  };
}
