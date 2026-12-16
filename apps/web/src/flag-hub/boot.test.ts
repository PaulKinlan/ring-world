// Deterministic unit and measureBudget tests for `?flags=flag-hub` explorer runtime
// (docs/tasks/web-flag-hub-flag.md, #1413).
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachFlagHub,
  isFlagHubCleanViewActive,
  MAX_FLAG_HUB_CATALOG_ENTRIES,
  shouldIgnoreFlagHubHotkey,
} from './boot.ts';
import { WEB_FLAG_HUB_CONTROLS, WEB_FLAG_HUB_ENTRIES, WEB_FLAG_HUB_PRESETS } from './presets.ts';
import {
  attachFlagHubSearchEnhancer,
  FLAG_HUB_SEARCH_CSS,
  filterFlagHubEntries,
  MAX_FLAG_HUB_QUERY_CHARS,
} from './search.ts';
import {
  FLAG_HUB_APPLY_EVENT,
  FLAG_HUB_EVENT,
  FLAG_HUB_FLAG,
  FLAG_HUB_READY_EVENT,
  type FlagHubDetail,
} from './types.ts';
import { buildFlagHubUrl, sanitizeFlagList } from './url.ts';

function makeStubEnv(clean = false) {
  const isClean = clean;
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const events: Array<{ type: string; detail: unknown }> = [];

  const doc = {
    documentElement: { classList: { contains: (c: string) => isClean && c === 'aw-clean' } },
    activeElement: null as unknown,
    querySelector: (selector: string) => (isClean && selector === '.aw-ui.aw-clean' ? {} : null),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      events.push({ type: ev.type, detail: ev.detail });
      const set = docListeners.get(ev.type);
      if (set) for (const fn of set) fn(ev);
      return true;
    },
  };

  const win = {
    location: {
      pathname: '/r/amber-reach',
      search: '?q=low&telemetry=off&flags=flag-hub,fauna',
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
      const set = winListeners.get('keydown');
      if (set) for (const fn of set) fn(ev);
    },
  };

  return {
    doc,
    win,
    events,
    dispatchApply(detail: unknown) {
      doc.dispatchEvent({ type: FLAG_HUB_APPLY_EVENT, detail });
    },
    dispatchReady() {
      doc.dispatchEvent({ type: FLAG_HUB_READY_EVENT, detail: undefined });
    },
  };
}

