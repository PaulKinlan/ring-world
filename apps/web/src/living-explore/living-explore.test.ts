// Deterministic unit & composition tests for `?flags=living-explore` (Concept Sweep Lens 1 #1, #2822).
import { parseFlags } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import livingExploreFlag, { LIVING_EXPLORE_FLAG } from '../flags/living-explore.ts';
import { allFlags, type FeatureFlag } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import {
  attachLivingExploreDrawer,
  LIVING_EXPLORE_EVENT,
  type LivingExploreStatusDetail,
  shouldIgnoreExploreModesHotkey,
} from './boot.ts';
import {
  applyLivingExploreConfigure,
  EXPLORE_MODE_PRESETS,
  LIVING_EXPLORE_FLAGS,
  LIVING_EXPLORE_WORKER_FLAGS,
  resolveLivingExplorePlan,
} from './compose.ts';

function makeStubFlag(
  name: string,
  hooks: {
    configure?: (opts: AppOptions) => (() => void) | undefined;
    apply?: (app: App) => (() => void) | undefined;
  } = {},
): FeatureFlag {
  return {
    name,
    task: `stub-${name}`,
    turnsOn: `Stub flag ${name}`,
    ...(hooks.configure ? { configure: hooks.configure } : {}),
    ...(hooks.apply ? { apply: hooks.apply } : {}),
  };
}

function makeFakeApp() {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
  return {
    spec,
    address: { ring: 'amber-hollow', overrides: {}, flags: [LIVING_EXPLORE_FLAG] },
    flags: [LIVING_EXPLORE_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
  } as unknown as App;
}

function makeStubDom() {
  const events: Array<{ type: string; detail: unknown }> = [];
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  let removed = false;
  const clickHandlers = new Map<string, () => void>();
  let rootKeydownHandler: ((ev: unknown) => void) | null = null;
  const createdNodes: Array<{
    tag: string;
    className: string;
    textContent: string;
    hidden: boolean;
    dataset: Record<string, string>;
    attrs: Record<string, string>;
  }> = [];

  const makeEl = (tag: string) => {
    const node = {
      tag,
      id: '',
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      dataset: {} as Record<string, string>,
      attrs: {} as Record<string, string>,
      children: [] as unknown[],
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
      },
      appendChild(child: unknown) {
        this.children.push(child);
        return child;
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (tag === 'button' && type === 'click') {
          const key = this.dataset.preset ? `preset:${this.dataset.preset}` : 'trigger';
          clickHandlers.set(key, fn as () => void);
        } else if (tag === 'div' && type === 'keydown') {
          rootKeydownHandler = fn;
        }
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        if (tag === 'button' && type === 'click') {
          const key = this.dataset.preset ? `preset:${this.dataset.preset}` : 'trigger';
          if (clickHandlers.get(key) === fn) clickHandlers.delete(key);
        } else if (tag === 'div' && type === 'keydown' && rootKeydownHandler === fn) {
          rootKeydownHandler = null;
        }
      },
      remove() {
        removed = true;
      },
    };
    createdNodes.push(node);
    return node;
  };

  const doc = {
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: { classList: { contains: () => false } },
    activeElement: null as unknown,
    querySelector: () => null,
    getElementById: () => null,
    createElement: (tag: string) => makeEl(tag),
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      events.push({ type: ev.type, detail: ev.detail });
      return true;
    },
  };

  const win = {
    location: {
      pathname: '/r/amber-hollow',
      search: '?q=high&flags=living-explore',
      hash: '#12.0,3.0',
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...over,
      };
      for (const fn of winListeners.get('keydown') ?? []) fn(ev);
    },
  };

  return {
    doc,
    win,
    events,
    createdNodes,
    clickHandlers,
    dispatchRootKey(over: Record<string, unknown>) {
      let stoppedProp = false;
      const ev = {
        code: '',
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        stopPropagation() {
          stoppedProp = true;
        },
        ...over,
      };
      rootKeydownHandler?.(ev);
      return stoppedProp;
    },
    get isRemoved() {
      return removed;
    },
  };
}

