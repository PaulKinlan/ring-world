// What the player answered when lighter graphics were offered (task lighter-graphics-offer),
// kept in localStorage so the answer outlives the visit: "use lighter graphics" starts later
// visits at low quality, and "keep current" stops the card coming back for a while.

import type { Quality } from '@arcward/core';

export const OFFER_STORAGE_KEY = 'arcward.lighter-graphics.v1';
/** How long "keep current" holds before the card may be shown again. */
export const KEEP_FOR_MS = 30 * 24 * 60 * 60 * 1000;

/** `low`: the player took lighter graphics. `keep`: the player chose to stay on high. */
export type OfferChoice = 'low' | 'keep';

export interface OfferMemory {
  readonly choice: OfferChoice;
  /** When the answer was given, epoch ms. */
  readonly at: number;
}

type ReadStore = Pick<Storage, 'getItem'> | null | undefined;
type WriteStore = Pick<Storage, 'setItem' | 'removeItem'> | null | undefined;

/** The remembered answer, or undefined when there is none, it is malformed, or it expired. */
export function loadOfferMemory(storage: ReadStore, nowMs: number): OfferMemory | undefined {
  if (!storage) return undefined;
  let raw: string | null;
  try {
    raw = storage.getItem(OFFER_STORAGE_KEY);
  } catch {
    return undefined;
  }
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const choice = Object.hasOwn(parsed, 'choice') ? (parsed as { choice: unknown }).choice : null;
  const at = Object.hasOwn(parsed, 'at') ? (parsed as { at: unknown }).at : null;
  if (choice !== 'low' && choice !== 'keep') return undefined;
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined;
  if (choice === 'keep' && Number.isFinite(nowMs) && nowMs - at > KEEP_FOR_MS) return undefined;
  return { choice, at };
}

export function saveOfferMemory(storage: WriteStore, choice: OfferChoice, nowMs: number): void {
  if (!storage) return;
  try {
    storage.setItem(OFFER_STORAGE_KEY, JSON.stringify({ choice, at: nowMs }));
  } catch {
    // Private browsing or a full quota: the answer then lasts for this visit only.
  }
}

/**
 * The quality a remembered answer starts the page at: `low` when the player took lighter
 * graphics before and the link does not say otherwise (`?q=`), else undefined (no change).
 */
export function rememberedStartQuality(
  memory: OfferMemory | undefined,
  search: string,
): Quality | undefined {
  if (memory?.choice !== 'low') return undefined;
  const q = new URLSearchParams(typeof search === 'string' ? search : '').get('q');
  return q === null ? 'low' : undefined;
}
