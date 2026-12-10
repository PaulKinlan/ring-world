// Dormant synoptic barometer, storm-front & precipitation forecast HUD (`?flags=weather-precip`).
// Starts completely hidden (`el.hidden = true`, zero DOM nodes, zero `<style>` tags, zero work).
// Zero `innerHTML`; complies with WCAG 2.2 AA (>= 4.5:1), `forced-colors`, `prefers-reduced-motion`,
// `--aw-scale`, and Clean View (`.aw-clean`).
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import {
  deriveStormSeverity,
  formatPressureReadout,
  formatStormProximity,
  formatWindReadout,
  type NormalizedWeatherHudDetail,
  normalizeWeatherHudDetail,
  pressureFraction,
  WEATHER_PRECIP_HUD_ACTION_EVENT,
  WEATHER_PRECIP_HUD_EVENT,
  WEATHER_PRECIP_HUD_READY_EVENT,
  type WeatherHudActionDetail,
} from './types.ts';

export const WEATHER_HUD_CSS = `
.aw-panel.aw-p-weather-hud {
  min-width: 14.5em;
  max-width: min(19.5em, calc(100vw - 24px));
  max-width: min(19.5em, calc(100dvw - 24px));
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.52em 0.74em;
  border-radius: var(--aw-radius, 0.8em);
  background: #0e1420;
  background-color: #0e1420;
  color: #f4f7fc;
  border: 1px solid #6b88b0;
  font-size: calc(0.84rem * clamp(0.75, var(--aw-scale, 1), 2));
}
.aw-panel.aw-p-weather-hud[hidden],
html.aw-clean .aw-panel.aw-p-weather-hud,
body.aw-clean .aw-panel.aw-p-weather-hud,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-weather-hud,
.aw-ui.aw-clean .aw-panel.aw-p-weather-hud,
.aw-clean .aw-panel.aw-p-weather-hud {
  display: none;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-weather-hud,
:where(body:has(.aw-toast.aw-show)) .aw-panel.aw-p-weather-hud {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-weather-hud,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-weather-hud {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-weather-hud {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-panel.aw-p-weather-hud {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-weather-hud,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-weather-hud {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-weather-hud {
  max-height: calc(100dvh - 328px);
}
.aw-p-weather-hud .aw-wh-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.55em;
}
.aw-p-weather-hud .aw-wh-forecast {
  font-size: 0.96em;
  font-weight: 700;
  color: #f4f7fc;
  white-space: nowrap;
}
.aw-p-weather-hud .aw-wh-forecast[data-severity="warning"] {
  color: #ff9f9f;
}
.aw-p-weather-hud .aw-wh-forecast[data-severity="watch"] {
  color: #ffd07b;
}
.aw-p-weather-hud .aw-wh-forecast[data-severity="calm"] {
  color: #7ef2a6;
}
.aw-p-weather-hud .aw-wh-press {
  font-size: 0.82em;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: #cfe0f5;
  white-space: nowrap;
}
.aw-p-weather-hud .aw-wh-meter {
  position: relative;
  height: 0.44em;
  margin-top: 0.38em;
  border-radius: 999px;
  background: #1b2538;
  border: 1px solid #485b7a;
  overflow: hidden;
}
.aw-p-weather-hud .aw-wh-fill {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: 100%;
  transform-origin: left center;
  transform: scaleX(0.7);
  transition: transform 0.12s linear;
  background: #7ef2a6;
}
.aw-p-weather-hud .aw-wh-fill[data-severity="watch"] {
  background: #ffd07b;
}
.aw-p-weather-hud .aw-wh-fill[data-severity="warning"] {
  background: #ff9f9f;
}
.aw-p-weather-hud .aw-wh-meta {
  display: flex;
  justify-content: space-between;
  gap: 0.5em;
  margin-top: 0.36em;
  font-size: 0.78em;
  font-variant-numeric: tabular-nums;
  color: #cfe0f5;
}
.aw-p-weather-hud .aw-wh-sub {
  margin-top: 0.24em;
  font-size: 0.76em;
  font-variant-numeric: tabular-nums;
  color: #c2d4ea;
}
.aw-p-weather-hud .aw-wh-actions {
  display: flex;
  gap: 0.4em;
  margin-top: 0.44em;
}
.aw-ui button.aw-wh-btn,
button.aw-wh-btn {
  min-height: 26px;
  padding: 0.22em 0.55em;
  border-radius: 0.45em;
  border: 1px solid #597299;
  background: #182336;
  background-color: #182336;
  color: #f4f7fc;
  font-size: 0.76em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-wh-btn:hover:not(:disabled),
button.aw-wh-btn:hover:not(:disabled) {
  background: #23334e;
  background-color: #23334e;
  border-color: #93e5ff;
}
.aw-ui button.aw-wh-btn:focus-visible,
button.aw-wh-btn:focus-visible {
  outline: 2px solid #93e5ff;
  outline-offset: 2px;
}
.aw-ui button.aw-wh-btn[aria-pressed="true"],
button.aw-wh-btn[aria-pressed="true"] {
  background: #273752;
  background-color: #273752;
  border-color: #ffd07b;
  color: #ffe3a8;
}
.aw-p-weather-hud .aw-wh-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-weather-hud .aw-wh-fill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-weather-hud,
  .aw-p-weather-hud .aw-wh-meter {
    forced-color-adjust: auto;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-panel.aw-p-weather-hud {
    border-color: Highlight;
  }
  .aw-p-weather-hud .aw-wh-forecast,
  .aw-p-weather-hud .aw-wh-press,
  .aw-p-weather-hud .aw-wh-meta,
  .aw-p-weather-hud .aw-wh-sub {
    color: CanvasText;
  }
  .aw-p-weather-hud .aw-wh-fill {
    forced-color-adjust: none;
    background: Highlight;
  }
  .aw-ui button.aw-wh-btn,
  .aw-ui button.aw-wh-btn:hover:not(:disabled),
  button.aw-wh-btn,
  button.aw-wh-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    background-color: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
  }
  .aw-ui button.aw-wh-btn[aria-pressed="true"],
  .aw-ui button.aw-wh-btn[aria-pressed="true"]:hover:not(:disabled),
  button.aw-wh-btn[aria-pressed="true"],
  button.aw-wh-btn[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    background-color: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-wh-btn:disabled,
  button.aw-wh-btn:disabled {
    background: ButtonFace;
    background-color: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-wh-btn:focus-visible,
  button.aw-wh-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const CSS = WEATHER_HUD_CSS;

const panel: Panel = {
  id: 'weather-hud',
  area: 'bottom-left',
  order: 32,
  mount({ el }) {
    const doc = el.ownerDocument ?? document;
    el.hidden = true;

    let destroyed = false;
    let built = false;
    let muted = false;
    let styleEl: HTMLStyleElement | null = null;
    let forecastEl: HTMLElement | null = null;
    let pressEl: HTMLElement | null = null;
    let meterEl: HTMLElement | null = null;
    let fillEl: HTMLElement | null = null;
    let windEl: HTMLElement | null = null;
    let tempEl: HTMLElement | null = null;
    let subEl: HTMLElement | null = null;
    let scanBtn: HTMLButtonElement | null = null;
    let muteBtn: HTMLButtonElement | null = null;
    let liveEl: HTMLElement | null = null;

    let lastScaleTransform = '';
    let lastAnnounceKey = '';

    const emitAction = (action: WeatherHudActionDetail['action']): void => {
      if (destroyed) return;
      try {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(
            new CustomEvent<WeatherHudActionDetail>(WEATHER_PRECIP_HUD_ACTION_EVENT, {
              detail: { action, muted },
            }),
          );
        }
      } catch {
        // Isolate throwing host listeners so HUD buttons remain responsive.
      }
    };

    const ensureDom = (): void => {
      if (built) return;
      built = true;

      styleEl = h('style', {}, CSS);
      forecastEl = h('span', { class: 'aw-wh-forecast', 'data-severity': 'calm' }, 'Fair Sky');
      pressEl = h('span', { class: 'aw-wh-press' }, '1013 hPa →');
      const head = h('div', { class: 'aw-wh-head' }, forecastEl, pressEl);

      fillEl = h('div', { class: 'aw-wh-fill', 'data-severity': 'calm' });
      meterEl = h(
        'div',
        {
          class: 'aw-wh-meter',
          role: 'meter',
          'aria-label': 'Barometric pressure',
          'aria-valuemin': '950',
          'aria-valuemax': '1040',
          'aria-valuenow': '1013',
          'aria-valuetext': '1013 hPa → Fair Sky',
        },
        fillEl,
      );

      windEl = h('span', { class: 'aw-wh-wind' }, '0 m/s N');
      tempEl = h('span', { class: 'aw-wh-temp' }, '18°C');
      const meta = h('div', { class: 'aw-wh-meta' }, windEl, tempEl);

      subEl = h('div', { class: 'aw-wh-sub' }, 'Clear 0% cloud · Vis 20.0 km');

      scanBtn = h(
        'button',
        { type: 'button', class: 'aw-wh-btn', 'data-action': 'scan-front' },
        'Scan Front',
      ) as HTMLButtonElement;
      muteBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-wh-btn',
          'data-action': 'toggle-mute',
          'aria-pressed': 'false',
        },
        'Alerts On',
      ) as HTMLButtonElement;

      scanBtn.addEventListener('click', () => {
        if (!destroyed) emitAction('scan-front');
      });
      muteBtn.addEventListener('click', () => {
        if (destroyed) return;
        muted = !muted;
        if (muteBtn) {
          setAttr(muteBtn, 'aria-pressed', muted ? 'true' : 'false');
          setText(muteBtn, muted ? 'Alerts Muted' : 'Alerts On');
        }
        emitAction('toggle-mute');
      });

      const actions = h('div', { class: 'aw-wh-actions' }, scanBtn, muteBtn);
      liveEl = h('div', { class: 'aw-wh-live', 'aria-live': 'polite', 'aria-atomic': 'true' });

      el.setAttribute('aria-label', 'Synoptic weather forecast');
      el.append(styleEl, head, meterEl, meta, subEl, actions, liveEl);
    };

    const applySnapshot = (detail: NormalizedWeatherHudDetail): void => {
      if (destroyed) return;
      if (!detail.active || !detail.visible) {
        el.hidden = true;
        return;
      }

      ensureDom();
      el.hidden = false;
      muted = detail.alertsMuted;

      const severity = deriveStormSeverity(detail);
      const pressStr = formatPressureReadout(detail);
      const windStr = formatWindReadout(detail);
      const tempNum = Math.round(detail.tempC) || 0;
      const tempStr = `${tempNum}°C`;
      const proxStr = formatStormProximity(detail);
      const ratio = pressureFraction(detail.pressureHpa, detail.airDensity);

      if (forecastEl) {
        setText(forecastEl, detail.forecastSummary);
        setAttr(forecastEl, 'data-severity', severity);
      }
      if (pressEl) {
        setText(pressEl, pressStr);
      }
      if (meterEl) {
        setAttr(meterEl, 'aria-valuenow', String(Math.round(detail.pressureHpa)));
        setAttr(meterEl, 'aria-valuetext', `${pressStr} ${detail.forecastSummary}`);
      }
      if (fillEl) {
        setAttr(fillEl, 'data-severity', severity);
        const transform = `scaleX(${Number(ratio.toFixed(3))})`;
        if (transform !== lastScaleTransform) {
          fillEl.style.transform = transform;
          lastScaleTransform = transform;
        }
      }
      if (windEl) setText(windEl, windStr);
      if (tempEl) setText(tempEl, tempStr);
      if (subEl) setText(subEl, proxStr);
      if (muteBtn) {
        setAttr(muteBtn, 'aria-pressed', muted ? 'true' : 'false');
        setText(muteBtn, muted ? 'Alerts Muted' : 'Alerts On');
      }

      const announceKey = `${severity}:${detail.frontPhase}:${detail.precipKind}:${muted}`;
      if (liveEl && announceKey !== lastAnnounceKey) {
        lastAnnounceKey = announceKey;
        if (!muted) {
          setText(liveEl, `${detail.forecastSummary}, ${pressStr}`);
        }
      }
    };

    const onWeatherEvent = (ev: Event): void => {
      if (destroyed || !ev || typeof ev !== 'object') return;
      const custom = ev as CustomEvent<unknown>;
      const detail = normalizeWeatherHudDetail(custom.detail);
      if (!detail) return;
      applySnapshot(detail);
    };

    try {
      doc.addEventListener(WEATHER_PRECIP_HUD_EVENT, onWeatherEvent);
    } catch {
      // Isolate minimal host documents without event listener support.
    }
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(WEATHER_PRECIP_HUD_READY_EVENT));
      }
    } catch {
      // Isolate throwing replay listeners on mount.
    }

    return {
      // Strictly event-driven: render() performs zero work during regular UI flushes.
      render() {},
      destroy() {
        if (destroyed) return;
        destroyed = true;
        built = false;
        lastScaleTransform = '';
        lastAnnounceKey = '';
        try {
          doc.removeEventListener(WEATHER_PRECIP_HUD_EVENT, onWeatherEvent);
        } catch {
          // Ignore teardown errors on minimal host documents.
        }
        styleEl?.remove();
        el.replaceChildren();
        el.removeAttribute('aria-label');
        el.hidden = true;
        styleEl = null;
        forecastEl = null;
        pressEl = null;
        meterEl = null;
        fillEl = null;
        windEl = null;
        tempEl = null;
        subEl = null;
        scanBtn = null;
        muteBtn = null;
        liveEl = null;
      },
    };
  },
};

export default panel;
