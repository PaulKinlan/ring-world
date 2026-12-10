import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { allFlags } from '../skeleton/flags.ts';
import { shouldIgnoreSurveyCalloutsHotkey } from '../survey-callouts/boot.ts';
import surveyCalloutsFlag, { SURVEY_CALLOUTS_FLAG } from './ui-survey-callouts.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeDoc(
  opts: { openDialog?: boolean; cleanRoot?: boolean; cleanUi?: boolean; activeTag?: string } = {},
): Document {
  const activeEl = opts.activeTag
    ? ({ tagName: opts.activeTag, type: 'text', isContentEditable: false } as unknown as Element)
    : null;
  return {
    activeElement: activeEl,
    documentElement: {
      classList: {
        contains: (cls: string) => cls === 'aw-clean' && Boolean(opts.cleanRoot),
      },
    },
    querySelector: (sel: string) => {
      if (sel === 'dialog[open]' && opts.openDialog) return {} as Element;
      if (sel === '.aw-ui.aw-clean' && opts.cleanUi) return {} as Element;
      return null;
    },
  } as unknown as Document;
}

function fakeKeyEvent(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    code: 'KeyI',
    defaultPrevented: false,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: { tagName: 'BODY', isContentEditable: false } as unknown as EventTarget,
    ...overrides,
  } as KeyboardEvent;
}

describe('flags/ui-survey-callouts (#166 Part 2)', () => {
  it('registers cleanly in allFlags with expected metadata', () => {
    const flags = allFlags({ './ui-survey-callouts.ts': surveyCalloutsFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(SURVEY_CALLOUTS_FLAG);
    expect(flags[0]?.task).toBe('ui-survey-callouts');
  });

  it('guards KeyI against open dialogs, editable targets, modifiers, repeat, and clean-view', () => {
    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent(), fakeDoc())).toBe(false);

    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent({ repeat: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent({ ctrlKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent({ metaKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent({ altKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent({ shiftKey: true }), fakeDoc())).toBe(
      true,
    );
    expect(
      shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent({ defaultPrevented: true }), fakeDoc()),
    ).toBe(true);

    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent(), fakeDoc({ openDialog: true }))).toBe(
      true,
    );
    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent(), fakeDoc({ cleanRoot: true }))).toBe(
      true,
    );
    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent(), fakeDoc({ cleanUi: true }))).toBe(true);
    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'INPUT' }))).toBe(
      true,
    );
    expect(
      shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'TEXTAREA' })),
    ).toBe(true);
    expect(shouldIgnoreSurveyCalloutsHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'SELECT' }))).toBe(
      true,
    );
    expect(
      shouldIgnoreSurveyCalloutsHotkey(
        fakeKeyEvent({
          target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget,
        }),
        fakeDoc(),
      ),
    ).toBe(true);
  });

  it('no-ops cleanly when app.spec is absent', () => {
    const cleanup = surveyCalloutsFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });
});
