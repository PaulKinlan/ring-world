import { describe, expect, it } from 'vitest';
import {
  hasOpenModalDialog,
  isAppleKeyboardPlatform,
  isCleanViewActive,
  isEditableKeyTarget,
  localizeShortcutLabel,
  shouldHandlePanelEscape,
} from './keyboard-guards.ts';

describe('keyboard-guards (#2087, #2047)', () => {
  it('classifies editable text controls, non-text inputs, ARIA roles, composedPath, activeElement, and contentEditable targets', () => {
    expect(isEditableKeyTarget(null)).toBe(false);
    expect(isEditableKeyTarget(undefined)).toBe(false);
    expect(isEditableKeyTarget({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false);
    expect(isEditableKeyTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(isEditableKeyTarget({ tagName: 'select' } as unknown as EventTarget)).toBe(true);
    expect(isEditableKeyTarget({ tagName: 'INPUT', type: 'text' } as unknown as EventTarget)).toBe(
      true,
    );
    expect(isEditableKeyTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(
      isEditableKeyTarget({ tagName: 'INPUT', type: ' CHECKBOX ' } as unknown as EventTarget),
    ).toBe(false);
    expect(isEditableKeyTarget({ tagName: 'INPUT', type: 'range' } as unknown as EventTarget)).toBe(
      false,
    );
    expect(
      isEditableKeyTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableKeyTarget({
        tagName: 'DIV',
        contentEditable: 'plaintext-only',
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableKeyTarget({ tagName: 'DIV', contentEditable: '' } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableKeyTarget({
        tagName: 'DIV',
        isContentEditable: false,
        contentEditable: 'true',
      } as unknown as EventTarget),
    ).toBe(false);

    // ARIA roles via getAttribute or property
    for (const role of ['textbox', ' SEARCHBOX ', 'ComboBox']) {
      expect(
        isEditableKeyTarget({
          tagName: 'DIV',
          getAttribute: (name: string) => (name === 'role' ? role : null),
        } as unknown as EventTarget),
      ).toBe(true);
    }

    // Elements with native string `target` attribute (<a>, <form>) must NOT be misclassified as KeyboardEvent
    expect(
      isEditableKeyTarget({
        nodeType: 1,
        tagName: 'A',
        target: '_blank',
        isContentEditable: true,
        contentEditable: 'true',
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableKeyTarget({
        nodeType: 1,
        tagName: 'FORM',
        target: '_self',
        contentEditable: 'true',
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableKeyTarget({
        nodeType: 1,
        tagName: 'A',
        target: '_blank',
      } as unknown as EventTarget),
    ).toBe(false);

    // KeyboardEvent composedPath() deep walk & document.activeElement (explicit + globalThis.document fallback) & throwing stubs
    const hostEvent = {
      target: { tagName: 'MY-PANEL' } as unknown as EventTarget,
      composedPath: () => [
        { tagName: 'SPAN' } as unknown as EventTarget,
        { tagName: 'INPUT', type: 'search' } as unknown as EventTarget,
      ],
    };
    expect(isEditableKeyTarget(hostEvent)).toBe(true);

    const activeDoc = {
      activeElement: {
        tagName: 'DIV',
        getAttribute: (n: string) => (n === 'role' ? 'textbox' : null),
      } as unknown as Element,
    };
    expect(isEditableKeyTarget({ tagName: 'BODY' } as unknown as EventTarget, activeDoc)).toBe(
      true,
    );

    const prevGlobalDoc = (globalThis as { document?: unknown }).document;
    try {
      (globalThis as { document?: unknown }).document = activeDoc;
      expect(isEditableKeyTarget({ tagName: 'BODY' } as unknown as EventTarget)).toBe(true);
    } finally {
      if (prevGlobalDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevGlobalDoc;
      }
    }

    const throwingStub = {
      composedPath: () => {
        throw new Error('restricted');
      },
    };
    const throwingDoc = {
      get activeElement(): Element | null {
        throw new Error('detached');
      },
    };
    expect(isEditableKeyTarget(throwingStub, throwingDoc)).toBe(false);
  });

  it('recognizes text nodes nested inside contentEditable parents', () => {
    const editableTextNode = {
      nodeType: 3,
      parentElement: { tagName: 'SPAN', isContentEditable: true },
    } as unknown as EventTarget;
    const plainTextNode = {
      nodeType: 3,
      parentElement: { tagName: 'SPAN', isContentEditable: false },
    } as unknown as EventTarget;
    expect(isEditableKeyTarget(editableTextNode)).toBe(true);
    expect(isEditableKeyTarget(plainTextNode)).toBe(false);
  });

  it('guards hasOpenModalDialog for dialog[open], visible vs [hidden] aria-modal="true", and stub/throwing documents', () => {
    const stubUndefined = {
      querySelector: () => undefined as unknown as Element | null,
    };
    const stubNull = {
      querySelector: () => null,
    };
    const stubOpen = {
      querySelector: () => ({ tagName: 'DIALOG' }) as unknown as Element,
    };
    const stubAriaModalVisible = {
      querySelector: (sel: string) =>
        sel === '[aria-modal="true"]:not([hidden])' ? ({} as Element) : null,
    };
    const stubAriaModalHiddenOnly = {
      querySelector: () => null,
    };
    const stubDialogThrowsAriaWorks = {
      querySelector: (sel: string) => {
        if (sel === 'dialog[open]') throw new Error('unsupported');
        return sel === '[aria-modal="true"]:not([hidden])' ? ({} as Element) : null;
      },
    };
    const stubThrowing = {
      querySelector: () => {
        throw new Error('detached document');
      },
    };
    expect(hasOpenModalDialog(stubUndefined)).toBe(false);
    expect(hasOpenModalDialog(stubNull)).toBe(false);
    expect(hasOpenModalDialog(stubOpen)).toBe(true);
    expect(hasOpenModalDialog(stubAriaModalVisible)).toBe(true);
    expect(hasOpenModalDialog(stubAriaModalHiddenOnly)).toBe(false);
    expect(hasOpenModalDialog(stubDialogThrowsAriaWorks)).toBe(true);
    expect(hasOpenModalDialog(stubThrowing)).toBe(false);
    expect(hasOpenModalDialog({} as unknown as Pick<Document, 'querySelector'>)).toBe(false);
  });

  it('detects Clean View via html.aw-clean and .aw-ui.aw-clean with defensive stub handling', () => {
    expect(isCleanViewActive(null)).toBe(false);
    expect(
      isCleanViewActive({
        documentElement: { classList: { contains: (c) => c === 'aw-clean' } },
      }),
    ).toBe(true);
    expect(
      isCleanViewActive({
        querySelector: (s) => (s === '.aw-ui.aw-clean' ? {} : null),
      }),
    ).toBe(true);
    expect(
      isCleanViewActive({
        documentElement: {
          classList: {
            contains: () => {
              throw new Error('locked');
            },
          },
        },
        querySelector: () => {
          throw new Error('locked');
        },
      }),
    ).toBe(false);
  });

  it('validates shouldHandlePanelEscape across modifiers, IME keyCode 229, editable controls, modals, and Clean View', () => {
    const cleanDoc = {
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
      activeElement: null,
    };
    expect(shouldHandlePanelEscape({ key: 'Escape', code: 'Escape' }, cleanDoc)).toBe(true);
    expect(shouldHandlePanelEscape({ code: 'Escape' }, cleanDoc)).toBe(true);
    expect(shouldHandlePanelEscape(null, cleanDoc)).toBe(false);

    // Modifiers, defaultPrevented, repeat, IME, and wrong key must return false.
    expect(shouldHandlePanelEscape({ key: 'Escape', defaultPrevented: true }, cleanDoc)).toBe(
      false,
    );
    expect(shouldHandlePanelEscape({ key: 'Escape', repeat: true }, cleanDoc)).toBe(false);
    expect(shouldHandlePanelEscape({ key: 'Escape', isComposing: true }, cleanDoc)).toBe(false);
    expect(shouldHandlePanelEscape({ key: 'Escape', keyCode: 229 }, cleanDoc)).toBe(false);
    expect(shouldHandlePanelEscape({ key: 'Escape', shiftKey: true }, cleanDoc)).toBe(false);
    expect(shouldHandlePanelEscape({ key: 'Escape', altKey: true }, cleanDoc)).toBe(false);
    expect(shouldHandlePanelEscape({ key: 'Escape', ctrlKey: true }, cleanDoc)).toBe(false);
    expect(shouldHandlePanelEscape({ key: 'Escape', metaKey: true }, cleanDoc)).toBe(false);
    expect(shouldHandlePanelEscape({ key: 'Enter', code: 'Enter' }, cleanDoc)).toBe(false);

    // Editable target, composedPath, activeElement block Escape.
    expect(
      shouldHandlePanelEscape(
        { key: 'Escape', target: { tagName: 'SELECT' } as unknown as EventTarget },
        cleanDoc,
      ),
    ).toBe(false);
    expect(
      shouldHandlePanelEscape(
        {
          key: 'Escape',
          composedPath: () => [
            {
              getAttribute: (n: string) => (n === 'role' ? 'combobox' : null),
            } as unknown as EventTarget,
          ],
        },
        cleanDoc,
      ),
    ).toBe(false);
    expect(
      shouldHandlePanelEscape(
        { key: 'Escape' },
        { ...cleanDoc, activeElement: { tagName: 'INPUT', type: 'text' } as unknown as Element },
      ),
    ).toBe(false);

    // Open native dialog, ARIA modal, and Clean View block Escape.
    expect(
      shouldHandlePanelEscape(
        { key: 'Escape' },
        { ...cleanDoc, querySelector: (s) => (s === 'dialog[open]' ? {} : null) },
      ),
    ).toBe(false);
    expect(
      shouldHandlePanelEscape(
        { key: 'Escape' },
        {
          ...cleanDoc,
          querySelector: (s) => (s === '[aria-modal="true"]:not([hidden])' ? {} : null),
        },
      ),
    ).toBe(false);
    expect(
      shouldHandlePanelEscape(
        { key: 'Escape' },
        {
          ...cleanDoc,
          documentElement: { classList: { contains: (c) => c === 'aw-clean' } },
        },
      ),
    ).toBe(false);
    expect(
      shouldHandlePanelEscape(
        { key: 'Escape' },
        {
          ...cleanDoc,
          body: { classList: { contains: (c) => c === 'aw-clean' } },
        },
      ),
    ).toBe(false);
    expect(
      shouldHandlePanelEscape(
        { key: 'Escape' },
        {
          ...cleanDoc,
          querySelector: (s) => (s === '.aw-clean' ? {} : null),
        },
      ),
    ).toBe(false);
  });

  it('guards spinbutton ARIA role, contenteditable/type attributes, open shadowRoot activeElement, body/.aw-clean Clean View, and array/throwing stubs', () => {
    // spinbutton role and getAttribute('contenteditable') / getAttribute('type')
    expect(
      isEditableKeyTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'role' ? 'spinbutton' : null),
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableKeyTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'contenteditable' ? 'plaintext-only' : null),
      } as unknown as EventTarget),
    ).toBe(true);
    expect(
      isEditableKeyTarget({
        tagName: 'INPUT',
        getAttribute: (name: string) => (name === 'type' ? 'checkbox' : null),
      } as unknown as EventTarget),
    ).toBe(false);

    // Open shadowRoot activeElement walk (and cycle guard)
    const shadowDoc = {
      activeElement: {
        tagName: 'MY-WIDGET',
        shadowRoot: {
          activeElement: {
            tagName: 'INPUT',
            type: 'number',
          },
        },
      } as unknown as Element,
    };
    expect(isEditableKeyTarget({ tagName: 'BODY' } as unknown as EventTarget, shadowDoc)).toBe(
      true,
    );

    const cyclicHost: Record<string, unknown> = { tagName: 'MY-HOST' };
    cyclicHost.shadowRoot = { activeElement: cyclicHost };
    expect(
      isEditableKeyTarget({ tagName: 'BODY' } as unknown as EventTarget, {
        activeElement: cyclicHost as unknown as Element,
      }),
    ).toBe(false);

    // body.aw-clean and generic .aw-clean Clean View checks (including throwing .aw-ui.aw-clean fallback)
    expect(
      isCleanViewActive({
        body: { classList: { contains: (c) => c === 'aw-clean' } },
      }),
    ).toBe(true);
    expect(
      isCleanViewActive({
        querySelector: (s) => {
          if (s === '.aw-ui.aw-clean') throw new Error('unsupported');
          return s === '.aw-clean' ? {} : null;
        },
      }),
    ).toBe(true);

    // Array and throwing getter inputs never throw
    expect(isEditableKeyTarget([] as unknown as EventTarget)).toBe(false);
    expect(hasOpenModalDialog([] as unknown as Pick<Document, 'querySelector'>)).toBe(false);
    expect(isCleanViewActive([] as unknown as Pick<Document, 'querySelector'>)).toBe(false);
    expect(shouldHandlePanelEscape([] as unknown as KeyboardEvent)).toBe(false);
    const throwingEvent = {
      get key(): string {
        throw new Error('detached');
      },
    };
    expect(shouldHandlePanelEscape(throwingEvent)).toBe(false);
  });

  it('detects Apple keyboards and localizes visible shortcut modifier labels (#5014)', () => {
    const macUad = { userAgentData: { platform: 'macOS' }, platform: 'Win32' };
    const winUad = { userAgentData: { platform: 'Windows' }, platform: 'MacIntel' };
    const macPlat = { platform: 'MacIntel' };
    const ipadUa = { userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)' };
    const linuxNav = { platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' };

    expect(isAppleKeyboardPlatform(macUad)).toBe(true);
    expect(isAppleKeyboardPlatform(winUad)).toBe(false);
    expect(isAppleKeyboardPlatform(macPlat)).toBe(true);
    expect(isAppleKeyboardPlatform(ipadUa)).toBe(true);
    expect(isAppleKeyboardPlatform(linuxNav)).toBe(false);
    expect(isAppleKeyboardPlatform(null)).toBe(false);

    expect(localizeShortcutLabel('Alt+Shift+D', macUad)).toBe('⌥ Option+Shift+D');
    expect(localizeShortcutLabel('Alt+Shift+D', linuxNav)).toBe('Alt+Shift+D');
    expect(localizeShortcutLabel('Ctrl+Shift+K', macPlat)).toBe('⌃ Control+Shift+K');
    expect(localizeShortcutLabel('Meta+K', macPlat)).toBe('⌘ Command+K');
    expect(localizeShortcutLabel('Alt+Shift+X · Esc', macPlat)).toBe('⌥ Option+Shift+X · Esc');
    expect(localizeShortcutLabel('', macPlat)).toBe('');
  });
});
