import { describe, expect, it } from 'vitest';
import { shouldIgnorePresenceHotkey } from '../presence/boot.ts';
import { allFlags } from '../skeleton/flags.ts';
import skyArchBeaconsFlag, { SKY_ARCH_BEACONS_FLAG } from './sky-arch-beacons.ts';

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
    code: 'KeyU',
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

describe('flags/sky-arch-beacons', () => {
  it('registers cleanly in allFlags with expected metadata', () => {
    const flags = allFlags({ './sky-arch-beacons.ts': skyArchBeaconsFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(SKY_ARCH_BEACONS_FLAG);
    expect(flags[0]?.task).toBe('sky-arch-beacons');
  });

  it('guards KeyU against open dialogs, typing targets, modifiers, repeat, and clean-view', () => {
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent(), fakeDoc())).toBe(false);

    expect(shouldIgnorePresenceHotkey(fakeKeyEvent({ repeat: true }), fakeDoc())).toBe(true);
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent({ ctrlKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent({ metaKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent({ altKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent({ shiftKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent({ defaultPrevented: true }), fakeDoc())).toBe(
      true,
    );

    expect(shouldIgnorePresenceHotkey(fakeKeyEvent(), fakeDoc({ openDialog: true }))).toBe(true);
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent(), fakeDoc({ cleanRoot: true }))).toBe(true);
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent(), fakeDoc({ cleanUi: true }))).toBe(true);
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'INPUT' }))).toBe(true);
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'TEXTAREA' }))).toBe(
      true,
    );
    expect(shouldIgnorePresenceHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'SELECT' }))).toBe(true);
    expect(
      shouldIgnorePresenceHotkey(
        fakeKeyEvent({
          target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget,
        }),
        fakeDoc(),
      ),
    ).toBe(true);
  });
});
