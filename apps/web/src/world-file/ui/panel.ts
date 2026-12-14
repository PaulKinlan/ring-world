// "Your world" in Options (`?flags=world-file`): save everything to a file, load a file.
// Plain DOM, text only (`textContent`, never markup: a file's contents are someone else's
// input). The question and the report are a modal <dialog>, so they need no z-index.
import {
  createGameSaveRegistry,
  type RestoreMode,
  type SaveDefinition,
  type SaveRegistry,
} from '../../save-registry/index.ts';
import {
  exportWorld,
  type ImportReport,
  importWorld,
  readWorldFile,
  type WorldFileContents,
  WorldFileError,
  WorldRecoveryError,
} from '../format/index.ts';
import {
  chooseSaveTarget,
  chooseWorldFile,
  type FileEnv,
  formatBytes,
  worldFileName,
} from './files.ts';
import { applyForeignPlan, planForeignMarks } from './foreign.ts';
import { freezeStorageWrites } from './freeze.ts';

export const WORLD_FILE_SECTION_ID = 'aw-world-file';
export const WORLD_FILE_DIALOG_ID = 'aw-world-file-dialog';
export const WORLD_FILE_STYLE_ID = 'aw-world-file-style';

export const WORLD_FILE_CSS = `
#${WORLD_FILE_SECTION_ID} [data-world-file-status] { min-height: 1.3em; }
#${WORLD_FILE_SECTION_ID} [data-world-file-status][data-tone="bad"] { color: #ffb4a8; }
#${WORLD_FILE_SECTION_ID} [data-world-file-status][data-tone="good"] { color: #a7f3c0; }
#${WORLD_FILE_DIALOG_ID} {
  box-sizing: border-box;
  width: min(34em, calc(100vw - 24px));
  max-height: calc(100dvh - 24px);
  overflow: auto;
  padding: 1.1em 1.2em;
  border-radius: 12px;
  border: 1px solid rgba(148, 163, 184, 0.4);
  background: #0f1624;
  color: #f1f5f9;
  font: 15px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
}
#${WORLD_FILE_DIALOG_ID} label, #${WORLD_FILE_DIALOG_ID} span, #${WORLD_FILE_DIALOG_ID} strong {
  white-space: normal;
  min-width: 0;
  overflow-wrap: anywhere;
}
#${WORLD_FILE_DIALOG_ID}::backdrop { background: rgba(4, 8, 16, 0.6); }
#${WORLD_FILE_DIALOG_ID} h2 { margin: 0 0 0.5em; font-size: 1.15em; }
#${WORLD_FILE_DIALOG_ID} p { margin: 0 0 0.7em; }
#${WORLD_FILE_DIALOG_ID} ul { margin: 0 0 0.8em; padding-left: 1.2em; color: #cbd5e1; font-size: 0.92em; }
#${WORLD_FILE_DIALOG_ID} fieldset { margin: 0 0 0.8em; padding: 0; border: 0; display: grid; gap: 0.5em; }
#${WORLD_FILE_DIALOG_ID} legend { padding: 0; margin-bottom: 0.4em; font-weight: 600; }
#${WORLD_FILE_DIALOG_ID} label.aw-wf-choice {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.15em 0.6em;
  padding: 0.6em 0.7em;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  cursor: pointer;
}
#${WORLD_FILE_DIALOG_ID} label.aw-wf-choice:has(input:checked) { border-color: #93e5ff; background: #142033; }
#${WORLD_FILE_DIALOG_ID} label.aw-wf-choice span.aw-wf-what { grid-column: 2; font-size: 0.88em; color: #cbd5e1; }
#${WORLD_FILE_DIALOG_ID} label.aw-wf-own { display: flex; gap: 0.6em; align-items: flex-start; margin-bottom: 0.9em; font-size: 0.92em; }
#${WORLD_FILE_DIALOG_ID} .aw-wf-warn { color: #ffd58a; }
#${WORLD_FILE_DIALOG_ID} .aw-wf-bad { color: #ffb4a8; }
#${WORLD_FILE_DIALOG_ID} .aw-wf-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.5em; }
#${WORLD_FILE_DIALOG_ID} button {
  font: inherit;
  font-weight: 600;
  min-height: 40px;
  padding: 0.4em 0.95em;
  border-radius: 8px;
  cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.4);
  background: transparent;
  color: #f1f5f9;
}
#${WORLD_FILE_DIALOG_ID} button[data-primary] { border-color: #8fc1ff; background: #8fc1ff; color: #0b1320; }
#${WORLD_FILE_DIALOG_ID} button[data-danger] { border-color: #ffb4a8; background: #ffb4a8; color: #2a0d08; }
#${WORLD_FILE_DIALOG_ID} button:focus-visible,
#${WORLD_FILE_DIALOG_ID} input:focus-visible { outline: 2px solid #ffd58a; outline-offset: 2px; }
html.aw-clean #${WORLD_FILE_DIALOG_ID},
body.aw-clean #${WORLD_FILE_DIALOG_ID},
.aw-clean #${WORLD_FILE_DIALOG_ID} { display: none; }
`;

