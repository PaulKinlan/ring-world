// The report panel: a small "Report" button on shared worlds and a modal <dialog> where the
// player picks what to report, why, and adds an optional note (task launch-player-reports).
// Keyboard: the button is in the tab order, the dialog traps focus and Escape closes it.
// Touch: every control is at least 44 px tall. All player-written text is set with textContent.
import {
  REPORT_NOTE_MAX,
  REPORT_REASONS,
  type ReportOutcome,
  type ReportReason,
  type ReportTarget,
} from './model.ts';

interface ReportPanelOptions {
  readonly doc: Document;
  /** Lists what can be reported right now, freshest first. */
  readonly candidates: () => readonly ReportTarget[];
  readonly send: (
    target: ReportTarget,
    reason: ReportReason,
    note: string,
  ) => Promise<ReportOutcome>;
}

export interface ReportPanel {
  /** Opens the dialog, preselecting `target` when given. */
  open(target?: ReportTarget): void;
  readonly trigger: HTMLButtonElement;
  readonly dialog: HTMLDialogElement;
  destroy(): void;
}

const CSS = `.aw-report-trigger{position:fixed;left:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:var(--aw-z-hud-pill, 15);min-height:44px;min-width:44px;padding:0 14px;border-radius:22px;border:1px solid rgba(255,255,255,.35);background:rgba(16,20,28,.72);color:#f2f4f8;font:600 14px/1 system-ui,sans-serif;cursor:pointer;backdrop-filter:blur(6px)}
.aw-report-trigger:focus-visible,.aw-report-dialog :focus-visible{outline:3px solid #8ab4ff;outline-offset:2px}
.aw-report-dialog{max-width:min(30rem,calc(100vw - 24px));border:1px solid #3a4150;border-radius:12px;background:#11151d;color:#eef1f6;font:15px/1.45 system-ui,sans-serif;padding:16px 18px}
.aw-report-dialog::backdrop{background:rgba(0,0,0,.55)}
.aw-report-dialog h2{margin:0 0 8px;font-size:18px}.aw-report-dialog fieldset{border:0;margin:0 0 12px;padding:0}
.aw-report-dialog legend{font-weight:600;margin-bottom:6px}.aw-report-dialog label.aw-report-choice{display:flex;gap:10px;align-items:center;min-height:44px;cursor:pointer}
.aw-report-dialog textarea{width:100%;box-sizing:border-box;min-height:64px;border-radius:8px;border:1px solid #3a4150;background:#0b0e14;color:inherit;font:inherit;padding:8px}
.aw-report-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}.aw-report-actions button{min-height:44px;padding:0 16px;border-radius:8px;border:1px solid #3a4150;background:#1d2330;color:inherit;font:inherit;cursor:pointer}
.aw-report-actions button.aw-report-send{background:#2b4b8a;border-color:#4a6fb8}.aw-report-status{min-height:1.4em;margin:8px 0 0}.aw-report-empty{color:#aab3c2}
@media (prefers-reduced-motion:no-preference){.aw-report-trigger{transition:background .15s}}
html.aw-clean .aw-report-trigger,body.aw-clean .aw-report-trigger,body:has(.aw-ui.aw-clean) .aw-report-trigger,.aw-clean .aw-report-trigger{display:none}`;

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string> = {},
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

const sameTarget = (a: ReportTarget, b: ReportTarget) =>
  a.kind === b.kind && a.ringKey === b.ringKey && a.targetId === b.targetId;

