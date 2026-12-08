// Share: copies a link to the current place, view and time (07).
import { formatAddress } from '@arcward/address';
import { h } from '../../dom.ts';
import type { Panel } from '../../types.ts';

/** The full share URL for the current state. */
export function shareUrl(origin: string, address: Parameters<typeof formatAddress>[0]): string {
  return new URL(formatAddress(address), origin).href;
}

const panel: Panel = {
  id: 'share',
  area: 'top-right',
  order: 0,
  mount({ api, state, el, toast }) {
    const button = h(
      'button',
      { type: 'button', title: 'Copy a link to this place and time' },
      'Share',
    );
    el.append(button);
    button.addEventListener('click', async () => {
      const url = shareUrl(api.origin ?? location.origin, state.address);
      try {
        await (api.copyText ? api.copyText(url) : navigator.clipboard.writeText(url));
        toast('Link copied');
      } catch {
        // No clipboard permission: show the link so it can be copied by hand.
        toast(url);
      }
    });
    return {};
  },
};

export default panel;