export interface WorldFilePanelOptions extends FileEnv {
  /** The element the section is appended to: the grid inside the Options dialog. */
  readonly host: HTMLElement;
  /** Default: the game's stores. */
  readonly registry?: SaveRegistry;
  /** Game build for the file header. */
  readonly build?: string;
  /** Reloads the page after a load. Default: `location.reload()`. */
  readonly reload?: () => void;
  /**
   * Called once a file has been loaded: stops the running game writing its old world back
   * before the reload. Default: `freezeStorageWrites`.
   */
  readonly freeze?: () => void;
  /** Clock. */
  readonly now?: () => Date;
  /** Where the list of other people's text is kept. Default: localStorage. */
  readonly marksStorage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export interface WorldFilePanel {
  readonly section: HTMLElement;
  /** Removes the section, the dialog and the style. */
  stop(): void;
}

const notSettings = (save: { kind: string }): boolean => save.kind !== 'settings';

/** What a refusal or failure says to the player. */
export function worldFileProblemText(e: unknown): string {
  if (e instanceof WorldFileError) return e.message;
  return 'Something went wrong. Nothing was changed.';
}

/** "11 December 2026, 14:05", or nothing when the file's date cannot be read. */
function whenText(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short' }).format(d);
  } catch {
    return d.toISOString();
  }
}

