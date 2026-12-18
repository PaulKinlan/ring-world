// Temporary mirror until the additive contract (#7187) lands.
interface BuildJob {
  ownerId: string;
  id: string;
  phase:
    | 'waiting'
    | 'thinking'
    | 'building'
    | 'checking'
    | 'done'
    | 'partial'
    | 'failed'
    | 'stopped';
  sidekick: string;
  taskId: string;
  request: string;
  partsPlaced: number;
  stepsSkipped: number;
  reason?: string;
}

interface JobOptions {
  panel: HTMLDialogElement;
  flags: readonly string[];
  ownerId: string;
  sidekick: string;
  onStop(id: string): void;
  onUndo(id: string): void;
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

/** One list per owner session. Only enqueue from local input, never from worker progress. */
export function mountSidekickJobs({ panel, flags, ownerId, sidekick, onStop, onUndo }: JobOptions) {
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

  function remove(id: string) {
    cards.get(id)?.row.remove();
    cards.delete(id);
  }

  function createCard({ id, taskId, request }: BuildJob) {
    const row = doc.createElement('li');
    const details = doc.createElement('div');
    const words = doc.createElement('p');
    words.dir = 'auto';
    words.textContent = request;
    const status = doc.createElement('b');
    status.setAttribute('aria-live', 'polite');
    const count = doc.createElement('span');
    details.append(words, status, count);
    const action = doc.createElement('button');
    action.type = 'button';
    row.append(details);
    row.addEventListener('animationend', (event) => {
      if (event.animationName === 'aw-job-fade' && cards.get(id)?.row === row) remove(id);
    });
    const card = {
      row,
      taskId,
      finished: false,
      render({ phase, partsPlaced: placed, stepsSkipped }: Omit<BuildJob, 'request'>) {
        if (status.textContent !== phases[phase]) status.textContent = phases[phase];
        const done = phase === 'done';
        const hint = done && placed > 0 ? " Say 'undo that' to take it down." : '';
        const skipped = stepsSkipped
          ? ` ${stepsSkipped} ${stepsSkipped === 1 ? 'step' : 'steps'} skipped.`
          : '';
        count.textContent = ` · ${placed} ${placed === 1 ? 'part' : 'parts'} placed.${hint}${skipped}`;
        row.classList.toggle('aw-job-done', done);
        const finished = done || phase === 'partial' || phase === 'failed' || phase === 'stopped';
        card.finished = finished;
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
      if (!enabled || job.ownerId !== ownerId || job.sidekick !== sidekick || cards.has(id)) return;
      if (cards.size === 6) {
        const entries = [...cards];
        const oldest = entries.find(([, card]) => card.finished) ?? entries[0];
        if (oldest) remove(oldest[0]);
      }
      const card = createCard(job);
      card.render(job);
      cards.set(id, card);
      list.append(card.row);
    },
    update(job: Omit<BuildJob, 'request'>) {
      if (job.ownerId !== ownerId || job.sidekick !== sidekick) return;
      const card = cards.get(job.id);
      if (card && card.taskId === job.taskId) card.render(job);
    },
    dispose() {
      enabled = false;
      cards.clear();
      list.remove();
      style.remove();
    },
  };
}
