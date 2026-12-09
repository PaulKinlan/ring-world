// Deterministic unit & composition tests for `?flags=living-explore` (Living Explore v2, #3255).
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
  buildToggledLivingExploreFlags,
  DEBUG_NOTABLE_FEATURES_FLAG,
  EXPLORE_MODE_CATEGORIES,
  EXPLORE_MODE_PRESETS,
  EXPLORE_PRESET_PACKS,
  flagByName,
  isExploreModuleActive,
  LIVING_EXPLORE_FLAGS,
  LIVING_EXPLORE_WORKER_FLAGS,
  resolveLivingExplorePlan,
  resolvePresetFlags,
  resolveVisibleExploreCategories,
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

function makeFakeApp(flags: readonly string[] = [LIVING_EXPLORE_FLAG]) {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
  return {
    spec,
    address: { ring: 'amber-hollow', overrides: {}, flags: [...flags] },
    flags: [...flags],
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

function makeStubDom(search = '?q=high&flags=living-explore') {
  const events: Array<{ type: string; detail: unknown }> = [];
  const winListeners = new Map<string, Map<(ev: unknown) => void, boolean>>();
  let removed = false;
  let triggerFocused = false;
  const clickHandlers = new Map<string, () => void>();
  let rootKeydownHandler: ((ev: unknown) => void) | null = null;
  const createdNodes: Array<{
    tag: string;
    id: string;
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
      focus() {
        if (tag === 'button' && !this.dataset.preset && !this.dataset.flag) {
          triggerFocused = true;
        }
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (tag === 'button' && type === 'click') {
          const key = this.dataset.preset
            ? `preset:${this.dataset.preset}`
            : this.dataset.flag
              ? `flag:${this.dataset.flag}`
              : 'trigger';
          clickHandlers.set(key, fn as () => void);
        } else if (tag === 'div' && type === 'keydown') {
          rootKeydownHandler = fn;
        }
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        if (tag === 'button' && type === 'click') {
          const key = this.dataset.preset
            ? `preset:${this.dataset.preset}`
            : this.dataset.flag
              ? `flag:${this.dataset.flag}`
              : 'trigger';
          if (clickHandlers.get(key) === fn) clickHandlers.delete(key);
        } else if (tag === 'div' && type === 'keydown' && rootKeydownHandler === fn) {
          rootKeydownHandler = null;
        }
      },
      remove() {
        if (this.className === 'aw-explore-modes') {
          removed = true;
        }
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
    getElementById: (id: string) => createdNodes.find((n) => n.id === id) ?? null,
    createElement: (tag: string) => makeEl(tag),
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      events.push({ type: ev.type, detail: ev.detail });
      return true;
    },
  };

  const win = {
    location: {
      pathname: '/r/amber-hollow',
      search,
      hash: '#12.0,3.0',
    },
    addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      let map = winListeners.get(type);
      if (!map) {
        map = new Map();
        winListeners.set(type, map);
      }
      map.set(fn, Boolean(capture));
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      const map = winListeners.get(type);
      if (map && map.get(fn) === Boolean(capture)) {
        map.delete(fn);
      }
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
      for (const fn of winListeners.get('keydown')?.keys() ?? []) fn(ev);
    },
  };

  return {
    doc,
    win,
    events,
    createdNodes,
    clickHandlers,
    winListeners,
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
    get isTriggerFocused() {
      return triggerFocused;
    },
  };
}

describe('living-explore v2 (?flags=living-explore, #3255)', () => {
  it('stays strictly opt-in, excludes debug worldgen-notable-features by default, and includes v2 headline flags', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(LIVING_EXPLORE_FLAG);
    expect(livingExploreFlag.name).toBe(LIVING_EXPLORE_FLAG);
    expect(allFlags().some((f) => f.name === LIVING_EXPLORE_FLAG)).toBe(true);
    expect(LIVING_EXPLORE_FLAGS.length).toBe(18);
    expect(new Set(LIVING_EXPLORE_FLAGS).size).toBe(LIVING_EXPLORE_FLAGS.length);

    // #3119 Catch #3: debug cyan notable-features banner is OFF by default in Living Explore v2.
    expect(LIVING_EXPLORE_FLAGS).not.toContain(DEBUG_NOTABLE_FEATURES_FLAG);

    // Upgraded v2 headline bundle members.
    for (const headline of [
      'interaction-v2',
      'traversal-feel',
      'weather-coupled',
      'audio-director',
      'controls-guide',
      'contextual-hud',
    ]) {
      expect(LIVING_EXPLORE_FLAGS).toContain(headline);
    }

    // Safe flagByName lookup excludes living-explore itself and returns undefined for unmerged flags.
    expect(flagByName(LIVING_EXPLORE_FLAG, allFlags())).toBeUndefined();
    expect(flagByName('weather-coupled', allFlags())?.name).toBe('weather-coupled');
    expect(flagByName('nonexistent-future-flag', allFlags())).toBeUndefined();
  });

  it('composes all 18 curated flags, skips unregistered flags safely, honors no-/* and -/* opt-outs, and never duplicates', () => {
    const fullCatalog = LIVING_EXPLORE_FLAGS.map((name) => makeStubFlag(name));
    const fullPlan = resolveLivingExplorePlan(parseFlags('?flags=living-explore'), fullCatalog, [
      'render-terrain',
    ]);
    expect(fullPlan.activeNames).toEqual(LIVING_EXPLORE_FLAGS);
    expect(fullPlan.disabledNames).toEqual([]);
    expect(fullPlan.missingNames).toEqual([]);
    expect(fullPlan.addedWorkerFlags).toEqual(LIVING_EXPLORE_FLAGS);
    expect(fullPlan.delegatedWebFlags.map((f) => f.name)).toEqual(LIVING_EXPLORE_FLAGS);

    // Opt-out symmetry (`no-<flag>` and `-<flag>`) + deduplication against explicit & existing workerFlags.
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

    expect(optOutPlan.disabledNames).toEqual(['traversal-feel', 'audio-stings', 'first-light']);
    expect(optOutPlan.missingNames).toEqual(['ui-tool-dock']);
    expect(optOutPlan.activeNames).not.toContain('audio-stings');
    expect(optOutPlan.activeNames).not.toContain('first-light');
    expect(optOutPlan.activeNames).not.toContain('traversal-feel');
    expect(optOutPlan.activeNames).not.toContain('ui-tool-dock');

    expect(optOutPlan.addedWorkerFlags).not.toContain('photo-mode');
    expect(optOutPlan.delegatedWebFlags.map((f) => f.name)).not.toContain('photo-mode');
    expect(optOutPlan.addedWorkerFlags).not.toContain('a11y-settings');
    expect(new Set(optOutPlan.addedWorkerFlags).size).toBe(optOutPlan.addedWorkerFlags.length);

    // Live catalog activates all 18 flags on main and skips debug worldgen-notable-features.
    const livePlan = resolveLivingExplorePlan(parseFlags('?flags=living-explore'), allFlags());
    expect(livePlan.activeNames).not.toContain(DEBUG_NOTABLE_FEATURES_FLAG);
    for (const workerOnly of LIVING_EXPLORE_WORKER_FLAGS) {
      expect(livePlan.activeNames).toContain(workerOnly);
      expect(livePlan.addedWorkerFlags).toContain(workerOnly);
    }
  });

  it('defines 3 one-click Preset Packs, 3 main categories + opt-in Debug, and safe flag toggling', () => {
    expect(EXPLORE_PRESET_PACKS.map((p) => p.id)).toEqual([
      'cinematic-explore',
      'oneill-habitat-lab',
      'ai-explorers',
    ]);
    expect(EXPLORE_MODE_PRESETS.length).toBe(4);
    expect(EXPLORE_MODE_CATEGORIES.map((c) => c.id)).toEqual([
      'traversal-controls',
      'atmosphere-world',
      'ai-habitats',
      'debug',
    ]);

    // Debug section retains worldgen-notable-features as an opt-in toggle (not defaultInBundle).
    const debugCat = EXPLORE_MODE_CATEGORIES.find((c) => c.id === 'debug');
    const notableItem = debugCat?.items.find((i) => i.flag === DEBUG_NOTABLE_FEATURES_FLAG);
    expect(notableItem?.defaultInBundle).toBe(false);
    expect(notableItem?.debug).toBe(true);

    // Preset pack filtering gracefully skips unregistered flags without throwing.
    const aiPack = EXPLORE_PRESET_PACKS[2];
    expect(aiPack?.id).toBe('ai-explorers');
    if (aiPack) {
      const partial = resolvePresetFlags(aiPack, [
        makeStubFlag('webmcp'),
        makeStubFlag('shared-edits'),
      ]);
      expect(partial).toEqual(['living-explore', 'webmcp', 'shared-edits']);
      const full = resolvePresetFlags(
        aiPack,
        aiPack.flags.filter((f) => f !== LIVING_EXPLORE_FLAG).map((f) => makeStubFlag(f)),
      );
      expect(full).toEqual(aiPack.flags);
    }

    // Category visibility filters via flagByName cleanly.
    const filtered = resolveVisibleExploreCategories([
      makeStubFlag('controls-guide'),
      makeStubFlag('weather-coupled'),
      makeStubFlag(DEBUG_NOTABLE_FEATURES_FLAG),
    ]);
    expect(filtered.map((c) => c.id)).toEqual(['traversal-controls', 'atmosphere-world', 'debug']);
    expect(filtered[0]?.items.map((i) => i.flag)).toEqual(['traversal-feel', 'controls-guide']);
    expect(filtered[2]?.items.map((i) => i.flag)).toEqual([DEBUG_NOTABLE_FEATURES_FLAG]);

    // Toggling bundle defaults vs opt-in debug flags.
    expect(buildToggledLivingExploreFlags(['living-explore'], 'contextual-hud', true)).toEqual([
      'living-explore',
      'no-contextual-hud',
    ]);
    expect(
      buildToggledLivingExploreFlags(
        ['living-explore', 'no-contextual-hud'],
        'contextual-hud',
        false,
      ),
    ).toEqual(['living-explore']);
    expect(
      buildToggledLivingExploreFlags(['living-explore'], DEBUG_NOTABLE_FEATURES_FLAG, false),
    ).toEqual(['living-explore', DEBUG_NOTABLE_FEATURES_FLAG]);
    expect(
      buildToggledLivingExploreFlags(
        ['living-explore', DEBUG_NOTABLE_FEATURES_FLAG],
        DEBUG_NOTABLE_FEATURES_FLAG,
        true,
      ),
    ).toEqual(['living-explore']);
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
    expect(order).toEqual(['cfg:a11y-settings', 'cfg:flag-hub', 'cfg:photo-mode']);
    expect(opts.workerFlags).toContain('render-terrain');
    expect(opts.workerFlags).toContain('photo-mode');
    expect(opts.workerFlags).toContain('a11y-settings');
    expect(opts.workerFlags).toContain('traversal-feel');
    expect(opts.workerFlags).toContain('photo-extra');
    expect(new Set(opts.workerFlags).size).toBe(opts.workerFlags?.length);

    stop();
    stop();
    expect(order.slice(3)).toEqual(['stop:photo-mode', 'stop:a11y-settings']);
  });

  it('mounts a #5106-clean Categorized Explore Modes drawer preserving #2495 fixes, 3 Preset Packs, Debug toggle & capture-phase Escape', () => {
    const app = makeFakeApp();
    const dom = makeStubDom();
    const navigated: string[] = [];
    const plan = resolveLivingExplorePlan(parseFlags('?flags=living-explore'), allFlags());

    const ctrl = attachLivingExploreDrawer(app, plan, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      registeredFlags: allFlags(),
      navigate: (url) => navigated.push(url),
    });

    expect(ctrl.open).toBe(false);

    // Keydown listener is registered in capture phase (preserving #2495).
    const keydownMap = dom.winListeners.get('keydown');
    expect(keydownMap?.size).toBe(1);
    expect(Array.from(keydownMap?.values() ?? [])).toEqual([true]);

    // Click trigger opens drawer; capture-phase Escape closes it and restores trigger focus.
    dom.clickHandlers.get('trigger')?.();
    expect(ctrl.open).toBe(true);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(false);
    expect(dom.isTriggerFocused).toBe(true);
    dom.win.dispatchKey({ code: 'KeyL', altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(true);

    // Preset Packs section + 3 categorized sections + Debug section are rendered.
    const sectionNodes = dom.createdNodes.filter((n) => n.tag === 'section');
    expect(sectionNodes.map((n) => n.dataset.section || n.dataset.category)).toEqual([
      'preset-packs',
      'traversal-controls',
      'atmosphere-world',
      'ai-habitats',
      'debug',
    ]);

    // Debug notable-features switch starts OFF (`aria-checked="false"`), and clicking toggles it ON.
    const notableBtn = dom.createdNodes.find(
      (n) => n.tag === 'button' && n.dataset.flag === DEBUG_NOTABLE_FEATURES_FLAG,
    );
    expect(notableBtn?.attrs.role).toBe('switch');
    expect(notableBtn?.attrs['aria-checked']).toBe('false');
    expect(
      isExploreModuleActive(DEBUG_NOTABLE_FEATURES_FLAG, plan, parseFlags('?flags=living-explore')),
    ).toBe(false);

    const debugOnUrl = ctrl.toggleFlag(DEBUG_NOTABLE_FEATURES_FLAG);
    expect(debugOnUrl).toContain('living-explore');
    expect(debugOnUrl).toContain(DEBUG_NOTABLE_FEATURES_FLAG);
    expect(debugOnUrl).toContain('q=high');
    expect(debugOnUrl?.endsWith('#12.0,3.0')).toBe(true);

    // Toggling a default bundle flag OFF adds `no-<flag>` while keeping `living-explore`.
    const hudOffUrl = ctrl.toggleFlag('contextual-hud');
    expect(hudOffUrl).toContain('living-explore');
    expect(hudOffUrl).toContain('no-contextual-hud');

    // Selecting O'Neill Habitat Lab preset pack preserves /r/amber-hollow, ?q=high, and #12.0,3.0.
    const habitatUrl = ctrl.selectPreset('oneill-habitat-lab');
    expect(habitatUrl).toContain('/r/amber-hollow');
    expect(habitatUrl).toContain('q=high');
    expect(habitatUrl).toContain('living-explore');
    expect(habitatUrl).toContain('world-lab');
    expect(habitatUrl).toContain('oneill-cylinder');
    expect(habitatUrl?.endsWith('#12.0,3.0')).toBe(true);

    // Selecting Bare Minimal removes flags cleanly.
    const bareUrl = ctrl.selectPreset('bare-minimal');
    expect(bareUrl).not.toContain('flags=');
    expect(bareUrl).toContain('q=high');
    expect(navigated.length).toBe(4);

    // Hotkey guards.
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

    // Root keydown stops regular movement keys while allowing Escape & Alt+Shift+L.
    expect(dom.dispatchRootKey({ code: 'KeyW' })).toBe(true);
    expect(dom.dispatchRootKey({ code: 'Escape' })).toBe(false);
    expect(dom.dispatchRootKey({ code: 'KeyL', altKey: true, shiftKey: true })).toBe(false);

    // `#5106` CSS hygiene + `#2495` Share/Saved clearance check (`top: 12px; right: 168px`).
    const styleNode = dom.createdNodes.find((n) => n.tag === 'style');
    expect(styleNode?.textContent).not.toContain('!important');
    expect(styleNode?.textContent).not.toContain('.aw-ui[hidden]');
    expect(styleNode?.textContent).toContain('body:has(.aw-ui.aw-clean)');
    expect(styleNode?.textContent).toContain('top: 12px;');
    expect(styleNode?.textContent).toContain('right: 168px;');
    expect(styleNode?.textContent).not.toContain('right: 12px;');

    // Teardown removes capture-phase listener and DOM cleanly.
    ctrl.stop();
    expect(dom.isRemoved).toBe(true);
    expect(dom.winListeners.get('keydown')?.size).toBe(0);
    const stopped = [...dom.events].reverse().find((e) => e.type === LIVING_EXPLORE_EVENT)
      ?.detail as LivingExploreStatusDetail;
    expect(stopped.active).toBe(false);
  });
});
