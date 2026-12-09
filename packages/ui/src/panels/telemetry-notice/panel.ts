// Telemetry notice (docs/design/32, decision 2026-12-08-telemetry-on-by-default):
// Non-blocking first-run notice plus a persistent Privacy trigger that survives "Got it"
// dismissal and reloads so players can turn telemetry off or back on at any time.
import { setTelemetry, telemetryEnabled } from '@arcward/obs';
import { h, setAttr, setText, uid } from '../../dom.ts';
import type { Panel } from '../../types.ts';

export const TELEMETRY_DISMISSED_KEY = 'arcward.ui.telemetryNoticeDismissed';

const CSS = `
.aw-panel.aw-p-telemetry-notice {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.45em;
  padding: 0;
  border-radius: 999px;
  max-width: min(24em, calc(100dvw - 24px));
}
.aw-panel.aw-p-telemetry-notice:has(.aw-privacy-card:not([hidden])) {
  padding: 0.78em 0.92em;
  border-radius: var(--aw-radius);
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
.aw-privacy-card[hidden] { display: none; }
.aw-privacy-status {
  margin: 0 0 0.35em;
  font-weight: 600;
  color: var(--aw-text);
}
.aw-privacy-copy,
.aw-privacy-note {
  margin: 0 0 0.45em;
  color: var(--aw-text);
  line-height: 1.42;
}
.aw-privacy-note {
  font-size: 0.92em;
  color: var(--aw-dim);
}
@media (prefers-contrast: more) {
  .aw-p-telemetry-notice .aw-privacy-trigger { border: 1.5px solid var(--aw-control-line); }
}
@media (forced-colors: active) {
  .aw-p-telemetry-notice .aw-privacy-trigger {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
}
`;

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

function syncTelemetryUrl(next: boolean, doc: Document, loc: Location): string | null {
  let url: URL;
  try {
    url = new URL(loc.href);
  } catch {
    return null;
  }
  let cookie = '';
  try {
    cookie = doc.cookie;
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
  const nextPath = `${url.pathname}${url.search}${url.hash}`;
  const curPath = `${loc.pathname}${loc.search}${loc.hash}`;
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

    const style = h('style', {}, CSS);
    const cardId = uid('privacy');
    const heading = h('h2', {}, 'Privacy');
    const status = h('p', { class: 'aw-privacy-status' });
    const copy = h('p', { class: 'aw-privacy-copy' });
    const note = h(
      'p',
      { class: 'aw-privacy-note' },
      'Changing this reloads the page so browser crash reporting updates too.',
    );
    const toggleBtn = gpc
      ? null
      : h('button', { type: 'button', 'data-action': 'toggle' }, 'Turn off');
    const dismissBtn = h('button', { type: 'button', 'data-action': 'dismiss' }, 'Got it');
    const actions = h(
      'div',
      { class: 'aw-row' },
      ...(toggleBtn ? [toggleBtn, dismissBtn] : [dismissBtn]),
    );
    const card = h(
      'div',
      { id: cardId, class: 'aw-privacy-card' },
      heading,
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
    el.append(style, card, trigger);

    const sync = () => {
      card.hidden = !open;
      setAttr(trigger, 'aria-expanded', String(open));
      if (gpc) {
        setText(status, 'Telemetry: Off (Global Privacy Control)');
        setText(copy, 'Telemetry is off because Global Privacy Control is active in your browser.');
      } else if (enabled) {
        setText(status, 'Telemetry: On');
        setText(
          copy,
          'Performance and error telemetry is on by default so we can keep Arcward fast and stable. No accounts, personal data, or IP addresses are stored.',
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
    });

    const onElKeyDown = (e: KeyboardEvent) => {
      if (destroyed || e.key !== 'Escape' || !open) return;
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
        const win = el.ownerDocument.defaultView;
        const loc = win?.location ?? location;
        const hist = win?.history ?? history;
        const nextPath = syncTelemetryUrl(next, el.ownerDocument, loc);
        if (api.reload) {
          if (nextPath !== null) {
            try {
              hist.replaceState(hist.state, '', nextPath);
            } catch {
              // Ignore opaque/sandboxed origins that block replaceState.
            }
          }
          api.reload();
        } else if (nextPath !== null) {
          loc.assign(nextPath);
        } else {
          loc.reload();
        }
      }
    });

    sync();
    return {
      destroy() {
        destroyed = true;
        el.removeEventListener('keydown', onElKeyDown);
      },
    };
  },
};

export default panel;
