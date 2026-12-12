import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  localizeShortcutLabel,
} from '../../keyboard-guards.ts';

const shortcut = 'Alt+Shift+End';

/** Mounted by the flag-only sidekick session, independently of any model or mic. */
export function mountSidekickWhistle(host: HTMLElement, recall: () => void): () => void {
  const doc = host.ownerDocument;
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = `Recall sidekick · ${localizeShortcutLabel(shortcut)}`;
  button.setAttribute('aria-keyshortcuts', shortcut);
  button.style.minBlockSize = '44px';
  const controller = new AbortController();
  const { signal } = controller;
  button.addEventListener('click', recall, { signal });
  doc.addEventListener(
    'keydown',
    (event) => {
      if (
        event.key !== 'End' ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        isEditableKeyTarget(event, doc) ||
        hasOpenModalDialog(doc) ||
        isCleanViewActive(doc)
      )
        return;
      event.preventDefault();
      recall();
    },
    { signal },
  );
  host.append(button);
  return () => {
    controller.abort();
    button.remove();
  };
}
