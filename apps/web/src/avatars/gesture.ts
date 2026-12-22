// What an explorer is doing with their hands: waving, or holding up a light. Shared by every
// step a remote pose takes from the network packet to the render pass.

/** `wave`: a raised, waving arm. `light`: a warm light held up, seen from far away. */
export type AvatarGesture = 'wave' | 'light';

/** Two bits in the packed avatar slot. `0` is no gesture. */
const GESTURES: readonly (AvatarGesture | undefined)[] = [undefined, 'wave', 'light'];

export function encodeGesture(gesture: AvatarGesture | undefined): number {
  return Math.max(0, GESTURES.indexOf(gesture));
}

/** The `gesture` field for an avatar, or nothing at all when `raw` is not a known gesture. */
export function gestureField(raw: unknown): { readonly gesture?: AvatarGesture } {
  return raw === 'wave' || raw === 'light' ? { gesture: raw } : {};
}

export function decodeGesture(code: number): { readonly gesture?: AvatarGesture } {
  return gestureField(GESTURES[code]);
}

/** The pose packet calls the light a `beacon`. Its other emotes have no look yet. */
export function gestureFromEmote(emote: unknown): { readonly gesture?: AvatarGesture } {
  return gestureField(emote === 'beacon' ? 'light' : emote);
}
