import type { BuildJob } from '@arcward/core';

type CardJob = BuildJob & { refinement?: string };
type CardUpdate = Omit<CardJob, 'request'>;

interface JobOptions {
  panel: HTMLDialogElement;
  flags: readonly string[];
  ownerId: string;
  sidekick: string;
  onStop(id: string): void;
  onUndo(id: string): void;
  renderCost?(job: BuildJob): HTMLElement | undefined;
}

const phases = {
  waiting: 'Waiting',
  thinking: 'Thinking',
  building: 'Building',
  checking: 'Checking',
  done: 'Done',
  partial: 'Partial',
  failed: 'Failed',
  stopped: 'Stopped',
} satisfies Record<BuildJob['phase'], string>;

const css = `
.aw-sidekick .aw-jobs { padding: 0; list-style: none; }
.aw-jobs li {
  display: flex; flex-wrap: wrap; align-items: center; gap: .6em;
  margin-block-start: .48em; padding: .6em;
  border: 1px solid var(--aw-line, #46505f); border-radius: var(--aw-control-radius, .48em);
}
.aw-jobs li > div { flex: 1 1 10em; min-inline-size: 0; }
.aw-jobs b { color: var(--aw-accent, #ffc872); }
.aw-jobs span { color: var(--aw-dim, #c3ccdc); }
@keyframes aw-job-fade { to { opacity: 0; } }
.aw-jobs .aw-job-done { animation: aw-job-fade .4s 6s forwards; }
.aw-jobs .aw-job-done:is(:hover, :focus-within) { animation: none; }
@media (prefers-reduced-motion: reduce) {
  .aw-jobs .aw-job-done { animation-duration: 1ms; }
}
`;

/** A finished card stays on screen at least this long (the done fade: 6 s delay + 0.4 s). */
const SEEN_MS = 6400;

