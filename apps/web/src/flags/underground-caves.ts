// ?flags=underground-caves (#1111, docs/design/16-caves-and-underground.md, 25-audio.md):
// Couples dug tunnels & subterranean caverns with the auto-discovered bioluminescent mineral/fungal
// render pass (`packages/render/src/underground-caves/pass.ts`) and dynamic `CaveReverb` acoustic
// impulse depth scaling. Strictly OFF by default with minimal bundle cost when inactive.
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { createAudioGestureUnlock } from '../audio/gesture-unlock.ts';
import { isExplicitFlag } from '../skeleton/explicit-flag.ts';
import { claimBootPort, closeBootPortQuietly, type FeatureFlag } from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export type {
  CaveAcousticInput,
  CaveAcousticState,
  CaveDensitySampler,
  CaveEnclosureProbeResult,
  NaturalCaveProbeResult,
  NaturalCaveWorldgenApi,
} from '../underground-caves/acoustics.ts';

export const UNDERGROUND_CAVES_FLAG = 'underground-caves';
export const UNDERGROUND_CAVE_ACOUSTICS_EVENT = 'arcward:underground-cave-acoustics';
const UNDERGROUND_CAVES_PORT_TOKEN = '__arcwardUndergroundCavesPort';

const SOUNDSCAPE_FLAG = 'audio-soundscape';

function isSoundscapeOptedOut(
  flags: readonly string[] | ReadonlySet<string> | null | undefined,
): boolean {
  if (!flags) return false;
  const no = `no-${SOUNDSCAPE_FLAG}`;
  const minus = `-${SOUNDSCAPE_FLAG}`;
  return Array.isArray(flags)
    ? flags.includes(no) || flags.includes(minus)
    : (flags as ReadonlySet<string>).has(no) || (flags as ReadonlySet<string>).has(minus);
}

/**
 * True when `audio-soundscape` (`defaultEnabled: true`) is active for `app`, avoiding a duplicate
 * `AudioContext` on bare `/` where `audio-soundscape` is absent from `?flags=` (`#6281`).
 */
export function hasAudioSoundscapeActive(
  app: Pick<App, 'flags' | 'address'> | null | undefined,
  opts?: { readonly search?: string; readonly docAttr?: string | null },
): boolean {
  if (app?.flags?.includes(SOUNDSCAPE_FLAG) || isExplicitFlag(app ?? {}, SOUNDSCAPE_FLAG)) {
    return true;
  }
  const docAttr =
    opts && Object.hasOwn(opts, 'docAttr')
      ? opts.docAttr
      : typeof document !== 'undefined'
        ? document.documentElement?.getAttribute?.('data-arcward-audio-soundscape')
        : null;
  if (docAttr === 'on') return true;

  const search =
    opts && Object.hasOwn(opts, 'search')
      ? (opts.search ?? '')
      : typeof window !== 'undefined' && typeof window.location?.search === 'string'
        ? window.location.search
        : '';
  const searchFlags = search ? parseFlags(search) : null;
  if (searchFlags?.has(SOUNDSCAPE_FLAG)) return true;

  if (
    isSoundscapeOptedOut(app?.flags) ||
    isSoundscapeOptedOut(app?.address?.flags) ||
    isSoundscapeOptedOut(searchFlags)
  ) {
    return false;
  }

  // Full game boots populate `app.flags` with default core flags (e.g. `ui-onboarding-and-privacy`)
  // and activate `defaultEnabled: true` flags like `audio-soundscape` unless opted out.
  return Boolean(app?.flags?.includes('ui-onboarding-and-privacy'));
}

const flag: FeatureFlag = {
  name: UNDERGROUND_CAVES_FLAG,
  defaults: { group: 'living-ring', order: 5 },
  task: 'underground-caves',
  bootPorts: [{ worker: 'render', token: UNDERGROUND_CAVES_PORT_TOKEN }],
  hub: {
    label: 'Underground Caves',
    milestone: 'm4-transit-lore-building',
    description: 'Bioluminescent mineral/fungal caverns & dynamic CaveReverb acoustics.',
  },
  turnsOn:
    'subterranean bioluminescent mineral/fungal cavern glow pass and dynamic CaveReverb acoustic coupling',
  apply(app: App) {
    let renderPort = claimBootPort(app, UNDERGROUND_CAVES_PORT_TOKEN);

    if (typeof window === 'undefined') {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    // Avoid spinning up a second AudioContext when `audio-soundscape` is already active (#6281).
    const soundscapeAlreadyActive = hasAudioSoundscapeActive(app);

    let stopped = false;
    let teardown: (() => void) | undefined;
    const gesture = soundscapeAlreadyActive
      ? null
      : createAudioGestureUnlock('flag.underground-caves');

    mountLazyFlag(
      () => import('../underground-caves/boot.ts'),
      ({ attachUndergroundCaves }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          renderPort = null;
          return;
        }
        const port = renderPort;
        renderPort = null;
        teardown = attachUndergroundCaves(app, port, gesture);
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) obs.error(err, { where: 'flag.underground-caves' });
          closeBootPortQuietly(renderPort);
          renderPort = null;
          gesture?.dispose();
        },
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
      const run = teardown;
      teardown = undefined;
      run?.();
      closeBootPortQuietly(renderPort);
      renderPort = null;
      gesture?.dispose();
    };
  },
};

export default flag;
