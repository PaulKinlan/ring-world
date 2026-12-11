// The two clues of a hunt. The first names a province, a kind of place and a time of day; the
// plainer second one adds a rough direction and the window. Neither gives coordinates.
import type { RingSpec } from '@arcward/core';
import type {
  VistaPhase,
  VistaPlaceKind,
  VistaSubject,
  VistaTemplateId,
  VistaTolerance,
  VistaWindow,
} from './types.ts';

const KIND_NOUN: Record<VistaPlaceKind, string> = {
  peak: 'a peak',
  ridge: 'a ridge',
  canyon: 'a canyon',
  basin: 'a basin',
  vista: 'an overlook',
  shore: 'a shore',
  waterfall: 'a waterfall',
  landing: 'the landing ground',
};

interface Words {
  /** "The star" or, under built light, "The great light". */
  readonly star: string;
  /** "the arch", or inside a closed cylinder "the far land overhead". */
  readonly arch: string;
  readonly when: Record<VistaPhase, string>;
}

function wordsFor(spec: RingSpec): Words {
  const arch = spec.ends === 'caps' ? 'the far land overhead' : 'the arch';
  switch (spec.light.kind) {
    case 'squares':
      return {
        star: 'the star',
        arch,
        when: {
          rising: 'as the shadow square slides off the star',
          falling: 'as a shadow square takes the star',
          noon: 'around midday',
          dark: 'in the dead of night',
        },
      };
    case 'orbital':
      return {
        star: 'the star',
        arch,
        when: {
          rising: 'at dawn',
          falling: 'at dusk',
          noon: 'around midday',
          dark: 'in the dead of night',
        },
      };
    default:
      return {
        star: 'the great light',
        arch,
        when: {
          rising: 'as the lights come up',
          falling: 'as the lights go down',
          noon: 'around midday',
          dark: 'in the dead of night',
        },
      };
  }
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A distance to one significant figure, in words a player can walk by. */
function roughDistance(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 150) return 'a short walk';
  let scale = 1;
  while (distanceM / scale >= 10) scale *= 10;
  const rounded = Math.round(distanceM / scale) * scale;
  return rounded >= 1000 ? `about ${rounded / 1000} km` : `about ${rounded} m`;
}

export interface ClueInput {
  readonly spec: RingSpec;
  readonly template: VistaTemplateId;
  readonly subject: VistaSubject;
  readonly kind: VistaPlaceKind;
  readonly province: string;
  readonly window: VistaWindow;
  readonly tolerance: VistaTolerance;
  /** Signed metres from the landing ground to the place: along the spin, and across. */
  readonly alongM: number;
  readonly acrossM: number;
}

export function vistaClue(input: ClueInput): string {
  const w = wordsFor(input.spec);
  const place = KIND_NOUN[input.kind];
  const where =
    input.kind === 'landing'
      ? `in ${input.province} country`
      : `somewhere in ${input.province} country`;
  const when = w.when[input.window.phase];
  switch (input.template) {
    case 'star-goes-dark':
      return `${capitalise(w.star)} goes dark above ${place} ${where}, ${when}.`;
    case 'arch-in-still-water':
      return `${capitalise(w.arch)} lies doubled in still water beside ${place} ${where}, ${when}.`;
    case 'first-light':
      return `First light finds ${place} ${where}, ${when}.`;
    case 'night-watch':
      return `${capitalise(w.arch)} burns over ${place} ${where}, ${when}.`;
    case 'last-light':
      return `The last light leaves ${place} ${where}, ${when}.`;
    default:
      return `${capitalise(w.star)} stands at its height over ${place} ${where}, ${when}.`;
  }
}

export function vistaPlainClue(input: ClueInput): string {
  const w = wordsFor(input.spec);
  const distanceM = Math.sqrt(input.alongM * input.alongM + input.acrossM * input.acrossM);
  const direction =
    Math.abs(input.acrossM) > 2 * Math.abs(input.alongM)
      ? 'across the ring from'
      : input.alongM >= 0
        ? 'spinward of'
        : 'antispinward of';
  const find =
    input.kind === 'landing'
      ? `Stay on the landing ground, in ${input.province} country.`
      : distanceM < 150
        ? `Look for ${KIND_NOUN[input.kind]} a short walk from the landing ground, in ${input.province} country.`
        : `Look for ${KIND_NOUN[input.kind]} ${roughDistance(distanceM)} ${direction} the landing ground, in ${input.province} country.`;
  const from = Math.round(input.window.startFraction * 100);
  const to = Math.round(input.window.endFraction * 100);
  const window =
    input.window.dayLengthS === 0
      ? 'at any time'
      : `${w.when[input.window.phase]} (from ${from}% to ${to}% of the local day, counted from midnight)`;
  const frame =
    input.subject === 'arch'
      ? `point the camera along the ring at ${w.arch}`
      : `point the camera at ${w.star}`;
  return `${find} Stand within ${Math.round(input.tolerance.distanceM)} m of it ${window} and ${frame}.`;
}