/** One list per owner session. Only enqueue from local input, never from worker progress. */
export function mountSidekickJobs({
  panel,
  flags,
  ownerId,
  sidekick,
  onStop,
  onUndo,
  renderCost,
}: JobOptions) {
  const doc = panel.ownerDocument;
  const style = doc.createElement('style');
  style.textContent = css;
  const list = doc.createElement('ol');
  list.className = 'aw-jobs';
  list.setAttribute('role', 'list');
  list.setAttribute('aria-label', 'Build jobs');
  const cards = new Map<string, ReturnType<typeof createCard>>();
  let enabled = flags.includes('sidekick') && flags.includes('sidekick-build');
  if (enabled) panel.append(style, list);

  // Live jobs beyond six cards wait here (latest state kept) and get a card once a slot frees.
  // Live cards are never dropped: each holds its job's Stop and later Undo.
  const overflow = new Map<string, CardJob>();
  // Each finished card asks for one promote() once it has been on screen for SEEN_MS.
  const timers = new Set<ReturnType<typeof setTimeout>>();

  function remove(id: string) {
    cards.get(id)?.row.remove();
    cards.delete(id);
    promote();
  }

  function show(job: CardJob) {
    const card = createCard(job);
    card.render(job);
    cards.set(job.id, card);
    list.append(card.row);
  }

  /**
   * Make room by dropping the oldest finished card that has been seen for SEEN_MS; false when
   * none has. A card that just finished (or was just shown already finished) is never dropped, so
   * its result and Undo stay readable even while other jobs wait. A hovered or focused card is
   * kept too, like the fade it pauses.
   */
  function makeRoom(): boolean {
    if (cards.size < 6) return true;
    const finished = [...cards].find(
      ([, card]) => card.seen && !card.row.matches(':hover, :focus-within'),
    );
    if (!finished) return false;
    finished[1].row.remove();
    cards.delete(finished[0]);
    return true;
  }

  function promote() {
    for (const [id, job] of overflow) {
      if (!enabled || !makeRoom()) return;
      overflow.delete(id);
      show(job);
    }
  }

  function createCard(job: BuildJob) {
    const { id, taskId, request } = job;
    const row = doc.createElement('li');
    const details = doc.createElement('div');
    const words = doc.createElement('p');
    words.dir = 'auto';
    words.textContent = request;
    const status = doc.createElement('b');
    status.setAttribute('aria-live', 'polite');
    const count = doc.createElement('span');
    details.append(words, status, count);
    const cost = renderCost?.(job);
    if (cost) details.append(cost);
    const action = doc.createElement('button');
    action.type = 'button';
    row.append(details);
    // A seen card that was kept for hover or focus can make room once it loses both.
    const release = () => {
      if (cards.get(id)?.seen && overflow.size > 0) setTimeout(promote);
    };
    row.addEventListener('focusout', release);
    row.addEventListener('pointerleave', release);
    row.addEventListener('animationend', (event) => {
      if (event.animationName === 'aw-job-fade' && cards.get(id)?.row === row) remove(id);
    });
    const card = {
      row,
      taskId,
      finished: false,
      /** Finished and on screen for SEEN_MS: its card may make room. Set by its timer only. */
      seen: false,
      timer: undefined as ReturnType<typeof setTimeout> | undefined,
      phase: 'waiting' as BuildJob['phase'],
      render({ phase, partsPlaced: placed, stepsSkipped, refinement }: CardUpdate) {
        card.phase = phase;
        const done = phase === 'done';
        const summary = done && refinement ? `${phases[phase]} · ${refinement}` : phases[phase];
        if (status.textContent !== summary) status.textContent = summary;
        const hint = done && placed > 0 ? " Say 'undo that' to take it down." : '';
        const skipped = stepsSkipped
          ? ` ${stepsSkipped} ${stepsSkipped === 1 ? 'step' : 'steps'} skipped.`
          : '';
        count.textContent = ` · ${placed} ${placed === 1 ? 'part' : 'parts'} placed.${hint}${skipped}`;
        row.classList.toggle('aw-job-done', done);
        const finished = done || phase === 'partial' || phase === 'failed' || phase === 'stopped';
        card.finished = finished;
        if (!finished) {
          card.seen = false;
          if (card.timer !== undefined) clearTimeout(card.timer);
          timers.delete(card.timer as ReturnType<typeof setTimeout>);
          card.timer = undefined;
        } else if (card.timer === undefined && !card.seen) {
          const timer = setTimeout(() => {
            timers.delete(timer);
            card.timer = undefined;
            card.seen = true;
            promote();
          }, SEEN_MS);
          card.timer = timer;
          timers.add(timer);
        }
        const label = finished ? (placed > 0 ? 'Undo' : '') : 'Stop';
        if (action.textContent === label) return;
        if (!label) {
          if (doc.activeElement === action) {
            row.tabIndex = -1;
            row.focus();
          }
          action.onclick = null;
          action.textContent = '';
          action.remove();
          return;
        }
        if (!action.parentNode) row.append(action);
        action.textContent = label;
        action.setAttribute('aria-label', `${label}: ${request}`);
        action.onclick = () => {
          if (cards.get(id) === card) (finished ? onUndo : onStop)(id);
        };
      },
    };
    return card;
  }

  return {
    enqueue(job: BuildJob) {
      const { id } = job;
      if (!enabled || job.ownerId !== ownerId || job.sidekick !== sidekick) return;
      if (cards.has(id) || overflow.has(id)) return;
      if (overflow.size === 0 && makeRoom()) show(job);
      else overflow.set(id, job);
    },
    update(job: CardUpdate) {
      if (job.ownerId !== ownerId || job.sidekick !== sidekick) return;
      const waiting = overflow.get(job.id);
      if (waiting) {
        if (waiting.taskId === job.taskId)
          overflow.set(job.id, { ...job, request: waiting.request });
      } else {
        const card = cards.get(job.id);
        if (card && card.taskId === job.taskId) card.render(job);
      }
      promote();
    },
    dispose() {
      enabled = false;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      cards.clear();
      overflow.clear();
      list.remove();
      style.remove();
    },
  };
}