export function mountWorldFilePanel(options: WorldFilePanelOptions): WorldFilePanel {
  const doc = options.doc ?? options.host.ownerDocument;
  const win = options.win ?? doc.defaultView ?? undefined;
  const fileEnv: FileEnv = { doc, win: win ?? undefined };
  const registry = options.registry ?? createGameSaveRegistry();
  const reload = options.reload ?? (() => win?.location.reload());
  const now = options.now ?? (() => new Date());
  const freeze =
    options.freeze ??
    (() => void (win ? freezeStorageWrites(win as Window & typeof globalThis) : undefined));
  let loaded = false;
  let busy = false;
  let stopped = false;

  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: { class?: string; text?: string; attrs?: Record<string, string> } = {},
    ...children: Node[]
  ): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (props.class) node.className = props.class;
    if (props.text !== undefined) node.textContent = props.text;
    for (const [k, v] of Object.entries(props.attrs ?? {})) node.setAttribute(k, v);
    node.append(...children);
    return node;
  };

  let style = doc.getElementById(WORLD_FILE_STYLE_ID);
  if (!style) {
    style = el('style', { text: WORLD_FILE_CSS });
    style.id = WORLD_FILE_STYLE_ID;
    doc.head.append(style);
  }

  // The section inside Options. It borrows the Options panel's own classes for its look.
  const saveBtn = el('button', {
    class: 'aw-opt-btn',
    text: 'Save my world to a file',
    attrs: { type: 'button', 'data-world-file': 'save' },
  });
  const loadBtn = el('button', {
    class: 'aw-opt-btn',
    text: 'Load a world file',
    attrs: { type: 'button', 'data-world-file': 'load' },
  });
  const status = el('p', {
    class: 'aw-opt-hint',
    attrs: { 'data-world-file-status': '', role: 'status', 'aria-live': 'polite' },
  });
  const section = el(
    'section',
    { class: 'aw-opt-section aw-opt-section-wide', attrs: { 'data-opt-section': 'world-file' } },
    el('h3', { class: 'aw-opt-section-title', text: 'Your world' }),
    el('p', {
      class: 'aw-opt-hint',
      text: 'Everything you have dug, built, placed and found is kept in this browser. A file is a copy you can keep, move to another computer or give to a friend.',
    }),
    el(
      'div',
      { class: 'aw-opt-row', attrs: { 'data-opt-row': 'world-file' } },
      el('div', { class: 'aw-opt-group' }, saveBtn, loadBtn),
    ),
    status,
  );
  section.id = WORLD_FILE_SECTION_ID;
  options.host.append(section);

  const say = (text: string, tone: 'plain' | 'good' | 'bad' = 'plain'): void => {
    status.textContent = text;
    status.dataset.tone = tone;
  };
  let recovery: WorldRecoveryError | undefined;
  const setBusy = (on: boolean): void => {
    busy = on;
    saveBtn.disabled = on || !!recovery;
    loadBtn.disabled = on;
  };

  let reloaded = false;
  const finish = (): void => {
    if (!loaded || reloaded || stopped) return;
    reloaded = true;
    reload();
  };

  const dialog = el('dialog', { attrs: { 'aria-labelledby': `${WORLD_FILE_DIALOG_ID}-title` } });
  dialog.id = WORLD_FILE_DIALOG_ID;
  // Inside the Options dialog when there is one, so it stays above it and inside its focus.
  (options.host.closest('dialog') ?? doc.body).append(dialog);
  const closeDialog = (): void => {
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
  };
  const show = (title: string, ...body: Node[]): void => {
    const heading = el('h2', { text: title });
    heading.id = `${WORLD_FILE_DIALOG_ID}-title`;
    dialog.replaceChildren(heading, ...body);
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
  };
  const button = (
    text: string,
    kind: 'plain' | 'primary' | 'danger',
    action: string,
    onClick: () => void,
  ) => {
    const b = el('button', { text, attrs: { type: 'button', 'data-world-file': action } });
    if (kind === 'primary') b.dataset.primary = '';
    if (kind === 'danger') b.dataset.danger = '';
    b.addEventListener('click', onClick);
    return b;
  };
  const actions = (...buttons: HTMLElement[]) => el('div', { class: 'aw-wf-actions' }, ...buttons);

  async function onSave(): Promise<void> {
    if (busy || stopped) return;
    setBusy(true);
    try {
      const target = await chooseSaveTarget(worldFileName(now()), fileEnv);
      if (!target) {
        say('');
        return;
      }
      say('Saving your world…');
      const stream = exportWorld({
        registry,
        build: options.build,
        now,
        onProgress: (p) => say(`Saving your world… ${p.index} of ${p.total}`),
      });
      const bytes = await target.write(stream);
      say(`Saved to ${target.name} (${formatBytes(bytes)}).`, 'good');
    } catch (e) {
      say(`Your world was not saved. ${worldFileProblemText(e)}`, 'bad');
    } finally {
      setBusy(false);
    }
  }

  function describeContents(contents: WorldFileContents): HTMLElement {
    const list = el('ul');
    const known: { save: SaveDefinition; count: number }[] = [];
    for (const s of contents.sections) {
      const save = registry.getSave(s.name);
      if (
        save &&
        s.records.length > 0 &&
        registry.listSaves({ exportedOnly: true }).includes(save)
      ) {
        known.push({ save, count: s.records.length });
      }
    }
    for (const { save, count } of known.slice(0, 10)) {
      list.append(el('li', { text: save.perRing ? `${save.holds} (${count})` : save.holds }));
    }
    if (known.length > 10)
      list.append(el('li', { text: `and ${known.length - 10} more kinds of thing` }));
    if (known.length === 0)
      list.append(el('li', { text: 'Nothing this version of the game can use.' }));
    return list;
  }

  function askHow(file: File, contents: WorldFileContents): void {
    const when = whenText(contents.header.savedAt);
    const ringOnly = contents.header.rings !== undefined;
    const choice = (value: RestoreMode, title: string, what: string, checked: boolean) => {
      const input = el('input', { attrs: { type: 'radio', name: 'aw-world-file-mode', value } });
      input.checked = checked;
      return {
        input,
        label: el(
          'label',
          { class: 'aw-wf-choice' },
          input,
          el('strong', { text: title }),
          el('span', { class: 'aw-wf-what', text: what }),
        ),
      };
    };
    const merge = choice(
      'merge',
      'Add it to my world',
      'Keeps everything you have. Adds missing saves. If both worlds have a collection such as atlas bookmarks, yours stays intact. Your settings stay as they are.',
      true,
    );
    const replace = choice(
      'replace',
      'Replace my world with it',
      'Removes what you have now and uses the file instead, settings included.',
      false,
    );
    const own = el('input', { attrs: { type: 'checkbox', 'data-world-file': 'own' } });
    const proceed = button('Add to my world', 'primary', 'proceed', () => {
      if (replace.input.checked && !ringOnly) confirmReplace(file, contents, own.checked);
      else void load(file, contents, 'merge', own.checked);
    });
    const sync = (): void => {
      proceed.textContent = replace.input.checked ? 'Replace my world…' : 'Add to my world';
    };
    merge.input.addEventListener('change', sync);
    replace.input.addEventListener('change', sync);
    show(
      'Load this world file?',
      el('p', { text: `${file.name}${when ? `, saved ${when}` : ''}. It holds:` }),
      describeContents(contents),
      ringOnly
        ? el('p', {
            text: 'This file holds only some rings, so it is added to your world. Nothing of yours is removed.',
          })
        : el(
            'fieldset',
            {},
            el('legend', { text: 'What should happen to what you have now?' }),
            merge.label,
            replace.label,
          ),
      el(
        'label',
        { class: 'aw-wf-own' },
        own,
        el('span', {
          text: 'This is my own file. (Leave this off for a file from someone else: their notes and names are then kept apart as another person’s words.)',
        }),
      ),
      actions(
        button('Cancel', 'plain', 'cancel', () => {
          closeDialog();
          say('');
        }),
        proceed,
      ),
    );
  }

  function confirmReplace(file: File, contents: WorldFileContents, own: boolean): void {
    show(
      'Replace your world?',
      el('p', {
        class: 'aw-wf-warn',
        text: 'Everything you have dug, built, placed and found in this browser will be removed and replaced by what is in the file. This cannot be undone.',
      }),
      el('p', {
        text: 'To keep a copy of what you have now, go back and save your world to a file first.',
      }),
      actions(
        button('Go back', 'plain', 'back', () => askHow(file, contents)),
        button(
          'Yes, replace my world',
          'danger',
          'confirm-replace',
          () => void load(file, contents, 'replace', own),
        ),
      ),
    );
  }

  async function load(
    file: File,
    contents: WorldFileContents,
    mode: RestoreMode,
    own: boolean,
  ): Promise<void> {
    const include = mode === 'merge' ? notSettings : undefined;
    show('Loading…', el('p', { text: 'Checking the file, then writing it. Keep this page open.' }));
    try {
      const plan = await planForeignMarks(contents, registry, mode, include);
      const report = await importWorld(file.stream(), { mode, registry, include });
      applyForeignPlan(plan, {
        foreign: !own,
        now: now().getTime(),
        storage: options.marksStorage,
      });
      // From here the page only waits to reload.
      loaded = true;
      freeze();
      setBusy(true);
      showReport(report, own, plan.add.length);
    } catch (e) {
      if (e instanceof WorldRecoveryError) {
        recovery = e;
        showRecovery(e);
      } else showProblem('The file was not loaded', e);
    }
  }

  function showReport(report: ImportReport, own: boolean, textRecords: number): void {
    const kept = report.sections.reduce((n, s) => n + s.kept, 0);
    const removed = report.sections.reduce((n, s) => n + s.removed, 0);
    const lines = el('ul');
    lines.append(
      el('li', {
        text: `${report.records} saved ${report.records === 1 ? 'item' : 'items'} loaded.`,
      }),
    );
    if (kept > 0)
      lines.append(
        el('li', { text: `${kept} of yours kept, where you and the file both had one.` }),
      );
    if (removed > 0) lines.append(el('li', { text: `${removed} of yours removed.` }));
    if (report.excluded.length > 0)
      lines.append(el('li', { text: 'Your settings were left as they are.' }));
    if (report.skipped.length > 0) {
      lines.append(
        el('li', {
          text: `${report.skipped.length} ${report.skipped.length === 1 ? 'part' : 'parts'} of the file left out: this version of the game does not use them.`,
        }),
      );
    }
    if (!own && textRecords > 0) {
      lines.append(
        el('li', { text: 'Notes and names from the file are marked as another person’s words.' }),
      );
    }
    say('World file loaded. Reloading shows it.', 'good');
    show(
      'World file loaded',
      lines,
      el('p', { text: 'The game now reloads to show it.' }),
      actions(
        button('Reload now', 'primary', 'reload', () => {
          closeDialog();
          finish();
        }),
      ),
    );
  }

  function showRecovery(error: WorldRecoveryError): void {
    setBusy(false);
    loadBtn.textContent = 'Retry recovery';
    say(error.message, 'bad');
    show(
      'Recovery incomplete',
      el('p', { class: 'aw-wf-bad', text: error.message }),
      actions(
        button('Close', 'plain', 'close', closeDialog),
        button('Retry recovery', 'primary', 'retry', () => void onLoad()),
      ),
    );
  }

  function showProblem(title: string, e: unknown): void {
    const text = worldFileProblemText(e);
    say(`${title}. ${text}`, 'bad');
    show(
      title,
      el('p', { class: 'aw-wf-bad', text }),
      el('p', { text: 'Nothing in your world was changed.' }),
      actions(button('Close', 'primary', 'close', closeDialog)),
    );
  }

  async function onLoad(): Promise<void> {
    if (busy || stopped) return;
    setBusy(true);
    try {
      if (recovery) {
        say('Restoring your saves…');
        show('Restoring your saves…');
        const restored = await recovery.retry();
        if (stopped) return;
        if (!restored) return showRecovery(recovery);
        recovery = undefined;
        loadBtn.textContent = 'Load a world file';
        say('Your original saves were restored.', 'good');
        show(
          'Saves restored',
          el('p', { text: 'The file was not loaded.' }),
          actions(button('Close', 'primary', 'close', closeDialog)),
        );
        return;
      }
      const file = await chooseWorldFile(fileEnv);
      if (!file) {
        say('');
        return;
      }
      say('Reading the file…');
      const contents = await readWorldFile(file.stream());
      say('');
      askHow(file, contents);
    } catch (e) {
      showProblem('The file was not loaded', e);
    } finally {
      setBusy(false);
    }
  }

  const onSaveClick = (): void => void onSave();
  const onLoadClick = (): void => void onLoad();
  const onCancel = (): void => {
    // A queued close event from the warning can arrive after recovery reopens the dialog.
    if (dialog.open) return;
    dialog.replaceChildren();
    // Once a file is loaded, leaving the report any way at all (Escape too) reloads.
    finish();
  };
  saveBtn.addEventListener('click', onSaveClick);
  loadBtn.addEventListener('click', onLoadClick);
  dialog.addEventListener('close', onCancel);

  return {
    section,
    stop() {
      stopped = true;
      saveBtn.removeEventListener('click', onSaveClick);
      loadBtn.removeEventListener('click', onLoadClick);
      dialog.removeEventListener('close', onCancel);
      closeDialog();
      dialog.remove();
      section.remove();
      doc.getElementById(WORLD_FILE_STYLE_ID)?.remove();
    },
  };
}
