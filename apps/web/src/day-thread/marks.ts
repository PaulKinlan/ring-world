// What a player leaves behind, announced on `window` by the feature that made it (signal fires, seed carrying) and kept by the day thread (`boot.ts`). Free of imports so either side can load it cheaply.

export const DAY_MARK_EVENT = 'arcward:day-mark';

export interface MarkPos {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

export type DayMark =
  | {
      readonly kind: 'fire';
      readonly ringKey: string;
      readonly id: string;
      readonly pos: MarkPos;
      /** Real time the fire burns out, ms since 1970. */
      readonly endsMs: number;
    }
  | {
      readonly kind: 'grove';
      readonly ringKey: string;
      readonly id: string;
      readonly pos: MarkPos;
      /** The plant's name as shown to the player: "Frost larch". */
      readonly plant: string;
      readonly plantedMs: number;
      /** Why it will not grow well here ("too dry here"), or empty when it will. */
      readonly trouble: string;
    }
  | { readonly kind: 'grove-removed'; readonly ringKey: string; readonly id: string };

export function announceMark(mark: DayMark, target: EventTarget | undefined = globalThis.window) {
  target?.dispatchEvent(new CustomEvent<DayMark>(DAY_MARK_EVENT, { detail: mark }));
}

/** Announces a fire lit or fed. Its times are real seconds since 1970. */
export function announceFire(
  ringKey: string,
  fire: { readonly id: string; readonly pos: MarkPos; readonly burnsOutAtS: number } | null,
): void {
  if (!fire) return;
  const { ts0, s, u, h } = fire.pos;
  announceMark({
    kind: 'fire',
    ringKey,
    id: fire.id,
    pos: { ts0, s, u, h },
    endsMs: Math.round(fire.burnsOutAtS * 1000),
  });
}
