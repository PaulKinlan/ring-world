// Telemetry notice (docs/design/32, decision 2026-12-08-telemetry-on-by-default):
// Non-blocking first-run notice plus a persistent Privacy trigger that survives "Got it"
// dismissal and reloads so players can turn telemetry off or back on at any time.
import { setTelemetry, telemetryEnabled } from '@arcward/obs';
import { h, setAttr, setText, uid } from '../../dom.ts';
import type { Panel } from '../../types.ts';

export const TELEMETRY_DISMISSED_KEY = 'arcward.ui.telemetryNoticeDismissed';
export const TELEMETRY_NOTICE_STYLE_ID = 'aw-telemetry-notice-style';

export const TELEMETRY_NOTICE_CSS = `
.aw-panel.aw-p-telemetry-notice {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.45em;
  padding: 0;
  border-radius: 999px;
  max-width: min(24em, calc(100dvw - 24px));
}
.aw-panel.aw-p-telemetry-notice[hidden],
html.aw-clean .aw-panel.aw-p-telemetry-notice,
body.aw-clean .aw-panel.aw-p-telemetry-notice,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-telemetry-notice,
.aw-ui.aw-clean .aw-panel.aw-p-telemetry-notice,
.aw-clean .aw-panel.aw-p-telemetry-notice {
  display: none;
}
.aw-panel.aw-p-telemetry-notice:has(.aw-privacy-card:not([hidden])) {
  padding: 0.58em 0.8em;
  border-radius: var(--aw-radius);
  max-height: 65dvh;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.aw-p-telemetry-notice .aw-privacy-trigger {
  display: inline-flex;
  align-items: center;
  gap: 0.4em;
  padding: 0.4em 0.9em;
  border: 0;
  border-radius: 999px;
  background: transparent;
  font-weight: 500;
}
.aw-p-telemetry-notice .aw-privacy-trigger:hover:not(:disabled) {
  background: var(--aw-control-hover);
}
.aw-p-telemetry-notice:has(.aw-privacy-card:not([hidden])) .aw-privacy-trigger {
  padding: 0.25em 0.7em;
  border: 1px solid var(--aw-control-line);
  border-radius: var(--aw-control-radius);
  background: var(--aw-control-bg);
}
.aw-privacy-card { width: 100%; }
.aw-privacy-card .aw-row { flex-wrap: wrap; }
.aw-p-telemetry-notice .aw-privacy-card button { min-height: max(44px, 2.15em); }
.aw-p-telemetry-notice .aw-privacy-trigger[hidden],
.aw-privacy-card[hidden] { display: none; }
.aw-privacy-status {
  margin: 0 0 0.35em;
  font-weight: 600;
  color: var(--aw-text);
  overflow-wrap: anywhere;
}
.aw-privacy-copy,
.aw-privacy-note {
  margin: 0 0 0.45em;
  color: var(--aw-text);
  line-height: 1.42;
  overflow-wrap: anywhere;
}
.aw-privacy-note {
  font-size: 0.92em;
  color: var(--aw-dim);
}
.aw-p-telemetry-notice button:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (max-width: 640px) {
  .aw-panel.aw-p-telemetry-notice:has(.aw-privacy-card:not([hidden])) {
    padding: 0.54em 0.72em;
    gap: 0.28em;
    max-height: min(210px, 26dvh);
  }
  .aw-p-telemetry-notice .aw-privacy-status,
  .aw-p-telemetry-notice .aw-privacy-copy,
  .aw-p-telemetry-notice .aw-privacy-note {
    margin: 0 0 0.26em;
    line-height: 1.32;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-telemetry-notice,
  .aw-p-telemetry-notice * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (prefers-contrast: more) {
  .aw-p-telemetry-notice .aw-privacy-trigger { border: 1.5px solid var(--aw-control-line); }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-telemetry-notice,
  .aw-p-telemetry-notice .aw-privacy-card {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-telemetry-notice .aw-privacy-status,
  .aw-p-telemetry-notice .aw-privacy-copy,
  .aw-p-telemetry-notice .aw-privacy-note {
    color: CanvasText;
  }
  .aw-p-telemetry-notice button,
  .aw-p-telemetry-notice button:hover:not(:disabled),
  .aw-p-telemetry-notice .aw-privacy-trigger,
  .aw-p-telemetry-notice .aw-privacy-trigger:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-p-telemetry-notice button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-telemetry-notice button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(TELEMETRY_NOTICE_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = TELEMETRY_NOTICE_STYLE_ID;
  style.textContent = TELEMETRY_NOTICE_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(TELEMETRY_NOTICE_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function safeStorage(
  custom?: Pick<Storage, 'getItem' | 'setItem'>,
): Pick<Storage, 'getItem' | 'setItem'> {
  return {
    getItem(k: string): string | null {
      try {
        return (custom ?? globalThis.localStorage)?.getItem(k) ?? null;
      } catch {
        return null;
      }
    },
    setItem(k: string, v: string): void {
      try {
        (custom ?? globalThis.localStorage)?.setItem(k, v);
      } catch {
        // Ignore blocked or throwing storage (private browsing / sandboxed iframe).
      }
    },
  };
}

function browserGpc(): boolean {
  const nav = globalThis.navigator as { globalPrivacyControl?: boolean } | undefined;
  return nav?.globalPrivacyControl === true;
}

export function syncTelemetryUrl(
  next: boolean,
  doc: Document,
  loc: Pick<Location, 'href' | 'pathname' | 'search' | 'hash'> | null | undefined,
): string | null {
  if (!loc || typeof loc.href !== 'string' || !loc.href) return null;
  let url: URL;
  try {
    url = new URL(loc.href);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  let cookie = '';
  try {
    cookie = doc.cookie ?? '';
  } catch {
    // Restricted embed or sandboxed document.
  }
  const stored = telemetryEnabled({ search: '', cookie, gpc: false }) === next;
  const existing = url.searchParams.get('telemetry');
  if (!stored) {
    url.searchParams.set('telemetry', next ? 'on' : 'off');
  } else if (existing !== null) {
    url.searchParams.delete('telemetry');
  } else {
    return null;
  }
  const rawPath = url.pathname.replace(/^\/{2,}/, '/');
  const safePath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const nextPath = `${safePath}${url.search}${url.hash}`;
  const curRawPath = String(loc.pathname ?? '/').replace(/^\/{2,}/, '/');
  const curSafePath = curRawPath.startsWith('/') ? curRawPath : `/${curRawPath}`;
  const curPath = `${curSafePath}${loc.search ?? ''}${loc.hash ?? ''}`;
  return nextPath === curPath ? null : nextPath;
}

const panel: Panel = {
  id: 'telemetry-notice',
  area: 'bottom-right',
  order: 20,
  mount({ api, el, toast }) {
    const store = safeStorage(api.storage);
    const gpc = api.gpc ?? browserGpc();
    let enabled = gpc ? false : (api.telemetry ?? telemetryEnabled());
    let dismissed = store.getItem(TELEMETRY_DISMISSED_KEY) === '1';
    let open = !gpc && enabled && !dismissed;

    const doc = el.ownerDocument;
    let styleAcquired = true;
    acquireStyle(doc);

    const cardId = uid('privacy');
    const status = h('p', { id: `${cardId}-status`, class: 'aw-privacy-status', tabindex: '-1' });
    const copy = h('p', { class: 'aw-privacy-copy' });
    const note = h('p', { id: `${cardId}-note`, class: 'aw-privacy-note' });
    const toggleBtn = gpc
      ? null
      : h(
          'button',
          {
            type: 'button',
            'data-action': 'toggle',
            'aria-describedby': `${cardId}-status ${cardId}-note`,
          },
          'Turn off',
        );
    const dismissBtn = h('button', { type: 'button', 'data-action': 'dismiss' }, 'Got it');
    const actions = h(
      'div',
      { class: 'aw-row' },
      ...(toggleBtn ? [toggleBtn, dismissBtn] : [dismissBtn]),
    );
    const card = h(
      'div',
      { id: cardId, class: 'aw-privacy-card', role: 'group', 'aria-label': 'Privacy' },
      status,
      copy,
      ...(gpc ? [] : [note]),
      actions,
    );
    const trigger = h(
      'button',
      {
        type: 'button',
        class: 'aw-privacy-trigger',
        'aria-expanded': String(open),
        'aria-controls': cardId,
      },
      'Privacy',
    );
    el.append(card, trigger);

    // Only the automatic first opening is compact. Escape doesn't persist a
    // dismissal, but opening Privacy explicitly always shows full settings.
    const sync = (compact = false) => {
      trigger.hidden = compact;
      card.hidden = !open;
      setText(
        note,
        compact
          ? 'Turning telemetry off reloads the page.'
          : 'Changing this reloads the page so browser crash reporting updates too.',
      );
      setAttr(trigger, 'aria-expanded', String(open));
      if (compact) {
        setText(status, 'Telemetry: On by default');
        setText(copy, 'Sends performance, errors, device class, game events and your world link.');
      } else if (gpc) {
        setText(status, 'Telemetry: Off (Global Privacy Control)');
        setText(copy, 'Telemetry is off because Global Privacy Control is active in your browser.');
      } else if (enabled) {
        setText(status, 'Telemetry: On');
        setText(
          copy,
          'Telemetry is on by default to keep Arcward fast and stable. Reports include performance, errors, crashes, device class, gameplay events, a random session ID and your world link (including ring name and position). We don’t store account IDs or IP addresses in telemetry.',
        );
      } else {
        setText(status, 'Telemetry: Off');
        setText(
          copy,
          'Performance and error telemetry is off. Errors still print in your local developer console.',
        );
      }
      if (toggleBtn) setText(toggleBtn, enabled ? 'Turn off' : 'Turn on');
      setText(dismissBtn, dismissed ? 'Close' : 'Got it');
    };

    let destroyed = false;

    trigger.addEventListener('click', () => {
      if (destroyed) return;
      open = !open;
      sync();
      if (open) status.focus();
    });

    const onElKeyDown = (e: KeyboardEvent) => {
      if (destroyed || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Escape' || !open || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      open = false;
      sync();
      trigger.focus();
    };
    el.addEventListener('keydown', onElKeyDown);

    dismissBtn.addEventListener('click', () => {
      if (destroyed) return;
      dismissed = true;
      store.setItem(TELEMETRY_DISMISSED_KEY, '1');
      open = false;
      sync();
      trigger.focus();
    });

    toggleBtn?.addEventListener('click', () => {
      if (destroyed) return;
      const next = !enabled;
      enabled = next;
      dismissed = true;
      store.setItem(TELEMETRY_DISMISSED_KEY, '1');
      sync();
      toast(next ? 'Telemetry turned on — reloading…' : 'Telemetry turned off — reloading…');
      if (api.setTelemetryConsent) {
        api.setTelemetryConsent(next);
      } else {
        setTelemetry(next);
        const win = doc.defaultView;
        const loc = win?.location ?? (typeof location !== 'undefined' ? location : undefined);
        const hist = win?.history ?? (typeof history !== 'undefined' ? history : undefined);
        const nextPath = syncTelemetryUrl(next, doc, loc);
        if (api.reload) {
          if (nextPath !== null && hist && typeof hist.replaceState === 'function') {
            try {
              hist.replaceState(hist.state, '', nextPath);
            } catch {
              // Ignore opaque/sandboxed origins that block replaceState.
            }
          }
          api.reload();
        } else if (nextPath !== null) {
          try {
            loc?.assign?.(nextPath);
          } catch {
            // Ignore navigation failures in restricted embeds.
          }
        } else {
          try {
            loc?.reload?.();
          } catch {
            // Ignore reload failures in restricted embeds.
          }
        }
      }
    });

    sync(open);
    return {
      destroy() {
        if (destroyed) return;
        destroyed = true;
        el.removeEventListener('keydown', onElKeyDown);
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;
