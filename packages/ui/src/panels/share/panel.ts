// Share: crisp floating pill that copies a link to the current place, view and time (07),
// expanding cleanly into a copyable box only when clipboard access is refused.
import { formatAddress } from '@arcward/address';
import { h } from '../../dom.ts';
import type { Panel } from '../../types.ts';

/** The full share URL for the current state. */
export function shareUrl(origin: string, address: Parameters<typeof formatAddress>[0]): string {
  return new URL(formatAddress(address), origin).href;
}

function shareIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of [
    'M8 10V2.5',
    'M5 5.2 8 2.2l3 3',
    'M3.5 9.5v3a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-3',
  ]) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

const panel: Panel = {
  id: 'share',
  area: 'top-right',
  order: 0,
  mount({ api, state, el, toast }) {
    const button = h(
      'button',
      { type: 'button', class: 'aw-share-btn', title: 'Copy a link to this place and time' },
      shareIcon(),
      h('span', {}, 'Share'),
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
    field.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      field.hidden = true;
      button.focus();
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
