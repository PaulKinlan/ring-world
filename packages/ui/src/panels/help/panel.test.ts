import { describe, expect, it } from 'vitest';
import { HELP_CSS } from './panel.ts';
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

  it('enforces zero !important, 4-selector Clean View, #3053/#3088 HUD-yield, and complete forced-colors CSS', () => {
    expect(HELP_CSS).not.toContain('!important');
    expect(HELP_CSS).not.toContain('.aw-ui[hidden]');
    expect(HELP_CSS).toContain('html.aw-clean .aw-panel.aw-p-help');
    expect(HELP_CSS).toContain('body.aw-clean .aw-panel.aw-p-help');
    expect(HELP_CSS).toContain('.aw-clean .aw-panel.aw-p-help');
    expect(HELP_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-help');
    expect(HELP_CSS).toContain('body.aw-clean dialog.aw-help-dialog');
    expect(HELP_CSS).toContain('overscroll-behavior: contain;');
    expect(HELP_CSS).toContain('@media (forced-colors: active)');
    expect(HELP_CSS).toContain('background: ButtonFace;');
    expect(HELP_CSS).toContain('color: GrayText;');
    expect(HELP_CSS).toContain('color: LinkText;');
    expect(HELP_CSS).toContain('outline: 2px solid Highlight;');
  });
});
