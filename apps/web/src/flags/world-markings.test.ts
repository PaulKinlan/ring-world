import { describe, expect, it, vi } from 'vitest';
import type { AppOptions } from '../app.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import { allFlags } from '../skeleton/flags.ts';
import { shouldIgnoreMarkingsHotkey } from '../world-markings/boot.ts';
import { isWorldMarkingsPortMessage } from '../world-markings/render-bridge.ts';
import worldMarkingsFlag, { WORLD_MARKINGS_FLAG } from './world-markings.ts';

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
    code: 'KeyX',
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

describe('flags/world-markings', () => {
  it('registers cleanly in allFlags with expected metadata', () => {
    const flags = allFlags({ './world-markings.ts': worldMarkingsFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(WORLD_MARKINGS_FLAG);
    expect(flags[0]?.task).toBe('world-markings');
  });

  it('guards KeyX against open dialogs, editable targets, modifiers, repeat, and clean-view', () => {
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent(), fakeDoc())).toBe(false);

    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent({ repeat: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent({ ctrlKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent({ metaKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent({ altKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent({ shiftKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent({ defaultPrevented: true }), fakeDoc())).toBe(
      true,
    );

    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent(), fakeDoc({ openDialog: true }))).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent(), fakeDoc({ cleanRoot: true }))).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent(), fakeDoc({ cleanUi: true }))).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'INPUT' }))).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'TEXTAREA' }))).toBe(
      true,
    );
    expect(shouldIgnoreMarkingsHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'SELECT' }))).toBe(true);
    expect(
      shouldIgnoreMarkingsHotkey(
        fakeKeyEvent({
          target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget,
        }),
        fakeDoc(),
      ),
    ).toBe(true);
  });

  it('wraps boot.workers in configure() to transfer a markings MessagePort only to the render worker', () => {
    const renderPost = vi.fn();
    const simPost = vi.fn();
    const boot: AppOptions = {
      canvas: {} as HTMLCanvasElement,
      message: {} as HTMLElement,
      workers: (kind) =>
        ({
          postMessage: kind === 'render' ? renderPost : simPost,
        }) as unknown as Worker,
    };

    const stopConfigure = configureDeclarativeBoot(worldMarkingsFlag, boot);
    expect(typeof stopConfigure).toBe('function');

    boot.workers?.('sim', 0);
    expect(simPost).not.toHaveBeenCalled();

    boot.workers?.('render', 0);
    expect(renderPost).toHaveBeenCalledTimes(1);
    const [msg, transfer] = renderPost.mock.calls[0] as [unknown, Transferable[]];
    expect(isWorldMarkingsPortMessage(msg)).toBe(true);
    expect(transfer).toHaveLength(1);
    if (isWorldMarkingsPortMessage(msg)) {
      expect(transfer[0]).toBe(msg.port);
      msg.port.close();
    }

    stopConfigure?.();
  });
});
