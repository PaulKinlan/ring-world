// ?flags=sidekick (docs/tasks/web-sidekick-integration.md, #4881):
// Wires voice/text commands, sim ref-resolver, on-device brain, sim sidekick entity & terraform,
// render SK4 drone, HUD panel, and SK6 WebMCP capabilities behind a lazy dynamic import so bare `/`
// pays zero sidekick implementation bytes.
import { obs } from '@arcward/obs';
import { type App, defaultWorkers } from '../app.ts';
import type { SidekickController } from '../sidekick/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SIDEKICK_FLAG = 'sidekick';

export interface ActiveSidekick {
  readonly controller: SidekickController;
  readonly simWorker: Worker | null;
}

type Listener = (session: ActiveSidekick | null) => void;
const sessions = new WeakMap<App, ActiveSidekick>();
const listeners = new WeakMap<App, Set<Listener>>();

/** Replay an active session synchronously; send null before the base flag stops it. */
export function subscribeSidekick(app: App, listener: Listener): () => void {
  const group = listeners.get(app) ?? new Set<Listener>();
  listeners.set(app, group);
  const notify: Listener = (session) => {
    try {
      listener(session);
    } catch (err) {
      obs.error(err, { source: 'sidekick-subscriber' });
    }
  };
  group.add(notify);
  const current = sessions.get(app);
  if (current) notify(current);
  return () => {
    group.delete(notify);
  };
}

function publish(app: App, session: ActiveSidekick | null): void {
  if (session) sessions.set(app, session);
  else sessions.delete(app);
  const group = listeners.get(app);
  if (!group) return;
  for (const notify of [...group]) {
    if (sessions.get(app) !== (session ?? undefined)) break;
    if (group.has(notify)) notify(session);
  }
}

interface CapturedSimWorker {
  worker: Worker | null;
  claimed: boolean;
}

const capturedWorkers: CapturedSimWorker[] = [];

const flag: FeatureFlag = {
  name: SIDEKICK_FLAG,
  task: 'web-sidekick-integration',
  stage: 'experimental',
  ownerIssue: 4881,
  hub: {
    label: 'AI Sidekick',
    milestone: 'other',
    description: 'On-device AI survey drone with voice/text commands, terraforming, and WebMCP.',
  },
  turnsOn:
    'On-device AI sidekick drone with voice/text commands, terraforming, HUD panel, and WebMCP tools',
  configure(boot) {
    const baseWorkers = boot.workers ?? defaultWorkers;
    const entry: CapturedSimWorker = { worker: null, claimed: false };
    capturedWorkers.push(entry);

    boot.workers = (kind, index) => {
      const worker = baseWorkers(kind, index);
      if (kind === 'sim' && !entry.worker) {
        entry.worker = worker;
      }
      return worker;
    };

    return () => {
      const idx = capturedWorkers.indexOf(entry);
      if (idx >= 0) capturedWorkers.splice(idx, 1);
      entry.worker = null;
    };
  },
  apply(app) {
    if (!app.spec) return undefined;
    const captured = capturedWorkers.shift();
    let simWorker: Worker | null = null;
    if (captured) {
      captured.claimed = true;
      simWorker = captured.worker;
    }

    let stopped = false;
    let controller: SidekickController | undefined;

    void import('../sidekick/boot.ts').then(
      ({ attachSidekick }) => {
        if (stopped) return;
        controller = attachSidekick(app, { simWorker });
        if (controller.active) publish(app, { controller, simWorker });
      },
      (err: unknown) => {
        obs.error(err, { source: 'sidekick-flag' });
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
      if (controller && sessions.get(app)?.controller === controller) publish(app, null);
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
