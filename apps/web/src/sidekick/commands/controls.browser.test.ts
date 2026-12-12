import { expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mountSidekickWhistle } from './controls.ts';
import { mountSidekickCommands } from './index.ts';

it('installs only behind the flag and sends straight to the sim without a model', () => {
  const root = document.createElement('div');
  const send = vi.fn();
  const options = {
    root,
    ownerId: 'pilot',
    sidekick: 'pilot:1',
    send,
    nextCommandId: () => 'owner-input',
    lastEditTaskId: () => undefined,
  };
  expect(mountSidekickCommands({ ...options, flags: [] })).toBeNull();
  expect(root.childElementCount).toBe(0);
  expect(shortcut(document)).toBe(true);
  const commands = mountSidekickCommands({ ...options, flags: ['sidekick'] });
  try {
    expect(commands?.handle('undo that')).toBe(true);
    expect(send).not.toHaveBeenCalled();
    shortcut(document);
    expect(send).toHaveBeenCalledExactlyOnceWith({
      v: 1,
      type: 'sidekickRecall',
      ownerId: 'pilot',
      sidekick: 'pilot:1',
      commandId: 'owner-input',
    });
  } finally {
    commands?.dispose();
  }
});

function shortcut(target: EventTarget, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key: 'End',
    altKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  return target.dispatchEvent(event);
}

it('recalls once per shortcut or native activation and tears down both routes', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const recall = vi.fn();
  const dispose = mountSidekickWhistle(host, recall);
  try {
    const button = host.querySelector('button');
    if (!button) throw new Error('whistle missing');
    expect(button.type).toBe('button');
    expect(button.textContent).toContain('Recall');
    expect(shortcut(document)).toBe(false);
    expect(recall).toHaveBeenCalledTimes(1);
    await userEvent.click(button);
    button.focus();
    await userEvent.keyboard('{Enter} ');
    expect(recall).toHaveBeenCalledTimes(4);
    dispose();
    button.click();
    expect(host.childElementCount).toBe(0);
    expect(shortcut(document)).toBe(true);
    const remove = mountSidekickWhistle(host, recall);
    try {
      shortcut(document);
      expect(recall).toHaveBeenCalledTimes(5);
    } finally {
      remove();
    }
  } finally {
    dispose();
    host.remove();
  }
});

it('leaves editing, modals, clean view, IME, held keys and other shortcuts alone', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const recall = vi.fn();
  const dispose = mountSidekickWhistle(host, recall);
  try {
    for (const options of [
      { repeat: true },
      { isComposing: true },
      { key: 'Home' },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: false },
      { altKey: false },
    ])
      expect(shortcut(document, options)).toBe(true);
    host.addEventListener('keydown', (event) => event.preventDefault(), { once: true });
    shortcut(host);
    const input = document.createElement('input');
    host.append(input);
    expect(shortcut(input)).toBe(true);
    const dialog = document.createElement('dialog');
    host.append(dialog);
    dialog.showModal();
    expect(shortcut(document)).toBe(true);
    dialog.close();
    document.body.classList.add('aw-clean');
    expect(shortcut(document)).toBe(true);
    expect(recall).not.toHaveBeenCalled();
  } finally {
    document.body.classList.remove('aw-clean');
    dispose();
    host.remove();
  }
});
