import { describe, expect, it, vi } from 'vitest';
import { fakeApi } from '../../testing.ts';
import { hydrateHelpDialog } from './dialog.ts';
import { HELP_CSS } from './public.ts';
import {
  HELP_CONTROL_SECTIONS,
  NO_ACTIVE_DOC,
  parseHealthBuildResponse,
  resolveHelpBuildMetadata,
  shouldCloseHelpOnEscape,
  shouldHandleHelpHotkey,
} from './types.ts';

describe('panels/help (#5323 Item #8 & #5333 hosted commit link)', () => {
  it('exposes all 6 core bare-/ control guide sections cleanly', () => {
    expect(HELP_CONTROL_SECTIONS.map((s) => s.id)).toEqual([
      'movement',
      'flight',
      'craft',
      'tools',
      'sharing',
      'shortcuts',
    ]);
    for (const s of HELP_CONTROL_SECTIONS) {
      expect(s.title.length).toBeGreaterThan(2);
      expect(s.items.length).toBeGreaterThanOrEqual(2);
      for (const item of s.items) {
        expect(item.keys.length).toBeGreaterThan(0);
        expect(item.label.length).toBeGreaterThan(1);
        expect(item.detail.length).toBeGreaterThan(5);
      }
    }
  });

  it('resolves hosted commit SHA, clickable GitHub URL, and /health URL from props, dataset, and /health JSON safely', () => {
    const full = '74289afe1234567890abcdef1234567890abcdef';
    const fromApi = resolveHelpBuildMetadata({ commit: full }, null);
    expect(fromApi).toEqual({
      commit: full,
      shortCommit: '74289af',
      commitUrl: `https://github.com/PaulKinlan/ring-world/commit/${full}`,
      healthUrl: '/health',
      builtAt: '',
    });

    const fakeDoc = {
      documentElement: {
        dataset: {
          awBuildCommit: full,
          awBuildShort: '74289af',
          awBuildHealthUrl: '/health',
        },
      },
    } as unknown as Document;
    const fromDataset = resolveHelpBuildMetadata(undefined, fakeDoc);
    expect(fromDataset.commit).toBe(full);
    expect(fromDataset.commitUrl).toBe(`https://github.com/PaulKinlan/ring-world/commit/${full}`);

    // Rejects unsafe commitUrl / healthUrl
    const unsafe = resolveHelpBuildMetadata(
      { commit: full, commitUrl: 'javascript:alert(1)', healthUrl: '//evil.example/health' },
      null,
    );
    expect(unsafe.commitUrl).toBe(`https://github.com/PaulKinlan/ring-world/commit/${full}`);
    expect(unsafe.healthUrl).toBe('/health');

    // Dev fallback
    const devMeta = resolveHelpBuildMetadata(undefined, null);
    expect(devMeta.commit).toBe('');
    expect(devMeta.shortCommit).toBe('dev');
    expect(devMeta.commitUrl).toBe('');
    expect(devMeta.healthUrl).toBe('/health');

    // /health JSON parser
    const parsed = parseHealthBuildResponse({
      ok: true,
      commit: full,
      shortCommit: '74289af',
      commitUrl: `https://github.com/PaulKinlan/ring-world/commit/${full}`,
    });
    expect(parsed?.commit).toBe(full);
    expect(parsed?.shortCommit).toBe('74289af');
    expect(parseHealthBuildResponse({ ok: true, commit: 'not-valid!' })).toBeNull();

    // Rejects arbitrary GitHub repo/traversal/query commitUrl, backslash/whitespace/control healthUrl,
    // prototype-inherited keys, and C0/C1 control chars / oversized metadata strings.
    const hardened = resolveHelpBuildMetadata(
      {
        commit: full,
        commitUrl: 'https://github.com/evil/phish/commit/deadbeef',
        healthUrl: '/\\evil.example/health',
        builtAt: `2026-12-10\u0000\u001b[31m${'x'.repeat(100)}`,
      },
      null,
    );
    expect(hardened.commitUrl).toBe(`https://github.com/PaulKinlan/ring-world/commit/${full}`);
    expect(hardened.healthUrl).toBe('/health');
    expect(hardened.builtAt).not.toContain('\u0000');
    expect(hardened.builtAt).not.toContain('\u001b');
    expect(hardened.builtAt.length).toBeLessThanOrEqual(64);

    const traversal = resolveHelpBuildMetadata(
      {
        commit: full,
        commitUrl: `https://github.com/PaulKinlan/ring-world/commit/../../evil`,
        healthUrl: '/health\r\nX-Injected: 1',
      },
      null,
    );
    expect(traversal.commitUrl).toBe(`https://github.com/PaulKinlan/ring-world/commit/${full}`);
    expect(traversal.healthUrl).toBe('/health');

    const inheritedHealth = Object.create({ commit: full, shortCommit: 'deadbee' });
    expect(parseHealthBuildResponse(inheritedHealth)).toBeNull();
    const inheritedApi = Object.create({ commit: full, healthUrl: '/custom' });
    expect(resolveHelpBuildMetadata(inheritedApi, null).commit).toBe('');
    expect(
      resolveHelpBuildMetadata(
        [] as unknown as Parameters<typeof resolveHelpBuildMetadata>[0],
        null,
      ).shortCommit,
    ).toBe('dev');

    const ctrlHealth = parseHealthBuildResponse({
      commit: full,
      shortCommit: '7428\u00079af\u007f',
      commitUrl: 'https://github.com/evil/repo',
      builtAt: '2026-12-10\u0085T00:00Z',
    });
    expect(ctrlHealth?.shortCommit).toBe('74289af');
    expect(ctrlHealth?.commitUrl).toBe(`https://github.com/PaulKinlan/ring-world/commit/${full}`);
    expect(ctrlHealth?.builtAt).toBe('2026-12-10T00:00Z');
  });

  it('guards ? hotkey and NO_ACTIVE_DOC Escape against editable inputs, modifiers, IME 229, Clean View, and stacked modals', () => {
    let bodyClean = false;
    const ownDialog = { open: true } as unknown as HTMLDialogElement;
    const foreignDialog = { open: true } as unknown as HTMLDialogElement;
    let dialogs: Element[] = [];
    const doc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' && bodyClean } },
      activeElement: null,
      querySelector: () => null,
      querySelectorAll: (sel: string) => (sel.includes('dialog[open]') ? [...dialogs] : []),
    } as unknown as Document;

    const qKey = {
      key: '?',
      code: 'Slash',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 191,
      defaultPrevented: false,
      target: { tagName: 'BODY' },
    } as unknown as KeyboardEvent;

    expect(shouldHandleHelpHotkey(qKey, doc, ownDialog)).toBe(true);
    expect(
      shouldHandleHelpHotkey({ ...qKey, keyCode: 229 } as unknown as KeyboardEvent, doc, ownDialog),
    ).toBe(false);
    expect(
      shouldHandleHelpHotkey(
        { ...qKey, target: { tagName: 'INPUT', type: 'text' } } as unknown as KeyboardEvent,
        doc,
        ownDialog,
      ),
    ).toBe(false);
    bodyClean = true;
    expect(shouldHandleHelpHotkey(qKey, doc, ownDialog)).toBe(false);
    bodyClean = false;
    dialogs = [foreignDialog];
    expect(shouldHandleHelpHotkey(qKey, doc, ownDialog)).toBe(false);
    dialogs = [ownDialog];
    expect(shouldHandleHelpHotkey(qKey, doc, ownDialog)).toBe(true);

    const esc = {
      code: 'Escape',
      key: 'Escape',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 27,
      defaultPrevented: false,
    } as unknown as KeyboardEvent;

    expect(shouldCloseHelpOnEscape(esc, doc, ownDialog, NO_ACTIVE_DOC)).toBe(false);
    expect(shouldCloseHelpOnEscape(esc, doc, ownDialog, {})).toBe(false);
    expect(shouldCloseHelpOnEscape(esc, doc, ownDialog, doc)).toBe(true);
    dialogs = [ownDialog, foreignDialog];
    expect(shouldCloseHelpOnEscape(esc, doc, ownDialog, doc)).toBe(false);
  });

  it('enforces zero !important, 4-selector Clean View, full modal max-height, and complete forced-colors CSS', () => {
    expect(HELP_CSS).not.toContain('!important');
    expect(HELP_CSS).not.toContain('.aw-ui[hidden]');
    expect(HELP_CSS).toContain('html.aw-clean .aw-panel.aw-p-help');
    expect(HELP_CSS).toContain('body.aw-clean .aw-panel.aw-p-help');
    expect(HELP_CSS).toContain('.aw-clean .aw-panel.aw-p-help');
    expect(HELP_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-help');
    expect(HELP_CSS).toContain('body.aw-clean dialog.aw-help-dialog');
    expect(HELP_CSS).toContain('max-height: calc(100dvh - 36px);');
    expect(HELP_CSS).not.toContain('calc(100dvh - 196px)');
    expect(HELP_CSS).not.toContain('calc(100dvh - 328px)');
    expect(HELP_CSS).toMatch(
      /\.aw-panel\.aw-p-help\s*\{[^}]*border:\s*0;[^}]*box-shadow:\s*none;/s,
    );
    expect(HELP_CSS).toContain('overscroll-behavior: contain;');
    expect(HELP_CSS).toContain('@media (forced-colors: active)');
    expect(HELP_CSS).toContain('background: ButtonFace;');
    expect(HELP_CSS).toContain('color: GrayText;');
    expect(HELP_CSS).toContain('color: LinkText;');
    expect(HELP_CSS).toContain('outline: 2px solid Highlight;');
    expect(HELP_CSS).toContain('box-sizing: border-box;');
    expect(HELP_CSS).toContain('flex-shrink: 0;');
    expect(HELP_CSS).toContain('minmax(min(17.5em, 100%), 1fr)');
    expect(HELP_CSS).toContain('@supports (content-visibility: auto)');
    expect(HELP_CSS).toContain('@supports (reading-flow: grid-rows)');
    expect(HELP_CSS).toContain('@supports (text-box: trim-both cap alphabetic)');
    expect(HELP_CSS).toContain('@starting-style');
    expect(HELP_CSS.indexOf('@media (forced-colors: active)')).toBeGreaterThan(
      HELP_CSS.indexOf('@starting-style'),
    );
  });

  it('documents Ring Glider deployment and Suit-apex glide in movement and craft sections (#5283)', () => {
    const movement = HELP_CONTROL_SECTIONS.find((s) => s.id === 'movement');
    const glider = movement?.items.find((item) => item.label === 'Ring Glider (Walk)');
    expect(glider).toBeDefined();
    expect(glider?.keys).toEqual(['Shift+Space', 'Space']);
    expect(glider?.detail).toContain('Suit apex');

    const craft = HELP_CONTROL_SECTIONS.find((s) => s.id === 'craft');
    const tiers = craft?.items.find((item) => item.label === 'Craft Tiers');
    expect(tiers?.keys).toEqual(['G']);
    const speed = HELP_CONTROL_SECTIONS.find((s) => s.id === 'flight')?.items.find(
      (i) => i.label === 'Fly Speed',
    );
    expect(speed?.keys).toEqual(['Wheel', '[', ']', '-', '=']);
    expect(tiers?.detail).toContain('hold Space at Suit apex to glide');
  });

  it('renders calm Changelog and Benchmarks links alongside /health in the lazy Help dialog footer (#5630)', () => {
    interface FakeEl {
      tag: string;
      attrs: Map<string, string>;
      children: Array<FakeEl | string>;
      textContent: string;
      firstChild: FakeEl | string | null;
      setAttribute(k: string, v: string): void;
      getAttribute(k: string): string | null;
      append(...nodes: Array<FakeEl | string>): void;
      replaceChildren(...nodes: Array<FakeEl | string>): void;
      addEventListener(): void;
      removeEventListener(): void;
      remove(): void;
      querySelector(): null;
    }
    const makeEl = (tag: string): FakeEl => {
      const el: FakeEl = {
        tag,
        attrs: new Map(),
        children: [],
        get textContent() {
          return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
        },
        set textContent(v: string) {
          this.children = v ? [v] : [];
        },
        get firstChild() {
          return this.children[0] ?? null;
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
        replaceChildren(...nodes) {
          this.children = [...nodes];
        },
        addEventListener() {},
        removeEventListener() {},
        remove() {},
        querySelector: () => null,
      };
      return el;
    };
    const fakeDoc = {
      head: makeEl('head'),
      documentElement: { dataset: {} },
      createElement: (tag: string) => makeEl(tag),
      getElementById: () => null,
    } as unknown as Document;

    vi.stubGlobal('document', fakeDoc);
    try {
      const dialog = makeEl('dialog');
      const handle = hydrateHelpDialog({
        api: fakeApi(),
        doc: fakeDoc,
        win: null,
        dialog: dialog as unknown as HTMLDialogElement,
        titleId: 'aw-help-test',
        onRequestClose: () => {},
        isDestroyed: () => false,
      });

      const anchors: FakeEl[] = [];
      const walk = (node: FakeEl | string) => {
        if (typeof node === 'string') return;
        if (node.tag === 'a') anchors.push(node);
        for (const c of node.children) walk(c);
      };
      walk(dialog);

      const health = anchors.find((a) => a.getAttribute('class') === 'aw-help-health-link');
      expect(health?.getAttribute('href')).toBe('/health');

      const changelog = anchors.find((a) => a.getAttribute('href') === '/changelog');
      const benchmarks = anchors.find((a) => a.getAttribute('href') === '/benchmarks');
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
      expect(benchmarks?.textContent).toBe('Benchmarks');
      expect(benchmarks?.getAttribute('target')).toBe('_blank');
      expect(benchmarks?.getAttribute('rel')).toBe('noopener noreferrer');

      handle.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
