import { describe, expect, it, vi } from 'vitest';
import { fakeApi } from '../../testing.ts';
import { DEFAULT_A11Y_PREFERENCES } from '../a11y-settings/types.ts';
import { buildOptionsDialogDom } from './dialog-sections.ts';
import {
  applyOptionsAudioToDirector,
  applyOptionsToRuntime,
  buildOptionsFlagPath,
  clampLookSensitivity,
  DEFAULT_OPTIONS_SETTINGS,
  loadOptionsSettings,
  normalizeOptionsSettings,
  OPTIONS_CSS,
  OPTIONS_NO_ACTIVE_DOC,
  OPTIONS_QUICK_LAUNCHERS,
  OPTIONS_STORAGE_KEY,
  saveOptionsSettings,
  shouldCloseOptionsOnEscape,
  shouldHandleOptionsHotkey,
  toA11yPreferences,
} from './public.ts';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    map,
  };
}

describe('options panel pure model & guards', () => {
  it('normalizes, clamps, persists, and reloads settings cleanly', () => {
    const store = memoryStorage();
    expect(loadOptionsSettings(store, 'low').quality).toBe('low');

    const bad = normalizeOptionsSettings({
      quality: 'ultra',
      uiScale: 99,
      reducedMotion: true,
      highContrast: true,
      audioMuted: true,
      masterVolume: 5,
      effectsVolume: -2,
      monoAudio: true,
      lookSensitivity: 9.5,
      invertY: true,
      holdToToggleInput: true,
      oneHandedPreset: 'left-hand',
    });
    expect(bad.quality).toBe('high');
    expect(bad.uiScale).toBe(2);
    expect(bad.masterVolume).toBe(1);
    expect(bad.effectsVolume).toBe(0);
    expect(bad.lookSensitivity).toBe(2);
    expect(bad.oneHandedPreset).toBe('left-hand');
    expect(clampLookSensitivity(Number.NaN)).toBe(1);
    expect(clampLookSensitivity(0.1)).toBe(0.5);

    saveOptionsSettings(store, bad);
    expect(store.map.has(OPTIONS_STORAGE_KEY)).toBe(true);
    expect(loadOptionsSettings(store)).toEqual(bad);

    const a11y = toA11yPreferences(bad, DEFAULT_A11Y_PREFERENCES);
    expect(a11y.reducedMotion).toBe(true);
    expect(a11y.highContrast).toBe(true);
    expect(a11y.monoAudio).toBe(true);
    expect(a11y.effectsGain).toBe(0);
    expect(a11y.ambienceGain).toBe(1);
    expect(a11y.oneHandedPreset).toBe('left-hand');
  });

  it('syncs master volume, category gains, mono, and mute onto live AudioDirector wire contract', () => {
    const calls: string[] = [];
    const bridge = {
      muted: false,
      setMuted(m: boolean) {
        calls.push(`muted:${m}`);
      },
      director: {
        setMasterVolume(v: number) {
          calls.push(`master:${v.toFixed(2)}`);
        },
        setCategoryGain(cat: string, g: number) {
          calls.push(`cat:${cat}=${g.toFixed(2)}`);
        },
        setMono(mono: boolean) {
          calls.push(`mono:${mono}`);
        },
      },
    };
    const ok = applyOptionsAudioToDirector(
      {
        ...DEFAULT_OPTIONS_SETTINGS,
        masterVolume: 0.6,
        effectsVolume: 0.4,
        monoAudio: true,
        audioMuted: true,
      },
      bridge,
    );
    expect(ok).toBe(true);
    expect(calls).toContain('master:0.60');
    expect(calls).toContain('cat:ambience=0.60');
    expect(calls).toContain('cat:craft=0.40');
    expect(calls).toContain('cat:ui=0.60');
    expect(calls).toContain('mono:true');
    expect(calls).toContain('muted:true');
    expect(applyOptionsAudioToDirector(DEFAULT_OPTIONS_SETTINGS, null)).toBe(false);
  });

  it('builds clean flag-enabled paths preserving /r/<ring> and stripping opt-outs', () => {
    expect(
      buildOptionsFlagPath('/r/aurora-vale', '?class=small&flags=no-craft,world-lab', 'craft'),
    ).toBe('/r/aurora-vale?class=small&flags=world-lab%2Ccraft');
    expect(buildOptionsFlagPath('/', '', 'digging')).toBe('/?flags=digging');
    expect(OPTIONS_QUICK_LAUNCHERS.map((l) => l.id)).toEqual([
      'help',
      'sound-mixer',
      'craft',
      'autopilot',
      'dig',
      'draw',
      'build',
      'world-lab',
      'flag-hub',
    ]);
  });

  it('enforces Comma hotkey guards, NO_ACTIVE_DOC Escape isolation, and CSS hygiene', () => {
    const fakeDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      activeElement: null,
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;
    const ownDialog = { open: true } as unknown as HTMLDialogElement;

    expect(shouldHandleOptionsHotkey({ code: 'Comma', key: ',' }, fakeDoc, ownDialog)).toBe(true);
    expect(
      shouldHandleOptionsHotkey({ code: 'Comma', key: ',', ctrlKey: true }, fakeDoc, ownDialog),
    ).toBe(false);
    expect(
      shouldHandleOptionsHotkey({ code: 'Comma', key: ',', repeat: true }, fakeDoc, ownDialog),
    ).toBe(false);
    expect(
      shouldHandleOptionsHotkey({ code: 'Comma', key: ',', isComposing: true }, fakeDoc, ownDialog),
    ).toBe(false);
    expect(
      shouldHandleOptionsHotkey({ code: 'Comma', key: ',', keyCode: 229 }, fakeDoc, ownDialog),
    ).toBe(false);
    expect(
      shouldHandleOptionsHotkey(
        { code: 'Comma', key: ',', target: { tagName: 'INPUT' } as unknown as EventTarget },
        fakeDoc,
        ownDialog,
      ),
    ).toBe(false);

    const editableActiveDoc = {
      ...fakeDoc,
      activeElement: { tagName: 'TEXTAREA' },
    } as unknown as Document;
    expect(
      shouldHandleOptionsHotkey({ code: 'Comma', key: ',' }, editableActiveDoc, ownDialog),
    ).toBe(false);

    const cleanDoc = {
      ...fakeDoc,
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    expect(shouldHandleOptionsHotkey({ code: 'Comma', key: ',' }, cleanDoc, ownDialog)).toBe(false);
    expect(shouldCloseOptionsOnEscape({ key: 'Escape' }, cleanDoc, ownDialog, cleanDoc)).toBe(
      false,
    );

    const stackedModal = { open: true } as unknown as Element;
    const otherDialogDoc = {
      ...fakeDoc,
      querySelector: (sel: string) => (sel.includes('dialog[open]') ? stackedModal : null),
      querySelectorAll: (sel: string) =>
        sel.includes('dialog[open]') ? [ownDialog as unknown as Element, stackedModal] : [],
    } as unknown as Document;
    expect(shouldHandleOptionsHotkey({ code: 'Comma' }, otherDialogDoc, ownDialog)).toBe(false);
    expect(
      shouldCloseOptionsOnEscape({ key: 'Escape' }, otherDialogDoc, ownDialog, otherDialogDoc),
    ).toBe(false);

    expect(shouldCloseOptionsOnEscape({ key: 'Escape' }, fakeDoc, ownDialog, fakeDoc)).toBe(true);
    expect(
      shouldCloseOptionsOnEscape({ key: 'Escape', ctrlKey: true }, fakeDoc, ownDialog, fakeDoc),
    ).toBe(false);
    expect(
      shouldCloseOptionsOnEscape({ key: 'Escape', repeat: true }, fakeDoc, ownDialog, fakeDoc),
    ).toBe(false);
    expect(
      shouldCloseOptionsOnEscape({ key: 'Escape', keyCode: 229 }, fakeDoc, ownDialog, fakeDoc),
    ).toBe(false);
    expect(
      shouldCloseOptionsOnEscape({ key: 'Escape' }, fakeDoc, ownDialog, OPTIONS_NO_ACTIVE_DOC),
    ).toBe(false);

    expect(OPTIONS_CSS).not.toContain('!important');
    expect(OPTIONS_CSS).toContain('body.aw-clean .aw-panel.aw-p-options');
    expect(OPTIONS_CSS).toContain('max-height: calc(100dvh - 36px);');
    expect(OPTIONS_CSS).not.toContain('calc(100dvh - 196px)');
    expect(OPTIONS_CSS).not.toContain('calc(100dvh - 328px)');
    expect(OPTIONS_CSS).toMatch(
      /\.aw-panel\.aw-p-options\s*\{[^}]*border:\s*0;[^}]*box-shadow:\s*none;/s,
    );
    expect(OPTIONS_CSS).toContain('@media (forced-colors: active)');
    expect(OPTIONS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(OPTIONS_CSS).toContain('@supports (content-visibility: auto)');
    expect(OPTIONS_CSS).toContain('@supports (reading-flow: grid-rows)');
    expect(OPTIONS_CSS).toContain('@supports (reading-flow: flex-visual)');
    expect(OPTIONS_CSS).toContain('@supports (text-box: trim-both cap alphabetic)');
    expect(OPTIONS_CSS).toContain('@supports (color: contrast-color(red))');
    expect(OPTIONS_CSS).toContain('@starting-style');
    expect(OPTIONS_CSS.indexOf('@media (forced-colors: active)')).toBeGreaterThan(
      OPTIONS_CSS.indexOf('contrast-color(#f8d288)'),
    );
  });

  it('blocks protocol-relative paths, merges repeated flags, clamps NaN audio gains, caps storage size, and ignores prototype keys', () => {
    // Protocol-relative open redirect & non-string inputs fall back safely to `/`.
    expect(buildOptionsFlagPath('//evil.example/r/x', '?t=0.5', 'craft')).toBe(
      '/?t=0.5&flags=craft',
    );
    expect(buildOptionsFlagPath(null as never, undefined as never, ' Craft ')).toBe(
      '/?flags=craft',
    );
    expect(
      buildOptionsFlagPath('/w/island-three', '?flags=hud&flags=no-craft,world-lab', 'craft'),
    ).toBe('/w/island-three?flags=hud%2Cworld-lab%2Ccraft');
    expect(buildOptionsFlagPath('/r/x', '?t=0.5', 'bad flag!')).toBe('/r/x?t=0.5');

    // Inherited prototype fields must not override fallback settings; oversized storage payloads are ignored.
    const inherited = Object.create({
      quality: 'low',
      uiScale: 2,
      showPerfHud: true,
      audioMuted: true,
    });
    expect(DEFAULT_OPTIONS_SETTINGS.showPerfHud).toBe(false);
    expect(normalizeOptionsSettings(inherited, DEFAULT_OPTIONS_SETTINGS)).toEqual(
      DEFAULT_OPTIONS_SETTINGS,
    );
    expect(normalizeOptionsSettings({ showPerfHud: true }).showPerfHud).toBe(true);
    expect(normalizeOptionsSettings({ showPerfHud: 'yes' }).showPerfHud).toBe(false);

    const perfHudStates: boolean[] = [];
    const fakeDocRuntime = {
      defaultView: null,
      dispatchEvent: () => true,
    } as unknown as Document;
    applyOptionsToRuntime({
      settings: { ...DEFAULT_OPTIONS_SETTINGS, showPerfHud: true },
      api: fakeApi({ setPerfHud: (on) => perfHudStates.push(on) }),
      doc: fakeDocRuntime,
      uiRoot: null,
      storage: null,
      applyQuality: false,
    });
    expect(perfHudStates).toEqual([true]);
    const store = memoryStorage();
    store.setItem(OPTIONS_STORAGE_KEY, 'x'.repeat(20_000));
    expect(loadOptionsSettings(store, 'low').quality).toBe('low');

    // Non-finite audio gains clamp safely before touching AudioDirector.
    const gains: number[] = [];
    applyOptionsAudioToDirector(
      {
        ...DEFAULT_OPTIONS_SETTINGS,
        masterVolume: Number.NaN,
        effectsVolume: Number.POSITIVE_INFINITY,
      },
      {
        director: {
          setMasterVolume: (v) => gains.push(v),
          setCategoryGain: (_c, g) => gains.push(g),
        },
      },
    );
    expect(gains.length).toBeGreaterThan(0);
    expect(gains.every((g) => Number.isFinite(g) && g >= 0 && g <= 1)).toBe(true);
  });

  it('normalizes optional 4-tier qualityPreset, rejects prototype pollution, and routes setQualityPreset vs setQuality (#4603)', () => {
    const protoPreset = Object.create({ qualityPreset: 'ultra' });
    expect(normalizeOptionsSettings(protoPreset).qualityPreset).toBeUndefined();
    expect(normalizeOptionsSettings({ qualityPreset: 'potato' }).qualityPreset).toBeUndefined();

    const normalizedMedium = normalizeOptionsSettings({ qualityPreset: 'medium' });
    expect(normalizedMedium.qualityPreset).toBe('medium');
    expect(normalizedMedium.quality).toBe('low');

    const normalizedUltra = normalizeOptionsSettings({ qualityPreset: 'ultra' });
    expect(normalizedUltra.qualityPreset).toBe('ultra');
    expect(normalizedUltra.quality).toBe('high');

    const fakeDocRuntime = {
      defaultView: null,
      dispatchEvent: () => true,
    } as unknown as Document;

    // When setQualityPreset is wired, applyOptionsToRuntime calls setQualityPreset (resolved).
    const presetCalls: string[] = [];
    const legacyCalls: string[] = [];
    applyOptionsToRuntime({
      settings: { ...DEFAULT_OPTIONS_SETTINGS, quality: 'low', qualityPreset: 'medium' },
      api: fakeApi({
        setQualityPreset: (p) => presetCalls.push(p),
        setQuality: (q) => legacyCalls.push(q),
      }),
      doc: fakeDocRuntime,
      uiRoot: null,
      storage: null,
    });
    expect(presetCalls).toEqual(['medium']);
    expect(legacyCalls).toEqual([]);

    // When setQualityPreset is omitted (bare / default), applyOptionsToRuntime preserves 2-tier setQuality.
    applyOptionsToRuntime({
      settings: { ...DEFAULT_OPTIONS_SETTINGS, quality: 'low' },
      api: fakeApi({ setQuality: (q) => legacyCalls.push(q) }),
      doc: fakeDocRuntime,
      uiRoot: null,
      storage: null,
    });
    expect(legacyCalls).toEqual(['low']);
  });

  it('keeps Options Drawer keys in the shared arcward.options.v1 object and migrates its FPS choice (#4741)', () => {
    const store = memoryStorage();
    // What the web Options Drawer writes into the same key.
    store.setItem(
      OPTIONS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        flagOverrides: { 'perf-profiler': true, craft: false },
        audioMuted: false,
        qualityPreset: 'ultra',
      }),
    );
    // One-time migration: a Drawer-enabled FPS & Perf HUD shows the chip On.
    const loaded = loadOptionsSettings(store);
    expect(loaded.showPerfHud).toBe(true);
    // An explicit chip choice wins over the Drawer override.
    expect(
      normalizeOptionsSettings({ showPerfHud: false, flagOverrides: { 'perf-profiler': true } })
        .showPerfHud,
    ).toBe(false);
    expect(
      normalizeOptionsSettings({ flagOverrides: { 'perf-profiler': 'yes' } }).showPerfHud,
    ).toBe(false);

    const next = { ...DEFAULT_OPTIONS_SETTINGS, uiScale: 1.25, showPerfHud: false };
    saveOptionsSettings(store, next);
    const raw = JSON.parse(store.getItem(OPTIONS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    // Drawer keys survive; the panel's own keys are replaced (a stale qualityPreset is dropped).
    expect(raw.version).toBe(1);
    expect(raw.flagOverrides).toEqual({ 'perf-profiler': true, craft: false });
    expect(raw.uiScale).toBe(1.25);
    expect(raw.showPerfHud).toBe(false);
    expect('qualityPreset' in raw).toBe(false);
    expect(loadOptionsSettings(store)).toEqual(next);

    // Corrupt or oversized foreign data never blocks the panel's own write.
    store.setItem(OPTIONS_STORAGE_KEY, '{not json');
    saveOptionsSettings(store, next);
    expect(loadOptionsSettings(store)).toEqual(next);
    store.setItem(OPTIONS_STORAGE_KEY, JSON.stringify({ pad: 'x'.repeat(20_000) }));
    saveOptionsSettings(store, next);
    expect(JSON.parse(store.getItem(OPTIONS_STORAGE_KEY) ?? '{}').pad).toBeUndefined();

    // setItem-only storage (no getItem) still writes.
    const writes: string[] = [];
    saveOptionsSettings({ setItem: (_k, v) => writes.push(v) }, next);
    expect(JSON.parse(writes[0] ?? '{}')).toEqual(next);
  });

  it('syncs Options mute state with canonical arcward.audio.muted.v1 and arcward:audio-mute-change (#5012)', () => {
    const store = memoryStorage();
    store.setItem('arcward.audio.muted.v1', 'muted');
    expect(loadOptionsSettings(store).audioMuted).toBe(true);

    const events: Array<{ type: string; detail: unknown }> = [];
    const doc = {
      defaultView: null,
      dispatchEvent(ev: Event) {
        events.push({ type: ev.type, detail: (ev as CustomEvent<unknown>).detail });
        return true;
      },
    } as unknown as Document;

    applyOptionsToRuntime({
      settings: { ...DEFAULT_OPTIONS_SETTINGS, audioMuted: true },
      api: {} as unknown as Parameters<typeof applyOptionsToRuntime>[0]['api'],
      doc,
      uiRoot: null,
      storage: store,
      applyQuality: false,
    });
    expect(store.getItem('arcward.audio.muted.v1')).toBe('muted');
    expect(
      events.some(
        (e) =>
          e.type === 'arcward:audio-mute-change' &&
          (e.detail as { muted?: unknown })?.muted === true,
      ),
    ).toBe(true);

    events.length = 0;
    applyOptionsToRuntime({
      settings: { ...DEFAULT_OPTIONS_SETTINGS, audioMuted: false },
      api: {} as unknown as Parameters<typeof applyOptionsToRuntime>[0]['api'],
      doc,
      uiRoot: null,
      storage: store,
      applyQuality: false,
    });
    expect(store.getItem('arcward.audio.muted.v1')).toBe('on');
    expect(
      events.some(
        (e) =>
          e.type === 'arcward:audio-mute-change' &&
          (e.detail as { muted?: unknown })?.muted === false,
      ),
    ).toBe(true);
  });

  it('renders calm Benchmarks and Changelog links in the lazy Options dialog footer (#5630)', () => {
    interface FakeEl {
      tag: string;
      attrs: Map<string, string>;
      children: Array<FakeEl | string>;
      tabIndex: number;
      textContent: string;
      setAttribute(k: string, v: string): void;
      getAttribute(k: string): string | null;
      append(...nodes: Array<FakeEl | string>): void;
      addEventListener(): void;
      removeEventListener(): void;
    }
    const makeEl = (tag: string): FakeEl => ({
      tag,
      attrs: new Map(),
      children: [],
      tabIndex: 0,
      get textContent() {
        return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
      },
      setAttribute(k, v) {
        this.attrs.set(k, v);
      },
      getAttribute(k) {
        return this.attrs.get(k) ?? null;
      },
      append(...nodes) {
        this.children.push(...nodes);
      },
      addEventListener() {},
      removeEventListener() {},
    });
    vi.stubGlobal('document', {
      createElement: (tag: string) => makeEl(tag),
    } as unknown as Document);
    try {
      const dom = buildOptionsDialogDom({
        api: fakeApi(),
        win: null,
        titleId: 'aw-opt-test',
        settings: DEFAULT_OPTIONS_SETTINGS,
        captionsEnabled: false,
        telemetryOn: false,
        fourTierEnabled: false,
      });

      const anchors: FakeEl[] = [];
      const walk = (node: FakeEl | string) => {
        if (typeof node === 'string') return;
        if (node.tag === 'a') anchors.push(node);
        for (const c of node.children) walk(c);
      };
      walk(dom.footerEl as unknown as FakeEl);

      const benchmarks = anchors.find((a) => a.getAttribute('href') === '/benchmarks');
      const changelog = anchors.find((a) => a.getAttribute('href') === '/changelog');
      expect(benchmarks?.textContent).toBe('Benchmarks');
      expect(benchmarks?.getAttribute('target')).toBe('_blank');
      expect(benchmarks?.getAttribute('rel')).toBe('noopener noreferrer');
      expect(changelog?.textContent).toBe('Changelog');
      expect(changelog?.getAttribute('target')).toBe('_blank');
      expect(changelog?.getAttribute('rel')).toBe('noopener noreferrer');
      for (const [path, label] of [
        ['/legal/privacy', 'Privacy'],
        ['/legal/terms', 'Terms'],
      ] as const) {
        const a = anchors.find((el) => el.getAttribute('href') === path);
        expect(a?.textContent, path).toBe(label);
        expect(a?.getAttribute('target'), path).toBe('_blank');
        expect(a?.getAttribute('rel'), path).toBe('noopener noreferrer');
      }

      dom.qualityGroup.destroy();
      dom.scaleGroup.destroy();
      dom.modeGroup.destroy();
      dom.presetGroup.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