describe('living-explore (?flags=living-explore, Concept Sweep Lens 1 #1)', () => {
  it('stays strictly opt-in off bare `/` defaults and is registered in allFlags()', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(LIVING_EXPLORE_FLAG);
    expect(livingExploreFlag.name).toBe(LIVING_EXPLORE_FLAG);
    expect(allFlags().some((f) => f.name === LIVING_EXPLORE_FLAG)).toBe(true);
    expect(LIVING_EXPLORE_FLAGS.length).toBe(15);
    expect(new Set(LIVING_EXPLORE_FLAGS).size).toBe(LIVING_EXPLORE_FLAGS.length);
  });

  it('composes all 15 curated flags, skips unregistered flags safely, honors no-/* and -/* opt-outs, and never duplicates', () => {
    // Full synthetic catalog (all 15 registered)
    const fullCatalog = LIVING_EXPLORE_FLAGS.map((name) => makeStubFlag(name));
    const fullPlan = resolveLivingExplorePlan(parseFlags('?flags=living-explore'), fullCatalog, [
      'render-terrain',
    ]);
    expect(fullPlan.activeNames).toEqual(LIVING_EXPLORE_FLAGS);
    expect(fullPlan.disabledNames).toEqual([]);
    expect(fullPlan.missingNames).toEqual([]);
    expect(fullPlan.addedWorkerFlags).toEqual(LIVING_EXPLORE_FLAGS);
    expect(fullPlan.delegatedWebFlags.map((f) => f.name)).toEqual(LIVING_EXPLORE_FLAGS);

    // Opt-out symmetry (`no-<flag>` and `-<flag>`) + deduplication against explicit & existing workerFlags
    const optOutRequested = parseFlags(
      '?flags=living-explore,photo-mode,no-audio-stings,-first-light,no-traversal-feel',
    );
    const partialCatalog = LIVING_EXPLORE_FLAGS.filter((n) => n !== 'ui-tool-dock').map((n) =>
      makeStubFlag(n),
    );
    const optOutPlan = resolveLivingExplorePlan(optOutRequested, partialCatalog, [
      'render-terrain',
      'a11y-settings',
    ]);

    expect(optOutPlan.disabledNames).toEqual(['audio-stings', 'traversal-feel', 'first-light']);
    expect(optOutPlan.missingNames).toEqual(['ui-tool-dock']);
    expect(optOutPlan.activeNames).not.toContain('audio-stings');
    expect(optOutPlan.activeNames).not.toContain('first-light');
    expect(optOutPlan.activeNames).not.toContain('traversal-feel');
    expect(optOutPlan.activeNames).not.toContain('ui-tool-dock');

    // `photo-mode` was explicitly in `?flags=`, so it must NOT be duplicated in addedWorkerFlags or delegatedWebFlags.
    expect(optOutPlan.addedWorkerFlags).not.toContain('photo-mode');
    expect(optOutPlan.delegatedWebFlags.map((f) => f.name)).not.toContain('photo-mode');
    // `a11y-settings` was already in existingWorkerFlags, so not duplicated in addedWorkerFlags.
    expect(optOutPlan.addedWorkerFlags).not.toContain('a11y-settings');
    // Zero duplicates in addedWorkerFlags.
    expect(new Set(optOutPlan.addedWorkerFlags).size).toBe(optOutPlan.addedWorkerFlags.length);

    // Worker-only flag (`traversal-feel`) activates even without a web flags/<name>.ts file.
    const livePlan = resolveLivingExplorePlan(parseFlags('?flags=living-explore'), allFlags());
    for (const workerOnly of LIVING_EXPLORE_WORKER_FLAGS) {
      expect(livePlan.activeNames).toContain(workerOnly);
      expect(livePlan.addedWorkerFlags).toContain(workerOnly);
    }
  });

  it('delegates configure() to composed web flags with zero duplicates and reverse-order teardown', () => {
    const order: string[] = [];
    const catalog: FeatureFlag[] = [
      makeStubFlag('photo-mode', {
        configure: (o) => {
          order.push('cfg:photo-mode');
          o.workerFlags = [...(o.workerFlags ?? []), 'photo-extra'];
          return () => order.push('stop:photo-mode');
        },
      }),
      makeStubFlag('a11y-settings', {
        configure: () => {
          order.push('cfg:a11y-settings');
          return () => order.push('stop:a11y-settings');
        },
      }),
      makeStubFlag('flag-hub', {
        configure: () => {
          order.push('cfg:flag-hub');
          throw new Error('child boom');
        },
      }),
    ];

    const opts = {
      location: { pathname: '/r/amber-hollow', search: '?flags=living-explore', hash: '' },
      workerFlags: ['render-terrain'],
    } as unknown as AppOptions;

    const stop = applyLivingExploreConfigure(opts, catalog);
    expect(order).toEqual(['cfg:photo-mode', 'cfg:a11y-settings', 'cfg:flag-hub']);
    expect(opts.workerFlags).toContain('render-terrain');
    expect(opts.workerFlags).toContain('photo-mode');
    expect(opts.workerFlags).toContain('a11y-settings');
    expect(opts.workerFlags).toContain('traversal-feel');
    expect(opts.workerFlags).toContain('photo-extra');
    expect(new Set(opts.workerFlags).size).toBe(opts.workerFlags?.length);

    // Teardown runs in reverse order and is idempotent.
    stop();
    stop();
    expect(order.slice(3)).toEqual(['stop:a11y-settings', 'stop:photo-mode']);
  });

  it('mounts a #5106-clean Explore Modes drawer with Alt+Shift+L / Escape toggles and URL-preserving preset switching', () => {
    const app = makeFakeApp();
    const dom = makeStubDom();
    const navigated: string[] = [];
    const plan = resolveLivingExplorePlan(parseFlags('?flags=living-explore'), allFlags());

    const ctrl = attachLivingExploreDrawer(app, plan, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      navigate: (url) => navigated.push(url),
    });

    expect(ctrl.open).toBe(false);
    expect(EXPLORE_MODE_PRESETS.length).toBe(4);

    // Click trigger opens drawer; Escape closes it; Alt+Shift+L toggles it.
    dom.clickHandlers.get('trigger')?.();
    expect(ctrl.open).toBe(true);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(false);
    dom.win.dispatchKey({ code: 'KeyL', altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(true);

    // Selecting Flight & Craft preserves /r/amber-hollow, ?q=high, and #12.0,3.0.
    const url = ctrl.selectPreset('flight-and-craft');
    expect(url).toContain('/r/amber-hollow');
    expect(url).toContain('q=high');
    expect(url).toContain('living-explore');
    expect(url).toContain('craft');
    expect(url?.endsWith('#12.0,3.0')).toBe(true);
    expect(navigated.length).toBe(1);

    // Selecting Bare Minimal removes flags cleanly.
    const bareUrl = ctrl.selectPreset('bare-minimal');
    expect(bareUrl).not.toContain('flags=');
    expect(bareUrl).toContain('q=high');

    // Hotkey guards
    const mkKey = (over: Record<string, unknown> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: true,
        code: 'KeyL',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;
    expect(shouldIgnoreExploreModesHotkey(mkKey(), dom.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreExploreModesHotkey(mkKey({ altKey: false }), dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreExploreModesHotkey(mkKey({ isComposing: true }), dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreExploreModesHotkey(
        mkKey({ composedPath: () => [{ tagName: 'INPUT', type: 'text' }] }),
        dom.doc as unknown as Document,
      ),
    ).toBe(true);

    // Root keydown stops regular movement keys from leaking to the game canvas,
    // while letting Escape and Alt+Shift+L bubble cleanly to window.
    expect(dom.dispatchRootKey({ code: 'KeyW' })).toBe(true);
    expect(dom.dispatchRootKey({ code: 'Escape' })).toBe(false);
    expect(dom.dispatchRootKey({ code: 'KeyL', altKey: true, shiftKey: true })).toBe(false);

    // `#5106` CSS hygiene + Share/Saved clearance check
    const styleNode = dom.createdNodes.find((n) => n.tag === 'style');
    expect(styleNode?.textContent).not.toContain('!important');
    expect(styleNode?.textContent).not.toContain('.aw-ui[hidden]');
    expect(styleNode?.textContent).toContain('body:has(.aw-ui.aw-clean)');
    expect(styleNode?.textContent).toContain('right: 168px;');
    expect(styleNode?.textContent).not.toContain('right: 12px;');

    ctrl.stop();
    expect(dom.isRemoved).toBe(true);
    const stopped = [...dom.events].reverse().find((e) => e.type === LIVING_EXPLORE_EVENT)
      ?.detail as LivingExploreStatusDetail;
    expect(stopped.active).toBe(false);
  });
});
