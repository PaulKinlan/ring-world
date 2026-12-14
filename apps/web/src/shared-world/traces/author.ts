// Expedition traces (#5986): the author panel. The player picks 2-6 of their own shared cairns
// in walking order and a destination, previews exactly what others will see, confirms, and
// watches the publish move from pending to saved (or failed). They can remove their traces.
import type { RingPos } from '@arcward/core';
import type { TraceOutboxEntry } from './client.ts';
import {
  type BuildTraceDraftResult,
  formatTraceLength,
  previewTrace,
  TRACE_ISSUE_TEXT,
  TRACE_MAX_ACTIVE_PER_AUTHOR,
  TRACE_MAX_MARKERS,
  TRACE_OBJECTIVE_KINDS,
  TRACE_OBJECTIVE_LABELS,
  TRACE_RETENTION_DAYS,
  type TraceCairnCandidate,
  type TraceDraft,
  type TraceObjective,
  type TraceObjectiveKind,
  type TraceRecord,
  traceDistanceM,
} from './model.ts';
import { makeButton, makeText, mountDialogShell } from './style.ts';

interface TraceAuthorState {
  readonly cairns: readonly TraceCairnCandidate[];
  readonly outbox: readonly TraceOutboxEntry[];
  readonly myTraces: readonly TraceRecord[];
  readonly circumferenceM: number;
  readonly nowMs: number;
}

interface TraceAuthorHandlers {
  readPos(): RingPos | null;
  buildDraft(markerIds: readonly string[], objective: TraceObjective): BuildTraceDraftResult;
  onPublish(draft: TraceDraft): void;
  onRemove(traceId: string): void;
  onRetry(): void;
  onClearEntry(traceId: string): void;
  onClose(): void;
}

interface TraceAuthorView {
  open(state: TraceAuthorState): void;
  update(state: TraceAuthorState): void;
  say(text: string): void;
  close(): void;
  isOpen(): boolean;
  remove(): void;
}

const CODE_TEXT: Readonly<Record<string, string>> = {
  offline: 'Offline. It will be sent when you reconnect.',
  in_flight: 'Sending now.',
  bad_response: 'The server did not confirm it yet. It will be retried.',
  rate_limited: 'Too many changes for now. It will be retried.',
  not_author: 'Only cairns you placed in this shared world can be used.',
  marker_missing: 'One of those cairns is not in the shared world.',
  author_cap: `You already have ${TRACE_MAX_ACTIVE_PER_AUTHOR} traces in this world. Remove one first.`,
  region_cap: 'This area already holds as many traces as it can.',
  conflict: 'That trace clashed with another. Please try again.',
  invalid_input: 'The trace is outside the allowed bounds.',
  outbox_full: 'Too many traces are waiting to send. Try again once they finish.',
  not_shared: 'Traces work only in shared worlds.',
  wrong_ring: 'That trace belongs to another world.',
};

/** Plain words for an outbox entry's state; a pending or failed entry never says "shared". */
export function describeOutboxEntry(entry: TraceOutboxEntry): string {
  if (entry.state === 'saved')
    return `Shared. Others can find it for ${TRACE_RETENTION_DAYS} days.`;
  const why = (entry.code && CODE_TEXT[entry.code]) || '';
  if (entry.state === 'pending') return `Not shared yet: waiting to send. ${why}`.trim();
  return `Not shared. ${why || 'The server refused it.'}`;
}

export function traceErrorText(code: string): string {
  return CODE_TEXT[code] ?? 'Something went wrong. Please try again.';
}