export function mountReportPanel(opts: ReportPanelOptions): ReportPanel {
  const { doc } = opts;
  const style = el(doc, 'style', { 'data-aw': 'player-reports' });
  style.textContent = CSS;
  doc.head.append(style);

  const trigger = el(
    doc,
    'button',
    {
      type: 'button',
      class: 'aw-report-trigger',
      'aria-haspopup': 'dialog',
      'aria-label': 'Report a build, echo stone or name',
    },
    'Report',
  );

  const dialog = el(doc, 'dialog', {
    class: 'aw-report-dialog',
    'aria-labelledby': 'aw-report-title',
  });
  const form = el(doc, 'form', { method: 'dialog' });
  const title = el(doc, 'h2', { id: 'aw-report-title' }, 'Report something');
  const intro = el(doc, 'p', {}, 'Tell the moderators about something another player made here.');
  const whatSet = el(doc, 'fieldset');
  whatSet.append(el(doc, 'legend', {}, 'What are you reporting?'));
  const whatList = el(doc, 'div');
  whatSet.append(whatList);
  const whySet = el(doc, 'fieldset');
  whySet.append(el(doc, 'legend', {}, 'Why?'));
  REPORT_REASONS.forEach((r, i) => {
    const label = el(doc, 'label', { class: 'aw-report-choice' });
    const input = el(doc, 'input', { type: 'radio', name: 'aw-report-reason', value: r.value });
    if (i === 0) input.required = true;
    label.append(input, el(doc, 'span', {}, r.label));
    whySet.append(label);
  });
  const noteLabel = el(
    doc,
    'label',
    { for: 'aw-report-note' },
    `Anything else? (optional, ${REPORT_NOTE_MAX} characters)`,
  );
  const note = el(doc, 'textarea', {
    id: 'aw-report-note',
    maxlength: String(REPORT_NOTE_MAX),
    rows: '2',
  });
  const status = el(doc, 'p', { class: 'aw-report-status', role: 'status', 'aria-live': 'polite' });
  const actions = el(doc, 'div', { class: 'aw-report-actions' });
  const cancel = el(doc, 'button', { type: 'button', value: 'cancel' }, 'Cancel');
  const send = el(doc, 'button', { type: 'submit', class: 'aw-report-send' }, 'Send report');
  actions.append(cancel, send);
  form.append(title, intro, whatSet, whySet, noteLabel, note, status, actions);
  dialog.append(form);
  doc.body.append(trigger, dialog);

  let listed: readonly ReportTarget[] = [];
  let sending = false;

  const renderTargets = (preselect?: ReportTarget) => {
    const fresh = [...opts.candidates()];
    if (preselect && !fresh.some((t) => sameTarget(t, preselect))) fresh.unshift(preselect);
    listed = fresh;
    whatList.replaceChildren();
    if (listed.length === 0) {
      whatList.append(el(doc, 'p', { class: 'aw-report-empty' }, 'Nothing here to report yet.'));
      send.disabled = true;
      return;
    }
    send.disabled = false;
    listed.forEach((t, i) => {
      const label = el(doc, 'label', { class: 'aw-report-choice' });
      const input = el(doc, 'input', { type: 'radio', name: 'aw-report-target', value: String(i) });
      if (i === 0) input.required = true;
      if (preselect ? sameTarget(t, preselect) : i === 0) input.checked = true;
      label.append(input, el(doc, 'span', {}, t.label));
      whatList.append(label);
    });
  };

  const open = (target?: ReportTarget) => {
    status.textContent = '';
    note.value = '';
    for (const r of form.querySelectorAll<HTMLInputElement>('input[name="aw-report-reason"]'))
      r.checked = false;
    renderTargets(target);
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
    const first = form.querySelector<HTMLInputElement>('input[name="aw-report-target"]:checked');
    (first ?? cancel).focus();
  };

  const close = () => {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
    trigger.focus();
  };

  const onSubmit = async (ev: Event) => {
    ev.preventDefault();
    if (sending) return;
    const chosen = form.querySelector<HTMLInputElement>('input[name="aw-report-target"]:checked');
    const reason = form.querySelector<HTMLInputElement>('input[name="aw-report-reason"]:checked');
    const target = chosen ? listed[Number(chosen.value)] : undefined;
    if (!target || !reason) {
      status.textContent = 'Choose what you are reporting and why.';
      return;
    }
    sending = true;
    send.disabled = true;
    status.textContent = 'Sending…';
    const outcome = await opts.send(target, reason.value as ReportReason, note.value);
    sending = false;
    send.disabled = false;
    status.textContent = outcome.message;
    if (outcome.ok) {
      renderTargets();
      send.hidden = true;
      cancel.textContent = 'Close';
      cancel.focus();
    }
  };

  const onTrigger = () => {
    send.hidden = false;
    cancel.textContent = 'Cancel';
    open();
  };
  // Keys typed in the dialog belong to it, not to the game's movement controls.
  const stopKeys = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') ev.stopPropagation();
  };

  trigger.addEventListener('click', onTrigger);
  cancel.addEventListener('click', close);
  form.addEventListener('submit', onSubmit);
  dialog.addEventListener('keydown', stopKeys);
  dialog.addEventListener('keyup', stopKeys);

  return {
    open: (target) => {
      send.hidden = false;
      cancel.textContent = 'Cancel';
      open(target);
    },
    trigger,
    dialog,
    destroy() {
      trigger.removeEventListener('click', onTrigger);
      form.removeEventListener('submit', onSubmit);
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      trigger.remove();
      dialog.remove();
      style.remove();
    },
  };
}
