import { describe, expect, it } from 'vitest';
import { shouldIgnoreChordHotkey } from './chord-drive/boot.ts';
import { shouldIgnoreShaderDebugKey } from './integration/shader-debug-overlay.ts';
import { shouldIgnoreOverlookHotkey } from './overlooks/boot.ts';
import { resolveQuickJumpKeyAction } from './quick-jump/boot.ts';
import { shouldIgnoreSurveyCalloutsHotkey } from './survey-callouts/boot.ts';

function makeStubDoc(overrides: Record<string, unknown> = {}): Document {
  return {
    activeElement: null,
    documentElement: { classList: { contains: () => false } },
    querySelector: () => null,
    ...overrides,
  } as unknown as Document;
}

describe('Core overlays & controls runtime guards (#1644, #1844)', () => {
  it('guards overlooks, quick-jump, shader-debug, survey-callouts & chord-drive across IME 229, Shadow DOM, aria-modal, clean-mode & throwing querySelector', () => {
    const cleanDoc = makeStubDoc();
    const throwingDoc = makeStubDoc({
      querySelector: () => {
        throw new Error('selector failure');
      },
    });
    const cleanThrowingDoc = makeStubDoc({
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => {
        throw new Error('selector failure');
      },
    });
    const modalDoc = makeStubDoc({
      querySelector: (s: string) => (s === '[aria-modal="true"]:not([hidden])' ? {} : null),
    });
    const shadowInput = { tagName: 'INPUT', type: 'text' } as unknown as EventTarget;
    const throwPath = () => {
      throw new Error('path error');
    };

    // overlooks (G)
    const keyG = {
      key: 'g',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 71,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
    };
    expect(shouldIgnoreOverlookHotkey(keyG, cleanDoc)).toBe(false);
    expect(shouldIgnoreOverlookHotkey({ ...keyG, keyCode: 229 }, cleanDoc)).toBe(true);
    expect(
      shouldIgnoreOverlookHotkey({ ...keyG, composedPath: () => [shadowInput] }, cleanDoc),
    ).toBe(true);
    expect(shouldIgnoreOverlookHotkey(keyG, throwingDoc)).toBe(false);
    expect(shouldIgnoreOverlookHotkey(keyG, cleanThrowingDoc)).toBe(true);
    expect(shouldIgnoreOverlookHotkey({ ...keyG, composedPath: throwPath }, cleanDoc)).toBe(false);

    // quick-jump (T / Escape)
    const keyT = {
      key: 't',
      code: 'KeyT',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 84,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
    };
    expect(resolveQuickJumpKeyAction(keyT, false, cleanDoc)).toBe('toggle');
    expect(resolveQuickJumpKeyAction({ ...keyT, keyCode: 229 }, false, cleanDoc)).toBe('ignore');
    expect(resolveQuickJumpKeyAction(keyT, false, throwingDoc)).toBe('toggle');
    expect(resolveQuickJumpKeyAction(keyT, false, cleanThrowingDoc)).toBe('ignore');
    expect(resolveQuickJumpKeyAction({ ...keyT, composedPath: throwPath }, false, cleanDoc)).toBe(
      'toggle',
    );

    // shader-debug (1..4 / P)
    const keyP = {
      key: 'p',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 80,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
    };
    expect(shouldIgnoreShaderDebugKey(keyP, cleanDoc)).toBe(false);
    expect(shouldIgnoreShaderDebugKey({ ...keyP, keyCode: 229 }, cleanDoc)).toBe(true);
    expect(shouldIgnoreShaderDebugKey(keyP, modalDoc)).toBe(true);
    expect(shouldIgnoreShaderDebugKey(keyP, throwingDoc)).toBe(false);
    expect(shouldIgnoreShaderDebugKey(keyP, cleanThrowingDoc)).toBe(false);
    expect(shouldIgnoreShaderDebugKey({ ...keyP, composedPath: throwPath }, cleanDoc)).toBe(false);

    // survey-callouts (KeyI)
    const keyI = {
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 73,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      code: 'KeyI',
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreSurveyCalloutsHotkey(keyI, cleanDoc)).toBe(false);
    expect(
      shouldIgnoreSurveyCalloutsHotkey({ ...keyI, keyCode: 229 } as KeyboardEvent, cleanDoc),
    ).toBe(true);
    expect(
      shouldIgnoreSurveyCalloutsHotkey(
        { ...keyI, composedPath: throwPath } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(false);

    // chord-drive (KeyG)
    const chordKey = { ...keyI, code: 'KeyG', keyCode: 71 } as KeyboardEvent;
    expect(shouldIgnoreChordHotkey(chordKey, cleanDoc)).toBe(false);
    expect(shouldIgnoreChordHotkey({ ...chordKey, keyCode: 229 } as KeyboardEvent, cleanDoc)).toBe(
      true,
    );
    expect(
      shouldIgnoreChordHotkey(
        { ...chordKey, composedPath: throwPath } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(false);
  });
});