function makeFakeApp(initialName = 'amber-reach', flags = [FLAG_HUB_FLAG, 'fauna']) {
  let spec = ringSpecFromName(initialName).spec;
  let ringName = initialName;
  let ringListener: ((next: AppRingUpdate) => void) | null = null;

  const app = {
    get spec() {
      return spec;
    },
    get address() {
      return { ring: ringName, overrides: {}, flags };
    },
    flags,
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 2, s: 10, u: 5, h: 12 },
      look: [0.5, 0.1] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 2, s: 10, u: 5, h: 12 },
      look: [0.5, 0.1] as const,
      timeS: 3600,
      mode: 'walk' as const,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    swapRing(name: string) {
      ringName = name;
      spec = ringSpecFromName(name).spec;
      ringListener?.({
        spec,
        address: { ring: name, overrides: {}, flags } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

describe('flag-hub/boot (#1413)', () => {
  it('sanitizes flag lists and preserves /r/<ring>, quality, telemetry, tour, and hash across URL builds', () => {
    expect(sanitizeFlagList(['Fauna', '  transit  ', 'bad flag!', 'fauna', 'survival'])).toEqual([
      'fauna',
      'survival',
      'transit',
    ]);

    const { app } = makeFakeApp('verdant-halo');
    const urlWithFlags = buildFlagHubUrl(app, ['flag-hub', 'transit', 'lore-decoder'], {
      pathname: '/r/verdant-halo',
      search: '?q=high&telemetry=off&tour=1&flags=old',
      hash: '#anchor',
    });
    expect(urlWithFlags).toContain('/r/verdant-halo');
    expect(urlWithFlags).toContain('flags=flag-hub,lore-decoder,transit');
    expect(urlWithFlags).toContain('q=high');
    expect(urlWithFlags).toContain('telemetry=off');
    expect(urlWithFlags).toContain('tour=1');
    expect(urlWithFlags.endsWith('#anchor')).toBe(true);

    const urlNoFlags = buildFlagHubUrl(app, [], {
      pathname: '/r/verdant-halo',
      search: '?q=low&flags=flag-hub',
      hash: '',
    });
    expect(urlNoFlags).not.toContain('flags=');
    expect(urlNoFlags).toContain('q=low');
  });

  it('hydrates UI events, replays READY, navigates cleanly on APPLY, updates on ring swap, and guards Shift+F', () => {
    const env = makeStubEnv(false);
    const { app, swapRing } = makeFakeApp('amber-reach');
    const navigated: string[] = [];

    const customControls = [
      { id: 'c1', keys: 'Shift+K', action: 'Guide', summary: 'Beast guide', flag: 'fauna' },
    ];
    const ctrl = attachFlagHub(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      availableFlags: [
        { name: 'fauna', task: 'sim-fauna', turnsOn: 'Creatures & audio' },
        { name: 'transit', task: 'sim-transit', turnsOn: 'Under-floor tubes' },
      ],
      controls: customControls,
      navigate: (url) => navigated.push(url),
    });

    const initial = env.events.find((e) => e.type === FLAG_HUB_EVENT)?.detail as FlagHubDetail;
    expect(initial.active).toBe(true);
    expect(initial.activeFlags).toContain('fauna');
    expect(initial.activeFlags).toContain('flag-hub');
    expect(initial.controls).toEqual(customControls);

    const countBefore = env.events.length;
    env.dispatchReady();
    expect(env.events.length).toBeGreaterThan(countBefore);

    env.win.dispatchKey({ code: 'KeyF', shiftKey: true });
    expect(ctrl.open).toBe(true);

    env.dispatchApply({ flags: ['transit', 'survival'], keepHub: true });
    expect(navigated.length).toBe(1);
    expect(navigated[0]).toContain('flags=flag-hub,survival,transit');
    expect(navigated[0]).toContain('/r/amber-reach');

    swapRing('verdant-halo');
    const afterSwap = [...env.events].reverse().find((e) => e.type === FLAG_HUB_EVENT)
      ?.detail as FlagHubDetail;
    expect(afterSwap.urlPreview).toContain('/r/verdant-halo');

    const cleanEnv = makeStubEnv(true);
    const dialogDoc = {
      ...env.doc,
      querySelector: (sel: string) => (sel === 'dialog[open]' ? {} : null),
    };
    const mkKey = (over: Partial<KeyboardEvent> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        code: 'KeyF',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;

    // Clean Shift+F opens/toggles; unshifted KeyF (fly mode), modifiers, repeat, and non-F are ignored.
    expect(shouldIgnoreFlagHubHotkey(mkKey(), env.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreFlagHubHotkey(mkKey({ shiftKey: false }), env.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreFlagHubHotkey(mkKey({ ctrlKey: true }), env.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreFlagHubHotkey(mkKey({ metaKey: true }), env.doc as unknown as Document),
    ).toBe(true);
    expect(shouldIgnoreFlagHubHotkey(mkKey({ altKey: true }), env.doc as unknown as Document)).toBe(
      true,
    );
    expect(shouldIgnoreFlagHubHotkey(mkKey({ repeat: true }), env.doc as unknown as Document)).toBe(
      true,
    );
    expect(
      shouldIgnoreFlagHubHotkey(mkKey({ defaultPrevented: true }), env.doc as unknown as Document),
    ).toBe(true);
    expect(shouldIgnoreFlagHubHotkey(mkKey({ code: 'KeyG' }), env.doc as unknown as Document)).toBe(
      true,
    );

    // Editable inputs/textarea/select/contentEditable (both target and activeElement) block Shift+F,
    // while non-text checkbox/button controls allow it cleanly.
    const textInput = { tagName: 'INPUT', type: 'search' } as unknown as EventTarget;
    const textArea = { tagName: 'TEXTAREA' } as unknown as EventTarget;
    const selectEl = { tagName: 'SELECT' } as unknown as EventTarget;
    const contentEditable = { isContentEditable: true } as unknown as EventTarget;
    const checkbox = { tagName: 'INPUT', type: 'checkbox' } as unknown as EventTarget;

    expect(
      shouldIgnoreFlagHubHotkey(mkKey({ target: textInput }), env.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreFlagHubHotkey(mkKey({ target: textArea }), env.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreFlagHubHotkey(mkKey({ target: selectEl }), env.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreFlagHubHotkey(mkKey({ target: contentEditable }), env.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreFlagHubHotkey(mkKey({ target: checkbox }), env.doc as unknown as Document),
    ).toBe(false);

    env.doc.activeElement = textInput;
    expect(shouldIgnoreFlagHubHotkey(mkKey(), env.doc as unknown as Document)).toBe(true);
    env.doc.activeElement = null;

    // Open modal <dialog> and .aw-clean screenshot mode block Shift+F.
    expect(shouldIgnoreFlagHubHotkey(mkKey(), dialogDoc as unknown as Document)).toBe(true);
    expect(shouldIgnoreFlagHubHotkey(mkKey(), cleanEnv.doc as unknown as Document)).toBe(true);

    // keepHub = false respects caller's explicit flag set (including complete flag removal).
    env.dispatchApply({ flags: ['fauna'], keepHub: false });
    expect(navigated.at(-1)).toContain('flags=fauna');
    expect(navigated.at(-1)).not.toContain('flag-hub');

    const clearedUrl = ctrl.applyFlags([], false);
    expect(clearedUrl).not.toContain('flags=');

    // stop() resets open state, emits deactivated snapshot, and removes DOM/Window listeners.
    ctrl.stop();
    expect(ctrl.open).toBe(false);
    const stoppedDetail = [...env.events].reverse().find((e) => e.type === FLAG_HUB_EVENT)
      ?.detail as FlagHubDetail;
    expect(stoppedDetail).toEqual({
      active: false,
      visible: false,
      activeFlags: [],
      availableFlags: [],
      urlPreview: '',
    });

    const hubEventsAtStop = env.events.filter((e) => e.type === FLAG_HUB_EVENT).length;
    const navAtStop = navigated.length;
    env.win.dispatchKey({ code: 'KeyF', shiftKey: true });
    env.dispatchReady();
    env.dispatchApply({ flags: ['transit'], keepHub: true });
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(false);
    expect(env.events.filter((e) => e.type === FLAG_HUB_EVENT).length).toBe(hubEventsAtStop);
    expect(navigated.length).toBe(navAtStop);
  });

  it('builds flag URLs well within 0.05 ms real CPU budget via measureBudget', async () => {
    const { app } = makeFakeApp('amber-reach');
    const flags = ['fauna', 'transit', 'lore-decoder', 'survival', 'building', 'flag-hub'];
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 40; i++) {
          buildFlagHubUrl(app, flags, {
            pathname: '/r/amber-reach',
            search: '?q=high&telemetry=off&flags=flag-hub',
            hash: '',
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perCallMs = m.normalisedMs / 40;
    console.info(
      `[web-flag-hub] buildFlagHubUrl: ${perCallMs.toFixed(4)} ms/call (raw=${(m.ms / 40).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.05 ms/call (Rule 9: CI limit is 10x).
    expect(perCallMs).toBeLessThan(0.5);
  });

  it('guards stub docs, .aw-ui.aw-clean, non-iterable applyFlags, throwing navigate, and isolated stop()', () => {
    const keyEv = {
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: true,
      code: 'KeyF',
      target: null,
    } as unknown as KeyboardEvent;

    // Stub document without querySelector must NOT disable Shift+F.
    const stubDocNoQs = { activeElement: null } as unknown as Document;
    expect(shouldIgnoreFlagHubHotkey(keyEv, stubDocNoQs)).toBe(false);
    expect(shouldIgnoreFlagHubHotkey(null as unknown as KeyboardEvent, stubDocNoQs)).toBe(true);
    expect(shouldIgnoreFlagHubHotkey(keyEv, null as unknown as Document)).toBe(true);

    const hiddenUiDoc = {
      activeElement: null,
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? {} : null),
    } as unknown as Document;
    expect(shouldIgnoreFlagHubHotkey(keyEv, hiddenUiDoc)).toBe(true);

    const env = makeStubEnv(false);
    const { app } = makeFakeApp('amber-reach');
    const origOffRing = app.onRingChange;
    (app as { onRingChange?: unknown }).onRingChange = (fn: (next: AppRingUpdate) => void) => {
      origOffRing?.(fn);
      return () => {
        throw new Error('offRing boom');
      };
    };

    const ctrl = attachFlagHub(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      availableFlags: [
        null as unknown as { name: string; task: string; turnsOn: string },
        { name: 'fauna', task: 'sim-fauna', turnsOn: 'Creatures' },
      ],
      navigate: () => {
        throw new Error('nav blocked');
      },
    });

    // Non-iterable rawFlags and throwing navigate() still produce a valid URL without throwing.
    const url = ctrl.applyFlags(null as unknown as readonly string[], true);
    expect(url).toContain('flags=flag-hub');

    // Throwing offRing must not prevent listener cleanup or deactivation dispatch in stop().
    expect(() => ctrl.stop()).not.toThrow();
    const stoppedDetail = [...env.events].reverse().find((e) => e.type === FLAG_HUB_EVENT)
      ?.detail as FlagHubDetail;
    expect(stoppedDetail.active).toBe(false);
  });

  it('guards isComposing, Shadow DOM composedPath(), aria-modal, and emits curated presets/controls by default', () => {
    const env = makeStubEnv(false);
    const { app } = makeFakeApp('amber-reach');
    const mkKey = (over: Record<string, unknown> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        code: 'KeyF',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;

    expect(
      shouldIgnoreFlagHubHotkey(mkKey({ isComposing: true }), env.doc as unknown as Document),
    ).toBe(true);

    const shadowInput = { tagName: 'INPUT', type: 'text' };
    const shadowHost = { tagName: 'DIV', composedPath: () => [shadowInput] };
    expect(
      shouldIgnoreFlagHubHotkey(
        mkKey({ target: shadowHost, composedPath: () => [shadowInput, shadowHost] }),
        env.doc as unknown as Document,
      ),
    ).toBe(true);

    const ariaModalDoc = {
      ...env.doc,
      querySelector: (sel: string) => (sel === '[aria-modal="true"]:not([hidden])' ? {} : null),
    };
    expect(shouldIgnoreFlagHubHotkey(mkKey(), ariaModalDoc as unknown as Document)).toBe(true);

    // v3: body.aw-clean suppresses Shift+F cleanly.
    const bodyCleanDoc = {
      ...env.doc,
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    expect(isFlagHubCleanViewActive(bodyCleanDoc)).toBe(true);
    expect(shouldIgnoreFlagHubHotkey(mkKey(), bodyCleanDoc)).toBe(true);

    const ctrl = attachFlagHub(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      availableFlags: [{ name: 'craft', task: 'ui-craft', turnsOn: 'Craft flight' }],
    });
    const detail = env.events.find((e) => e.type === FLAG_HUB_EVENT)?.detail as FlagHubDetail;
    expect(detail.entries).toEqual(WEB_FLAG_HUB_ENTRIES);
    expect(detail.presets).toEqual(WEB_FLAG_HUB_PRESETS);
    expect(detail.controls).toEqual(WEB_FLAG_HUB_CONTROLS);
    ctrl.stop();
  });

  it('pins matching (0,3,2) forced-colors :hover/:focus-visible ButtonFace rules in FLAG_HUB_SEARCH_CSS (#3061)', () => {
    const fcIdx = FLAG_HUB_SEARCH_CSS.indexOf('@media (forced-colors: active)');
    expect(fcIdx).toBeGreaterThan(-1);
    const fcBlock = FLAG_HUB_SEARCH_CSS.slice(fcIdx);
    expect(fcBlock).toContain('dialog.aw-flaghub-dialog button.aw-flaghub-search-clear:hover');
    expect(fcBlock).toContain(
      'dialog.aw-flaghub-dialog button.aw-flaghub-search-clear:focus-visible',
    );
    expect(fcBlock).toContain('dialog.aw-flaghub-dialog button.aw-flaghub-copy-url:hover');
    expect(fcBlock).toContain('dialog.aw-flaghub-dialog button.aw-flaghub-copy-url:focus-visible');
    expect(fcBlock).toContain('background: ButtonFace;');
    expect(fcBlock).toContain('color: ButtonText;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('enforces v4 prototype-safe APPLY/catalog, throwing composedPath/copyText isolation, and search query bounds', async () => {
    const env = makeStubEnv(false);
    const { app } = makeFakeApp('amber-reach');
    const navigated: string[] = [];

    const protoEntry = Object.create({
      name: 'proto-flag',
      task: 't',
      turnsOn: 'inherited',
    });
    const hugeCatalog = [
      protoEntry,
      ...Array.from({ length: MAX_FLAG_HUB_CATALOG_ENTRIES + 12 }, (_, i) => ({
        name: `flag-${i}`,
        task: `task\u0007-${i}`,
        turnsOn: `desc\u001b-${i}`,
      })),
    ];

    const ctrl = attachFlagHub(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      availableFlags: hugeCatalog,
      navigate: (url) => navigated.push(url),
    });

    const initial = env.events.find((e) => e.type === FLAG_HUB_EVENT)?.detail as FlagHubDetail;
    const avail = initial.availableFlags ?? [];
    expect(avail.length).toBe(MAX_FLAG_HUB_CATALOG_ENTRIES);
    expect(avail.some((f) => f.name === 'proto-flag')).toBe(false);
    expect(avail[0]?.task).toBe('task-0');
    expect(avail[0]?.turnsOn).toBe('desc-0');

    // Prototype-inherited flags/keepHub on CustomEvent.detail must be ignored.
    const protoDetail = Object.create({ flags: ['transit'], keepHub: false });
    env.dispatchApply(protoDetail);
    expect(navigated.length).toBe(0);

    // Own flags + prototype-inherited keepHub=false defaults keepHub to true.
    const ownFlagsProtoKeep = Object.assign(Object.create({ keepHub: false }), {
      flags: ['transit'],
    });
    env.dispatchApply(ownFlagsProtoKeep);
    expect(navigated.length).toBe(1);
    expect(navigated[0]).toContain('flag-hub');

    // Throwing composedPath() never crashes hotkey guard, and .aw-clean suppresses hotkey.
    const throwingComposedKey = {
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: true,
      code: 'KeyF',
      target: null,
      composedPath() {
        throw new Error('composedPath boom');
      },
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreFlagHubHotkey(throwingComposedKey, env.doc as unknown as Document)).toBe(
      false,
    );
    const bareCleanDoc = {
      activeElement: null,
      querySelector: (sel: string) => (sel === '.aw-clean' ? {} : null),
    } as unknown as Document;
    expect(isFlagHubCleanViewActive(bareCleanDoc)).toBe(true);
    expect(shouldIgnoreFlagHubHotkey(throwingComposedKey, bareCleanDoc)).toBe(true);

    // filterFlagHubEntries tolerates non-array entries, null elements & non-string queries.
    expect(filterFlagHubEntries(null as never, 'x')).toEqual([]);
    expect(
      filterFlagHubEntries(
        [
          null as never,
          { id: 'fauna', label: 'Fauna', milestone: 'm3-living-ring', description: 'Life' },
        ],
        null as never,
      ).length,
    ).toBe(1);

    // Rejecting & synchronously throwing copyText never produce unhandled rejections.
    const throwingEnhancer = attachFlagHubSearchEnhancer(undefined, () => [], {
      getShareUrl: () => 'https://arcward.app/?flags=flag-hub',
      copyText: () => {
        throw new Error('clipboard sync boom');
      },
    });
    expect(await throwingEnhancer.copyFlagsUrl()).toBe(false);
    throwingEnhancer.setQuery('q'.repeat(MAX_FLAG_HUB_QUERY_CHARS + 50));
    expect(throwingEnhancer.query.length).toBe(MAX_FLAG_HUB_QUERY_CHARS);
    throwingEnhancer.stop();

    const rejectingEnhancer = attachFlagHubSearchEnhancer(undefined, () => [], {
      getShareUrl: () => 'https://arcward.app/?flags=flag-hub',
      copyText: () => Promise.reject(new Error('clipboard async boom')),
    });
    expect(await rejectingEnhancer.copyFlagsUrl()).toBe(false);
    rejectingEnhancer.stop();

    ctrl.stop();
  });
});