export function mountTraceAuthor(doc: Document, handlers: TraceAuthorHandlers): TraceAuthorView {
  const shell = mountDialogShell(doc, 'aw-traces-author', () => handlers.onClose());
  let state: TraceAuthorState | null = null;
  let selected: string[] = [];
  let kind: TraceObjectiveKind = 'overlook';
  let objectivePos: RingPos | null = null;
  let preview: TraceDraft | null = null;

  const objective = (): TraceObjective | null =>
    objectivePos ? { kind, pos: objectivePos } : null;

  const renderOutbox = (s: TraceAuthorState): HTMLElement | null => {
    if (s.outbox.length === 0 && s.myTraces.length === 0) return null;
    const box = doc.createElement('div');
    if (s.outbox.length > 0) {
      box.append(makeText(doc, 'h3', 'Sending'));
      const list = doc.createElement('ul');
      for (const e of s.outbox) {
        const li = makeText(doc, 'li', describeOutboxEntry(e));
        li.dataset.state = e.state;
        if (e.state === 'pending') {
          const retry = makeButton(doc, 'Retry now', 'retry');
          retry.addEventListener('click', () => handlers.onRetry());
          li.append(' ', retry);
        } else {
          const clear = makeButton(doc, 'Clear', 'clear');
          clear.setAttribute('aria-label', 'Clear this message');
          clear.addEventListener('click', () => handlers.onClearEntry(e.traceId));
          li.append(' ', clear);
        }
        list.append(li);
      }
      box.append(list);
    }
    if (s.myTraces.length > 0) {
      box.append(makeText(doc, 'h3', 'Your traces here'));
      const list = doc.createElement('ul');
      for (const t of s.myTraces) {
        const days = Math.max(0, Math.ceil((t.expiresAt - s.nowMs) / 86_400_000));
        const li = makeText(
          doc,
          'li',
          `To ${TRACE_OBJECTIVE_LABELS[t.objective.kind]} · ${t.markers.length} cairns · fades in ${days} days`,
        );
        const remove = makeButton(doc, 'Remove', 'remove');
        remove.setAttribute('aria-label', `Remove trace to ${t.objective.kind}`);
        remove.addEventListener('click', () => handlers.onRemove(t.traceId));
        li.append(' ', remove);
        list.append(li);
      }
      box.append(list);
    }
    return box;
  };

  const renderPreview = (s: TraceAuthorState, draft: TraceDraft): void => {
    const p = previewTrace(draft);
    shell.body.append(makeText(doc, 'p', 'This is exactly what other explorers will see:'));
    const list = doc.createElement('ul');
    for (const line of p.lines) list.append(makeText(doc, 'li', line));
    const row = doc.createElement('div');
    row.className = 'aw-traces-row';
    const confirm = makeButton(doc, 'Publish trace', 'publish');
    confirm.addEventListener('click', () => {
      preview = null;
      selected = [];
      objectivePos = null;
      handlers.onPublish(draft);
    });
    const back = makeButton(doc, 'Back', 'back');
    back.addEventListener('click', () => {
      preview = null;
      render(s);
    });
    row.append(confirm, back);
    shell.body.append(list, row);
  };

  const renderCompose = (s: TraceAuthorState): void => {
    const pos = handlers.readPos();
    const byId = new Map(s.cairns.map((c) => [c.id, c]));
    selected = selected.filter((id) => byId.has(id));
    shell.body.append(
      makeText(
        doc,
        'p',
        `Choose 2 to ${TRACE_MAX_MARKERS} of your cairns in walking order, then a destination.`,
        'aw-traces-muted',
      ),
    );
    if (s.cairns.length === 0) {
      shell.body.append(makeText(doc, 'p', 'Place cairns in this shared world first.'));
    }
    const chosen = doc.createElement('ol');
    chosen.setAttribute('aria-label', 'Cairns in this trace');
    selected.forEach((id, i) => {
      const li = makeText(doc, 'li', `Cairn ${i + 1}`);
      const drop = makeButton(doc, 'Take out', 'unpick');
      drop.setAttribute('aria-label', `Take cairn ${i + 1} out of the trace`);
      drop.addEventListener('click', () => {
        selected = selected.filter((x) => x !== id);
        render(s);
      });
      li.append(' ', drop);
      chosen.append(li);
    });
    const avail = doc.createElement('ul');
    avail.setAttribute('aria-label', 'Your cairns');
    for (const c of s.cairns) {
      if (selected.includes(c.id)) continue;
      const away = pos
        ? ` · ${formatTraceLength(traceDistanceM(pos, c.pos, s.circumferenceM))} away`
        : '';
      const li = makeText(doc, 'li', `${c.kind === 'beacon' ? 'Beacon' : 'Trail cairn'}${away}`);
      const add = makeButton(doc, 'Add', 'pick');
      add.disabled = selected.length >= TRACE_MAX_MARKERS;
      add.setAttribute(
        'aria-label',
        `Add this ${c.kind} cairn${away} as stop ${selected.length + 1}`,
      );
      add.addEventListener('click', () => {
        if (selected.length < TRACE_MAX_MARKERS) selected = [...selected, c.id];
        render(s);
      });
      li.append(' ', add);
      avail.append(li);
    }
    const kindLabel = doc.createElement('label');
    const select = doc.createElement('select');
    for (const k of TRACE_OBJECTIVE_KINDS) {
      const opt = makeText(doc, 'option', TRACE_OBJECTIVE_LABELS[k]);
      opt.value = k;
      opt.selected = k === kind;
      select.append(opt);
    }
    select.addEventListener('change', () => {
      kind = TRACE_OBJECTIVE_KINDS.find((k) => k === select.value) ?? 'overlook';
    });
    kindLabel.append(makeText(doc, 'span', 'Destination'), select);
    const here = makeButton(
      doc,
      objectivePos ? 'Move destination to where I stand' : 'Set destination where I stand',
      'here',
    );
    here.addEventListener('click', () => {
      const p = handlers.readPos();
      if (p) objectivePos = { ts0: p.ts0, s: p.s, u: p.u, h: p.h };
      render(s);
    });
    const obj = objective();
    const result = obj ? handlers.buildDraft(selected, obj) : null;
    const issues = !obj
      ? 'Stand at the destination and set it.'
      : result && !result.ok
        ? result.issues.map((i) => TRACE_ISSUE_TEXT[i]).join(' ')
        : '';
    const row = doc.createElement('div');
    row.className = 'aw-traces-row';
    const previewBtn = makeButton(doc, 'Preview', 'preview');
    previewBtn.disabled = !result?.ok;
    previewBtn.addEventListener('click', () => {
      if (result?.ok) {
        preview = result.draft;
        render(s);
      }
    });
    const close = makeButton(doc, 'Close', 'close');
    close.addEventListener('click', () => handlers.onClose());
    row.append(previewBtn, close);
    shell.body.append(chosen, avail, kindLabel, here);
    if (issues) shell.body.append(makeText(doc, 'p', issues, 'aw-traces-muted'));
    shell.body.append(row);
  };

  const render = (s: TraceAuthorState): void => {
    state = s;
    shell.body.replaceChildren();
    if (preview) renderPreview(s, preview);
    else renderCompose(s);
    const outbox = renderOutbox(s);
    if (outbox) shell.body.append(outbox);
  };

  return {
    open(s) {
      render(s);
      shell.open('Leave a trace');
    },
    update(s) {
      if (!shell.isOpen()) {
        state = s;
        return;
      }
      const focused = doc.activeElement;
      const action = focused instanceof HTMLElement ? focused.dataset.action : undefined;
      render(s);
      if (action) {
        const again = shell.body.querySelector<HTMLElement>(`[data-action="${action}"]`);
        again?.focus({ preventScroll: true });
      }
    },
    say(text) {
      shell.status.textContent = text;
    },
    close() {
      preview = null;
      shell.close();
    },
    isOpen: () => shell.isOpen() && state !== null,
    remove: () => shell.remove(),
  };
}
