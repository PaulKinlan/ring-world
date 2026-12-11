// "Offer this postcard to today's gallery" bar (`web-day-gallery`, #4923).
// Shown only after capturing a postcard on today's live daily ring; zero player names sent.
import type { OfferDayPostcardResult, OfferPostcardReason } from './client.ts';

export interface PendingPostcardOffer {
  readonly date: string;
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly sectorId: string | null;
}

export interface PostcardOfferBarHandle {
  readonly element: HTMLElement;
  show(pending: PendingPostcardOffer): void;
  hide(): void;
  dispose(): void;
}

function messageForFailure(reason: OfferPostcardReason): string {
  switch (reason) {
    case 'day_frozen':
      return "Today's ring has turned — gallery is frozen";
    case 'postcard_limit':
      return 'Daily limit reached (4 postcards per day)';
    case 'gallery_full':
      return "Today's gallery is full";
    case 'too_large':
      return 'Postcard image is over the 256 KiB gallery cap';
    case 'unsupported_media_type':
      return 'Postcard image format was not accepted';
    case 'rate_limited':
      return 'Please wait a moment before offering another postcard';
    case 'unreachable':
      return 'Gallery server unreachable';
  }
}

export function createPostcardOfferBar(opts: {
  readonly doc: Document;
  readonly onOffer: (pending: PendingPostcardOffer) => Promise<OfferDayPostcardResult>;
  readonly onOpenGallery: (date: string) => void;
}): PostcardOfferBarHandle {
  const { doc } = opts;
  const bar = doc.createElement('aside');
  bar.className = 'aw-dg-offer-bar';
  bar.setAttribute('aria-label', "Offer postcard to today's gallery");
  bar.hidden = true;

  const thumb = doc.createElement('img');
  thumb.className = 'aw-dg-offer-thumb';
  thumb.alt = 'Captured postcard preview';

  const copy = doc.createElement('div');
  copy.className = 'aw-dg-offer-copy';

  const status = doc.createElement('span');
  status.className = 'aw-dg-offer-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  const actions = doc.createElement('div');
  actions.className = 'aw-dg-offer-actions';

  const offerBtn = doc.createElement('button');
  offerBtn.type = 'button';
  offerBtn.className = 'aw-dg-btn aw-dg-btn-sm aw-dg-offer-btn';
  offerBtn.setAttribute('data-primary', '');
  offerBtn.textContent = "Offer this postcard to today's gallery";

  const viewBtn = doc.createElement('button');
  viewBtn.type = 'button';
  viewBtn.className = 'aw-dg-btn aw-dg-btn-sm';
  viewBtn.textContent = 'View gallery';
  viewBtn.hidden = true;

  const dismissBtn = doc.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'aw-dg-btn aw-dg-btn-sm';
  dismissBtn.textContent = 'Dismiss';
  dismissBtn.setAttribute('aria-label', 'Dismiss postcard offer');

  actions.append(offerBtn, viewBtn, dismissBtn);
  copy.append(status, actions);
  bar.append(thumb, copy);
  doc.body.append(bar);

  let current: PendingPostcardOffer | null = null;
  let thumbUrl: string | null = null;
  let busy = false;
  let disposed = false;

  const revokeThumb = (): void => {
    if (thumbUrl) {
      try {
        URL.revokeObjectURL(thumbUrl);
      } catch {
        // Ignore revocation errors.
      }
      thumbUrl = null;
    }
    thumb.removeAttribute('src');
  };

  const hide = (): void => {
    current = null;
    busy = false;
    revokeThumb();
    bar.hidden = true;
    status.textContent = '';
    offerBtn.disabled = false;
    offerBtn.hidden = false;
    viewBtn.hidden = true;
  };

  const show = (pending: PendingPostcardOffer): void => {
    if (disposed) return;
    revokeThumb();
    current = pending;
    busy = false;
    if (typeof URL.createObjectURL === 'function') {
      thumbUrl = URL.createObjectURL(pending.blob);
      thumb.src = thumbUrl;
      thumb.hidden = false;
    } else {
      thumb.hidden = true;
    }
    status.textContent = 'Share anonymously — no player name is sent.';
    offerBtn.disabled = false;
    offerBtn.hidden = false;
    offerBtn.textContent = "Offer this postcard to today's gallery";
    viewBtn.hidden = true;
    bar.hidden = false;
  };

  offerBtn.addEventListener('click', () => {
    if (disposed || busy || !current) return;
    const target = current;
    busy = true;
    offerBtn.disabled = true;
    status.textContent = 'Offering…';
    void opts
      .onOffer(target)
      .then((result) => {
        if (disposed) return;
        busy = false;
        if (result.ok) {
          status.textContent = result.duplicate
            ? "Already in today's gallery"
            : "Added to today's gallery";
          offerBtn.hidden = true;
          viewBtn.hidden = false;
        } else {
          status.textContent = messageForFailure(result.reason);
          offerBtn.disabled = false;
        }
      })
      .catch(() => {
        if (disposed) return;
        busy = false;
        status.textContent = 'Gallery server unreachable';
        offerBtn.disabled = false;
      });
  });

  viewBtn.addEventListener('click', () => {
    if (!current) return;
    const d = current.date;
    hide();
    opts.onOpenGallery(d);
  });

  dismissBtn.addEventListener('click', hide);

  return {
    element: bar,
    show,
    hide,
    dispose() {
      if (disposed) return;
      disposed = true;
      revokeThumb();
      bar.remove();
    },
  };
}
