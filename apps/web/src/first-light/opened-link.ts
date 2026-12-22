// What the opened link asked for. `app.address` gains the player's own place and time a few
// seconds after the page opens, and First Light can load later than that on a slow device.
import type { App } from '../app.ts';

interface OpenedLink {
  readonly time: boolean;
  readonly place: boolean;
  readonly look: boolean;
}

export function openedLink(app: Pick<App, 'address' | 'openedAddress'>): OpenedLink {
  const a = app.openedAddress ?? app.address;
  return {
    time: Number.isFinite(a?.t),
    place: a?.sector !== undefined,
    look: Array.isArray(a?.look) && Number.isFinite(a.look[0]) && Number.isFinite(a.look[1]),
  };
}
