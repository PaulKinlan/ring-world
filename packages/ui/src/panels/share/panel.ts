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
    // Shown only when the clipboard refuses: a field to copy the link from by hand.
    const field = h('input', {
      type: 'text',
      readonly: true,
      class: 'aw-link',
      'aria-label': 'Link to this place and time',
      hidden: true,
    });
    field.addEventListener('blur', () => {
      field.hidden = true;
    });
    el.append(button, field);
    button.addEventListener('click', async () => {
      const url = shareUrl(api.origin ?? location.origin, state.address);
      try {
        await (api.copyText ? api.copyText(url) : navigator.clipboard.writeText(url));
        toast('Link copied');
        field.hidden = true;
      } catch {
        // No clipboard permission: show the link, selected, so it can be copied by hand.
        field.value = url;
        field.hidden = false;
        field.focus();
        field.select();
        toast('Copy the link from the box');
      }
    });
    return {};
  },
};

export default panel;
