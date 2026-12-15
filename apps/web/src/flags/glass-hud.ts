// ?flags=glass-hud (`#5378`, Design 66):
// Enables shader-composited frosted-glass HUD panels via HTML-in-Canvas (`GlassHudRenderPass` +
// `createGlassHudController`) with live world-light refraction and WCAG AA adaptive contrast scrim,
// preserving 100% real semantic DOM underneath and falling back cleanly to plain DOM elsewhere.
// Zero cold-boot JS or GPU pass cost when off.
import { obs } from '@arcward/obs';
import type { AttachGlassHudOptions, GlassHudBootHandle } from '../glass-hud/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag enabling shader-composited HTML-in-Canvas frosted-glass HUD (`?flags=glass-hud`). */
export const GLASS_HUD_FLAG = 'glass-hud';
const GLASS_HUD_PORT_TOKEN = '__arcwardGlassHudPort';
const GLASS_HUD_BOOT = {
  bootPorts: [{ worker: 'render', token: GLASS_HUD_PORT_TOKEN }],
} as const;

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
  configure: (boot) => configureDeclarativeBoot(GLASS_HUD_BOOT, boot),
  apply(app) {
    let stopped = false;
    let handle: GlassHudBootHandle | null = null;
    const renderPort = claimBootPort(app, GLASS_HUD_PORT_TOKEN);

    const bootOpts: AttachGlassHudOptions = { renderPort };

    mountLazyFlag(
      () => import('../glass-hud/boot.ts'),
      ({ attachGlassHud }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        handle = attachGlassHud(app, bootOpts);
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) obs.error(err, { source: 'glass-hud-flag' });
          closeBootPortQuietly(renderPort);
        },
      },
    );

    return () => {
      stopped = true;
      handle?.stop();
      handle = null;
      closeBootPortQuietly(renderPort);
    };
  },
};

export default flag;
