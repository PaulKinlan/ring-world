// ?flags=glass-hud (`#5378`, Design 66):
// Enables shader-composited frosted-glass HUD panels via HTML-in-Canvas (`GlassHudRenderPass` +
// `createGlassHudController`) with live world-light refraction and WCAG AA adaptive contrast scrim,
// preserving 100% real semantic DOM underneath and falling back cleanly to plain DOM elsewhere.
// Zero cold-boot JS or GPU pass cost when off.
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { AttachGlassHudOptions, GlassHudBootHandle } from '../glass-hud/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag enabling shader-composited HTML-in-Canvas frosted-glass HUD (`?flags=glass-hud`). */
export const GLASS_HUD_FLAG = 'glass-hud';

interface PendingPort {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingPort[] = [];

function closePortQuietly(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore closed/transferred ports.
  }
}

const flag: FeatureFlag = {
  name: GLASS_HUD_FLAG,
  stage: 'opt-in',
  ownerIssue: 5378,
  task: 'web-glass-hud',
  hub: {
    label: 'Frosted Glass HUD',
    milestone: 'm5-survival-inventory',
    description:
      'Shader-composited frosted-glass visor HUD via HTML-in-Canvas when supported, with seamless accessible DOM fallback.',
  },
  turnsOn:
    'Shader-composited HTML-in-Canvas frosted-glass HUD with live HDR world-light refraction and WCAG AA adaptive scrim (auto-falls back to plain DOM when unsupported)',
  configure(boot) {
    if (typeof MessageChannel !== 'function') return undefined;
    const baseWorkers = boot.workers ?? defaultWorkers;
    const channel = new MessageChannel();
    const entry: PendingPort = {
      port1: channel.port1,
      port2: channel.port2,
      transferred: false,
      claimed: false,
    };
    pendingPorts.push(entry);

    boot.workers = (kind, index) => {
      const worker = baseWorkers(kind, index);
      if (kind === 'render' && !entry.transferred) {
        entry.transferred = true;
        try {
          worker.postMessage({ __arcwardGlassHudPort: true, port: entry.port2 }, [entry.port2]);
        } catch {
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };

    return () => {
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) closePortQuietly(entry.port1);
      if (!entry.transferred) closePortQuietly(entry.port2);
    };
  },
  apply(app) {
    let stopped = false;
    let handle: GlassHudBootHandle | null = null;
    const pending = pendingPorts.find((p) => !p.claimed) ?? null;
    if (pending) pending.claimed = true;

    const bootOpts: AttachGlassHudOptions = { renderPort: pending?.port1 ?? null };

    mountLazyFlag(
      () => import('../glass-hud/boot.ts'),
      ({ attachGlassHud }) => {
        if (stopped) {
          if (pending) closePortQuietly(pending.port1);
          return;
        }
        handle = attachGlassHud(app, bootOpts);
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) obs.error(err, { source: 'glass-hud-flag' });
        },
      },
    );

    return () => {
      stopped = true;
      handle?.stop();
      handle = null;
      if (pending) {
        const idx = pendingPorts.indexOf(pending);
        if (idx >= 0) pendingPorts.splice(idx, 1);
        closePortQuietly(pending.port1);
        if (!pending.transferred) closePortQuietly(pending.port2);
      }
    };
  },
};

export default flag;
