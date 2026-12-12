import { expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mountSidekickWhistle } from './controls.ts';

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
