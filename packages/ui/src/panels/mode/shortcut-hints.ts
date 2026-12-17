import { h } from '../../dom.ts';
import type { UiApi, UiState } from '../../types.ts';

const HINT_CSS = `.aw-p-mode .aw-key-peek {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  max-width: min(26em, calc(100dvw - 48px));
  padding-block: .4em;
  font-size: .88em;
  pointer-events: none;
}
.aw-key-peek span { white-space: nowrap }
.aw-key-peek kbd {
  display:inline-block;
  padding: 1px 5px;
  border: 1px solid var(--aw-control-line);
  border-radius: 4px;
  background: var(--aw-control-bg);
  font: inherit;
  font-weight: 650;
}
`;

/** Observe Alt without consuming it. Input capture still owns pointer release and relock. */
export function attachShortcutHints(
  host: HTMLElement,
  state: UiState,
  api: UiApi,
  blocked: () => boolean,
): () => void {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  if (!win || !doc.addEventListener) return () => {};
  let timer: number | undefined;
  let strip: HTMLElement | undefined;
  const hide = () => {
    win.clearTimeout(timer);
    timer = undefined;
    strip?.remove();
    strip = undefined;
  };
  const show = () => {
    timer = undefined;
    if (blocked() || doc.hidden) return;
    const rows: [string, string][] = [];
    if (state.mode === 'fly') {
      if (api.setFlySpeedLog10 || api.adjustFlySpeedDecade) {
        rows.push(['PgUp / PgDn', '×10 / ÷10']);
        if (api.setFlySpeedLog10) rows.push(['Home', '10 m/s']);
      }
    } else {
      rows.push(['F', 'Fly'], ['E', 'Survey']);
    }
    if (api.setCraftTier) rows.push(['G', 'Cycle craft']);
    rows.push(['H', 'Clean view'], ['?', 'Help']);
    strip = h(
      'div',
      { class: 'aw-key-peek', 'data-role': 'shortcut-hints' },
      h('style', {}, HINT_CSS),
      ...rows.map(([key, label]) => h('span', {}, h('kbd', {}, key), ` ${label}`)),
    );
    host.prepend(strip);
  };
  const down = (event: KeyboardEvent) => {
    if (event.code !== 'AltLeft' && event.code !== 'AltRight') {
      if (!event.repeat) hide();
      return;
    }
    if (
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.getModifierState('AltGraph') ||
      event.key === 'AltGraph' ||
      blocked() ||
      timer !== undefined ||
      strip
    )
      return;
    timer = win.setTimeout(show, 240);
  };
  const up = (event: KeyboardEvent) => {
    if (event.code === 'AltLeft' || event.code === 'AltRight') hide();
  };
  const events = new AbortController();
  const options = { capture: true, passive: true, signal: events.signal };
  win.addEventListener('keydown', down, options);
  win.addEventListener('keyup', up, options);
  win.addEventListener('blur', hide, options);
  win.addEventListener('pointerdown', hide, options);
  doc.addEventListener('visibilitychange', hide, options);
  doc.addEventListener('focusin', hide, options);
  return () => {
    events.abort();
    hide();
  };
}
