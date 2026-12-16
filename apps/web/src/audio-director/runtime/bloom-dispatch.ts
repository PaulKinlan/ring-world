import type { AmbientMusicController, AudioDirector, MusicBloomKind } from '@arcward/audio';
import type { EngineInputs } from './context.ts';
import type { DirectorEngines } from './engine-registry.ts';
import type { DirectorSessionState } from './session-state.ts';

interface BloomDispatchDeps {
  readonly inputs: EngineInputs;
  readonly session: DirectorSessionState;
  readonly director: AudioDirector;
  readonly music: AmbientMusicController;
  readonly engines: DirectorEngines;
  readonly emitStatus: () => void;
}

function trySafe(fn: () => void): void {
  try {
    fn();
  } catch {
    // Isolate audio port trigger errors.
  }
}

/** Creates the bloom dispatcher synchronizing `music.triggerBloom` and biome chime engines. */
export function createBloomTrigger(deps: BloomDispatchDeps): (kind: MusicBloomKind) => boolean {
  const { inputs, session, director, music, engines, emitStatus } = deps;

  return (kind: MusicBloomKind): boolean => {
    if (inputs.disposed) return false;
    const fired = music.triggerBloom(kind);
    if (!fired) return false;

    session.lastBloom = kind;
    if (kind === 'eclipse' && !engines.auroraChoir.handle && inputs.unlocked) {
      engines.auroraChoir.ensureStarted();
    }
    const unmuted = !director.getMixState().muted;
    if (unmuted) {
      if (kind === 'eclipse' && engines.auroraChoir.handle) {
        const cur = engines.auroraChoir.sample();
        if (!cur.wrecked && cur.airDensity > 0) {
          const handle = engines.auroraChoir.handle;
          trySafe(() => handle.triggerEclipseChime(inputs.reducedMotion ? 0.45 : 0.82, 0));
        }
      }
      if (kind === 'dawn' && engines.tidalEstuary.handle) {
        const cur = engines.tidalEstuary.sample();
        if (
          !cur.wrecked &&
          !cur.inOptionBWindow &&
          cur.airDensity > 0 &&
          cur.wetlandPresence >= 0.25
        ) {
          const handle = engines.tidalEstuary.handle;
          trySafe(() => handle.triggerMarshCall(inputs.reducedMotion ? 0.45 : 0.78, 0, 1));
        }
      }
      if (kind === 'dawn' && engines.redwoodCanopy.handle) {
        const cur = engines.redwoodCanopy.sample();
        if (
          !cur.wrecked &&
          !cur.inOptionBWindow &&
          cur.airDensity > 0 &&
          cur.canopyDensity >= 0.25
        ) {
          const handle = engines.redwoodCanopy.handle;
          trySafe(() => handle.triggerCanopyCall(inputs.reducedMotion ? 0.45 : 0.75, 0, 1));
        }
      }
      if ((kind === 'arch-rise' || kind === 'overlook') && engines.obsidianSteppe.handle) {
        const cur = engines.obsidianSteppe.sample();
        if (
          !cur.wrecked &&
          !cur.inOptionBWindow &&
          cur.airDensity > 0 &&
          cur.steppePresence >= 0.25
        ) {
          const handle = engines.obsidianSteppe.handle;
          trySafe(() => handle.triggerColumnResonance(inputs.reducedMotion ? 0.45 : 0.74, 0, 1));
        }
      }
      if (
        (kind === 'arch-rise' || kind === 'overlook' || kind === 'dawn') &&
        engines.coralLagoon.handle
      ) {
        const cur = engines.coralLagoon.sample();
        if (
          !cur.wrecked &&
          !cur.inOptionBWindow &&
          cur.airDensity > 0 &&
          cur.lagoonPresence >= 0.25
        ) {
          const handle = engines.coralLagoon.handle;
          trySafe(() => handle.triggerReefBubble(inputs.reducedMotion ? 0.45 : 0.74, 0, 1));
        }
      }
      if (
        (kind === 'arch-rise' || kind === 'overlook' || kind === 'dawn') &&
        engines.salarSaltflats.handle
      ) {
        const cur = engines.salarSaltflats.sample();
        if (
          !cur.wrecked &&
          !cur.inOptionBWindow &&
          cur.airDensity > 0 &&
          cur.salarPresence >= 0.25
        ) {
          const handle = engines.salarSaltflats.handle;
          trySafe(() => handle.triggerBrineChime(inputs.reducedMotion ? 0.45 : 0.74, 0, 1));
        }
      }
    }
    emitStatus();
    return fired;
  };
}
