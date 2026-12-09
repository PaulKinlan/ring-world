import { describe, expect, it } from 'vitest';
import { shouldIgnoreToggleEvent } from './arch-sightlines/math.ts';
import { shouldIgnoreCavesHotkey } from './caves-lighting/boot.ts';
import { isCavesCleanViewActive } from './caves-lighting/hud.ts';
import { shouldIgnoreEcologyHotkey } from './ecology/boot.ts';
import { shouldIgnoreFaunaGuideHotkey } from './fauna/guide.ts';
import { shouldIgnoreLoreHotkey } from './lore-decoder/boot.ts';
import { shouldIgnoreScaleGuideHotkey } from './scale-guide/boot.ts';
import { shouldIgnoreSurvivalHotkey } from './survival/boot.ts';
import { shouldIgnoreSystemSpaceHotkey } from './system-space/boot.ts';
import { shouldIgnoreWeatherHotkey } from './weather/boot.ts';

function makeStubDoc(overrides: Record<string, unknown> = {}): Document {
  return {
    activeElement: null,
    documentElement: { classList: { contains: () => false } },
    querySelector: () => null,
    ...overrides,
  } as unknown as Document;
}

describe('M2-M6 Part 3 hotkey IME/modal/Shadow DOM & minimal-doc guards (#1644, #1844)', () => {
  it('fixes caves-lighting hud.ts & weather/boot.ts undefined !== null querySelector bugs on minimal docs', () => {
    const minimalDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;

    expect(isCavesCleanViewActive(minimalDoc)).toBe(false);

    const shiftW = {
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 87,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      code: 'KeyW',
      target: null,
    } as unknown as KeyboardEvent;

    expect(shouldIgnoreWeatherHotkey(shiftW, minimalDoc)).toBe(false);
    expect(
      shouldIgnoreWeatherHotkey({ ...shiftW, keyCode: 229 } as KeyboardEvent, minimalDoc),
    ).toBe(true);
    expect(
      shouldIgnoreWeatherHotkey({ ...shiftW, isComposing: true } as KeyboardEvent, minimalDoc),
    ).toBe(true);

    const shadowInput = { tagName: 'INPUT', type: 'text' };
    expect(
      shouldIgnoreWeatherHotkey(
        { ...shiftW, composedPath: () => [shadowInput] } as unknown as KeyboardEvent,
        minimalDoc,
      ),
    ).toBe(true);

    const modalDoc = makeStubDoc({
      querySelector: (s: string) => (s === '[aria-modal="true"]:not([hidden])' ? {} : null),
    });
    expect(shouldIgnoreWeatherHotkey(shiftW, modalDoc)).toBe(true);
  });

  it('hardens caves-lighting, fauna, survival, system-space, ecology, lore-decoder, scale-guide & arch-sightlines hotkeys', () => {
    const cleanDoc = makeStubDoc();
    const modalDoc = makeStubDoc({
      querySelector: (s: string) => (s === '[aria-modal="true"]:not([hidden])' ? {} : null),
    });
    const throwingDoc = makeStubDoc({
      querySelector: () => {
        throw new Error('selector error');
      },
    });
    const cleanThrowingDoc = makeStubDoc({
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => {
        throw new Error('selector error');
      },
    });
    const shadowInput = { tagName: 'INPUT', type: 'text' };
    const throwPath = () => {
      throw new Error('path error');
    };

    const mkKey = (over: Record<string, unknown>) =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 67,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: 'KeyC',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;

    // caves-lighting (Shift+C)
    const shiftC = mkKey({ shiftKey: true, code: 'KeyC' });
    expect(shouldIgnoreCavesHotkey(shiftC, cleanDoc)).toBe(false);
    expect(shouldIgnoreCavesHotkey(mkKey({ shiftKey: true, keyCode: 229 }), cleanDoc)).toBe(true);
    expect(
      shouldIgnoreCavesHotkey(
        mkKey({ shiftKey: true, composedPath: () => [shadowInput] }),
        cleanDoc,
      ),
    ).toBe(true);
    expect(shouldIgnoreCavesHotkey(shiftC, throwingDoc)).toBe(false);
    expect(shouldIgnoreCavesHotkey(shiftC, cleanThrowingDoc)).toBe(true);

    // fauna (Shift+K)
    const shiftK = mkKey({ shiftKey: true, code: 'KeyK' });
    expect(shouldIgnoreFaunaGuideHotkey(shiftK, cleanDoc)).toBe(false);
    expect(
      shouldIgnoreFaunaGuideHotkey(mkKey({ shiftKey: true, code: 'KeyK', keyCode: 229 }), cleanDoc),
    ).toBe(true);
    expect(
      shouldIgnoreFaunaGuideHotkey(
        mkKey({ shiftKey: true, code: 'KeyK', composedPath: () => [shadowInput] }),
        cleanDoc,
      ),
    ).toBe(true);
    expect(shouldIgnoreFaunaGuideHotkey(shiftK, modalDoc)).toBe(true);
    expect(shouldIgnoreFaunaGuideHotkey(shiftK, throwingDoc)).toBe(false);

    // survival (KeyB)
    const keyB = mkKey({ code: 'KeyB' });
    expect(shouldIgnoreSurvivalHotkey(keyB, cleanDoc)).toBe(false);
    expect(shouldIgnoreSurvivalHotkey(mkKey({ code: 'KeyB', keyCode: 229 }), cleanDoc)).toBe(true);
    expect(
      shouldIgnoreSurvivalHotkey(
        mkKey({ code: 'KeyB', composedPath: () => [shadowInput] }),
        cleanDoc,
      ),
    ).toBe(true);

    // system-space (Shift+U)
    const shiftU = mkKey({ shiftKey: true, code: 'KeyU' });
    expect(shouldIgnoreSystemSpaceHotkey(shiftU, cleanDoc)).toBe(false);
    expect(
      shouldIgnoreSystemSpaceHotkey(
        mkKey({ shiftKey: true, code: 'KeyU', keyCode: 229 }),
        cleanDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSystemSpaceHotkey(
        mkKey({ shiftKey: true, code: 'KeyU', composedPath: () => [shadowInput] }),
        cleanDoc,
      ),
    ).toBe(true);

    // ecology (Shift+E)
    const shiftE = mkKey({ shiftKey: true, code: 'KeyE' });
    expect(shouldIgnoreEcologyHotkey(shiftE, cleanDoc)).toBe(false);
    expect(
      shouldIgnoreEcologyHotkey(mkKey({ shiftKey: true, code: 'KeyE', keyCode: 229 }), cleanDoc),
    ).toBe(true);
    expect(
      shouldIgnoreEcologyHotkey(
        mkKey({ shiftKey: true, code: 'KeyE', composedPath: throwPath }),
        cleanDoc,
      ),
    ).toBe(false);

    // lore-decoder (Shift+L)
    const shiftL = mkKey({ shiftKey: true, code: 'KeyL' });
    expect(shouldIgnoreLoreHotkey(shiftL, cleanDoc)).toBe(false);
    expect(
      shouldIgnoreLoreHotkey(mkKey({ shiftKey: true, code: 'KeyL', keyCode: 229 }), cleanDoc),
    ).toBe(true);
    expect(
      shouldIgnoreLoreHotkey(
        mkKey({ shiftKey: true, code: 'KeyL', composedPath: throwPath }),
        cleanDoc,
      ),
    ).toBe(false);

    // scale-guide (KeyV)
    const keyV = mkKey({ code: 'KeyV' });
    expect(shouldIgnoreScaleGuideHotkey(keyV, cleanDoc)).toBe(false);
    expect(shouldIgnoreScaleGuideHotkey(mkKey({ code: 'KeyV', keyCode: 229 }), cleanDoc)).toBe(
      true,
    );
    expect(
      shouldIgnoreScaleGuideHotkey(mkKey({ code: 'KeyV', composedPath: throwPath }), cleanDoc),
    ).toBe(false);

    // arch-sightlines (KeyO)
    const keyO = {
      code: 'KeyO',
      defaultPrevented: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 79,
      target: null,
    };
    expect(shouldIgnoreToggleEvent(keyO, cleanDoc)).toBe(false);
    expect(shouldIgnoreToggleEvent({ ...keyO, keyCode: 229 }, cleanDoc)).toBe(true);
    expect(shouldIgnoreToggleEvent({ ...keyO, composedPath: throwPath }, cleanDoc)).toBe(false);
  });
});
