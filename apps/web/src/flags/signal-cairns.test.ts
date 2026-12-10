import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { shouldIgnoreCairnHotkey } from '../cairns/boot.ts';
import { isSignalCairnsPortMessage } from '../cairns/render-bridge.ts';
import { allFlags } from '../skeleton/flags.ts';
import signalCairnsFlag, { SIGNAL_CAIRNS_FLAG } from './signal-cairns.ts';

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
    code: 'KeyB',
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

describe('flags/signal-cairns', () => {
  it('registers cleanly in allFlags with expected metadata', () => {
    const flags = allFlags({ './signal-cairns.ts': signalCairnsFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(SIGNAL_CAIRNS_FLAG);
    expect(flags[0]?.task).toBe('sim-signal-cairns');
  });

  it('guards KeyB against open dialogs, editable targets, modifiers, repeat, and clean-view', () => {
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent(), fakeDoc())).toBe(false);

    expect(shouldIgnoreCairnHotkey(fakeKeyEvent({ repeat: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent({ ctrlKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent({ metaKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent({ altKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent({ shiftKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent({ defaultPrevented: true }), fakeDoc())).toBe(true);

    expect(shouldIgnoreCairnHotkey(fakeKeyEvent(), fakeDoc({ openDialog: true }))).toBe(true);
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent(), fakeDoc({ cleanRoot: true }))).toBe(true);
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent(), fakeDoc({ cleanUi: true }))).toBe(true);
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'INPUT' }))).toBe(true);
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'TEXTAREA' }))).toBe(true);
    expect(shouldIgnoreCairnHotkey(fakeKeyEvent(), fakeDoc({ activeTag: 'SELECT' }))).toBe(true);
    expect(
      shouldIgnoreCairnHotkey(
        fakeKeyEvent({
          target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget,
        }),
        fakeDoc(),
      ),
    ).toBe(true);
  });

  it('captures ?cairn= query parameter during configure(opts) before replaceState clears location.search (#959)', () => {
    expect(typeof signalCairnsFlag.configure).toBe('function');
    const cleanupConfigure = signalCairnsFlag.configure?.({
      location: { search: '?flags=signal-cairns&cairn=beacon.0000' } as Location,
    } as never);
    // Applying with no spec cleans up initialSearch without throwing.
    const cleanup = signalCairnsFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
    cleanupConfigure?.();
  });

  it('wraps boot.workers in configure() to transfer a signal-cairns MessagePort only to the render worker (#1868)', () => {
    const renderPost = vi.fn();
    const simPost = vi.fn();
    const boot: AppOptions = {
      canvas: {} as HTMLCanvasElement,
      message: {} as HTMLElement,
      location: { search: '?flags=signal-cairns' } as Location,
      workers: (kind) =>
        ({
          postMessage: kind === 'render' ? renderPost : simPost,
        }) as unknown as Worker,
    };

    const stopConfigure = signalCairnsFlag.configure?.(boot);
    expect(typeof stopConfigure).toBe('function');

    boot.workers?.('sim', 0);
    expect(simPost).not.toHaveBeenCalled();

    boot.workers?.('render', 0);
    expect(renderPost).toHaveBeenCalledTimes(1);
    const [msg, transfer] = renderPost.mock.calls[0] as [unknown, Transferable[]];
    expect(isSignalCairnsPortMessage(msg)).toBe(true);
    expect(transfer).toHaveLength(1);
    if (isSignalCairnsPortMessage(msg)) {
      expect(transfer[0]).toBe(msg.port);
      msg.port.close();
    }

    stopConfigure?.();
  });
});
