import { CHORD_DRIVE_EVENT, type ChordDriveHudDetail } from '@arcward/ui';

/** F pauses the sim without clearing its equipped tier. Chord Drive also uses
 * fly mode, but owns a visible ship during the three flight phases. */
export function trackCraftView() {
  let freeFlight = false;
  let chord = false;
  const doc = typeof document === 'undefined' ? undefined : document;
  const onChord = (event: Event) => {
    const detail = (event as CustomEvent<ChordDriveHudDetail>).detail;
    const phase = detail?.phase;
    chord =
      detail?.active === true && (phase === 'climb' || phase === 'coast' || phase === 'reentry');
  };
  doc?.addEventListener(CHORD_DRIVE_EVENT, onChord);
  return {
    update(mode: 'walk' | 'fly') {
      freeFlight = mode === 'fly';
    },
    get visible() {
      return !freeFlight || chord;
    },
    reset() {
      freeFlight = chord = false;
    },
    stop() {
      doc?.removeEventListener(CHORD_DRIVE_EVENT, onChord);
    },
  };
}
