// Umbrella flag for /w/<ring> shared worlds (task web-shared-worlds-bundle, #5907):
// Automatically turns on shared-world-sync, shared-edits, explorer-avatars, and shared-directory
// when a /w/ shared world opens, while keeping /, /r/, and ?flags=no-shared-worlds 100% silent
// (zero extra bundle chunks loaded, zero DOM, zero /_/w/ network requests).
import { parseFlags } from '@arcward/core';
import { type App, defaultWorkers } from '../app.ts';
import { isSharedRoutePath } from '../base-path.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Umbrella flag enabling all /w/ shared-world features without extra query parameters. */
export const SHARED_WORLDS_FLAG = 'shared-worlds';

/** Child flags enabled automatically on /w/ when `shared-worlds` is active. */
export const SHARED_WORLDS_CHILD_FLAGS = [
  'shared-world-sync',
  'shared-edits',
  'explorer-avatars',
  'shared-directory',
] as const;

interface PendingBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingBoot[] = [];

const isSharedPath = (p: string | null | undefined): boolean => isSharedRoutePath(p);

const readLoc = <K extends 'pathname' | 'search'>(key: K): string => {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.[key] === 'string') {
      return window.location[key];
    }
    if (typeof globalThis.location?.[key] === 'string') {
      return globalThis.location[key];
    }
  } catch {
    // Ignore cross-origin or synthetic location errors.
  }
  return key === 'pathname' ? '/r/' : '';
};

const closePort = (port: MessagePort | null): void => {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
};

const isOptedOut = (req: ReadonlySet<string>, name: string): boolean =>
  req.has(`no-${name}`) || req.has(`-${name}`);

const flag: FeatureFlag = {
  name: SHARED_WORLDS_FLAG,
  stage: 'core',
  task: 'web-shared-worlds-bundle',
  defaultEnabled: true,
  hub: {
    label: 'Shared Worlds',
    milestone: 'other',
    description:
      'Turns on shared cairns/markings sync, shared edits, explorer avatars, and the shared worlds directory on /w/ worlds (?flags=no-shared-worlds to disable).',
  },
  turnsOn:
    'Shared worlds bundle (/w/ only): shared-world-sync, shared-edits, explorer-avatars, and shared-directory (silent on /r/ and /; ?flags=no-shared-worlds disables all four)',
  configure(opts) {
    if (!isSharedPath(opts.location?.pathname ?? readLoc('pathname'))) return undefined;
    const req = parseFlags(opts.location?.search ?? readLoc('search'));
    if (isOptedOut(req, SHARED_WORLDS_FLAG)) return undefined;

    const wf = new Set(opts.workerFlags ?? []);
    for (const c of SHARED_WORLDS_CHILD_FLAGS) {
      if (!isOptedOut(req, c)) wf.add(c);
    }
    opts.workerFlags = [...wf];

    if (isOptedOut(req, 'explorer-avatars') || req.has('explorer-avatars')) return undefined;
    const ch = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingBoot = {
      port1: ch ? ch.port1 : null,
      port2: ch ? ch.port2 : null,
      port2Transferred: false,
      claimed: false,
    };
    pendingBoots.push(entry);
    if (ch) {
      const base = opts.workers ?? defaultWorkers;
      opts.workers = (kind, index) => {
        const w = base(kind, index);
        if (kind === 'render' && !entry.port2Transferred && entry.port2) {
          entry.port2Transferred = true;
          try {
            w.postMessage({ __arcwardExplorerAvatarsPort: true, port: entry.port2 }, [entry.port2]);
          } catch {
            closePort(entry.port2);
          }
        }
        return w;
      };
    }
    return () => {
      const i = pendingBoots.indexOf(entry);
      if (i >= 0) pendingBoots.splice(i, 1);
      if (!entry.claimed) closePort(entry.port1);
      if (!entry.port2Transferred) closePort(entry.port2);
    };
  },
  apply(app: App) {
    const pending = pendingBoots.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }
    let stopped = false;
    let activated = false;
    let offRing: (() => void) | undefined;
    let stopChildren: (() => void) | undefined;

    const activate = () => {
      if (stopped || activated) return;
      activated = true;
      try {
        offRing?.();
      } catch {
        // Ignore unsubscribe throws.
      }
      offRing = undefined;
      const port = renderPort;
      renderPort = null;
      void import('./shared-worlds/apply.ts').then(
        ({ activateSharedWorldsChildren }) => {
          if (stopped) {
            closePort(port);
            return;
          }
          stopChildren = activateSharedWorldsChildren(app, port);
        },
        () => closePort(port),
      );
    };

    if (app?.address?.shared === true || isSharedPath(readLoc('pathname'))) {
      activate();
    } else if (typeof app?.onRingChange === 'function') {
      try {
        offRing = app.onRingChange((u) => {
          if (!stopped && (u?.address?.shared === true || isSharedPath(readLoc('pathname')))) {
            activate();
          }
        });
      } catch {
        offRing = undefined;
      }
    }

    return () => {
      if (stopped) return;
      stopped = true;
      try {
        offRing?.();
      } catch {
        // Ignore teardown throws.
      }
      offRing = undefined;
      closePort(renderPort);
      renderPort = null;
      stopChildren?.();
      stopChildren = undefined;
    };
  },
};

export default flag;
