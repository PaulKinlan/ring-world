import { isCleanViewActive } from '../../keyboard-guards.ts';
import { projectSidekick, type SidekickPanelInput } from './model.ts';
import { panelCss } from './style.ts';

export type { SidekickPanelInput } from './model.ts';

export interface SidekickPanelOptions {
  /** Existing right-hand play column and its launcher, supplied by the flag integration. */
  rail: HTMLElement;
  opener: HTMLButtonElement;
  initial: SidekickPanelInput;
  onRecall(): void;
  onUndo(taskId: string): void;
  onHandoffChange(enabled: boolean): void;
}

/** The sidekick flag owner mounts one panel per rail. No worker, persistence or network access. */
export function mountSidekickPanel(options: SidekickPanelOptions) {
  const { rail, opener } = options;
  const doc = rail.ownerDocument;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const id = `sidekick-${crypto.randomUUID()}`;
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
    const node = doc.createElement(tag);
    node.textContent = text;
    return node;
  }
  function action(text: string, run: () => void) {
    const button = el('button', text);
    button.type = 'button';
    button.addEventListener('click', run, { signal });
    return button;
  }
  const panel = el('dialog');
  panel.className = 'aw-sidekick';
  panel.id = id;
  const title = el('h2', 'Sidekick');
  title.id = `${id}-title`;
  panel.setAttribute('aria-labelledby', title.id);
  const close = action('Close', () => panel.close());
  close.autofocus = true;
  const header = el('header');
  header.append(title, close);
  const summary = el('div');
  summary.setAttribute('role', 'status');
  const status = el('p');
  const current = el('strong');
  const message = el('p');
  summary.append(status, current, message);
  let model = projectSidekick(options.initial);
  const actions = el('div');
  actions.className = 'aw-sidekick-actions';
  const recall = action('Recall', () => options.onRecall());
  const undo = action('Undo', () => {
    if (model.undo) options.onUndo(model.undo.id);
  });
  actions.append(recall, undo);
  const queueTitle = el('h3');
  const queue = el('ol');
  const reply = el('p');
  reply.dir = 'auto';
  const toggle = el('input');
  toggle.type = 'checkbox';
  toggle.setAttribute('role', 'switch');
  toggle.id = `${id}-handoff`;
  const label = el('label', "Keep working while I'm gone");
  label.htmlFor = toggle.id;
  label.prepend(toggle);
  const hint = el('p');
  hint.id = `${id}-hint`;
  toggle.setAttribute('aria-describedby', hint.id);
  toggle.addEventListener(
    'change',
    () => {
      // Request a change, but only display the preference confirmed by the owner.
      const requested = toggle.checked;
      toggle.checked = model.enabled;
      if (model.available) options.onHandoffChange(requested);
    },
    { signal },
  );
  panel.append(
    header,
    summary,
    actions,
    queueTitle,
    queue,
    el('h3', 'Last reply'),
    reply,
    label,
    hint,
  );
  const style = el('style', panelCss);
  rail.append(style, panel);

  function text(target: HTMLElement, value: string) {
    if (target.textContent !== value) target.textContent = value;
  }
  function update(input: SidekickPanelInput) {
    const next = projectSidekick(input);
    text(status, next.status);
    text(current, next.current);
    text(message, next.message);
    text(reply, next.lastReply || 'No reply yet');
    text(queueTitle, next.queue.length ? `Up next (${next.queue.length})` : 'Nothing queued');
    if (
      queue.children.length !== next.queue.length ||
      next.queue.some((job, i) => job !== model.queue[i])
    ) {
      queue.replaceChildren(...next.queue.map((job) => el('li', job)));
    }
    if (
      (!next.undo && doc.activeElement === undo) ||
      (!next.available && doc.activeElement === toggle)
    )
      recall.focus();
    undo.disabled = !next.undo;
    text(undo, next.undo ? `Undo: ${next.undo.label}` : 'Undo');
    toggle.disabled = !next.available;
    toggle.checked = next.enabled;
    text(
      hint,
      next.available
        ? 'Share this job queue and nearby edits with the server to continue after leaving.'
        : 'Requires a supported owner session. No work is sent to the server.',
    );
    model = next;
  }
  update(options.initial);
  const previousControls = opener.getAttribute('aria-controls');
  const previousExpanded = opener.getAttribute('aria-expanded');
  opener.setAttribute('aria-controls', id);
  opener.setAttribute('aria-expanded', 'false');
  function open() {
    if (signal.aborted || panel.open || isCleanViewActive(doc)) return;
    panel.show();
    opener.setAttribute('aria-expanded', 'true');
  }
  opener.addEventListener('click', () => (panel.open ? panel.close() : open()), { signal });
  panel.addEventListener(
    'close',
    () => {
      if (!panel.open) opener.setAttribute('aria-expanded', 'false');
    },
    { signal },
  );
  panel.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.stopPropagation();
        e.preventDefault();
        panel.close();
      }
    },
    { signal },
  );
  return {
    open,
    close: () => panel.close(),
    update,
    dispose() {
      if (signal.aborted) return;
      lifetime.abort();
      panel.close();
      panel.remove();
      style.remove();
      for (const [name, value] of [
        ['aria-controls', previousControls],
        ['aria-expanded', previousExpanded],
      ] as const) {
        if (value === null) opener.removeAttribute(name);
        else opener.setAttribute(name, value);
      }
    },
  };
}
