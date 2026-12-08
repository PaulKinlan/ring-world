// ?flags=ui-onboarding-and-privacy: mounts @arcward/ui (including first-run telemetry
// notice, contextual onboarding hints, and survey reticle) over the walking skeleton.
import { absS, fromAbsS, PROTOCOL_VERSION } from '@arcward/core';
import { obs, setTelemetry, telemetryEnabled } from '@arcward/obs';
import { presets as ringPresets } from '@arcward/ringspec';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { addressFromView, placeFromAddress } from '../world.ts';

function labelPreset(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

const flag: FeatureFlag = {
  name: 'ui-onboarding-and-privacy',
  task: 'ui-onboarding-and-privacy',
  turnsOn: 'Arcward overlay with onboarding hints, survey reticle and telemetry notice',
  apply(app) {
    const spec = app.spec;
    if (!spec) return undefined;
    // Capture arrival before throttled view messages populate app.address.sector.
    const arrival = app.address.sector !== undefined ? 'shared' : 'fresh';
    let stopped = false;
    let teardown: (() => void) | undefined;

    void Promise.all([import('@arcward/light'), import('@arcward/ui')])
      .then(([light, uiPkg]) => {
        if (stopped) return;
        const root = document.createElement('div');
        root.id = 'arcward-ui';
        root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
        document.body.append(root);

        let lastPos =
          placeFromAddress(spec, app.address)?.pos ?? fromAbsS(0, spec.circumferenceM, 0, 0);
        const dayLen = light.dayLengthS(spec);
        const presets = Object.keys(ringPresets).map((id) => ({
          id,
          name: labelPreset(id),
        }));

        const ui = uiPkg.mountUi(root, {
          presets,
          dev: import.meta.env.DEV,
          telemetry: app.hub.telemetry,
          arrival,
          initial: {
            ring: {
              name: app.address.ring,
              ringClass: spec.ringClass,
              radiusM: spec.radiusM,
              widthM: spec.widthM,
              dayLengthS: dayLen,
              gravityG: spec.gravityG,
            },
            address: app.address,
            dayFraction: app.address.t ?? light.dayFractionAt(spec, absS(lastPos), 0),
            timeScale: 1,
            mode: 'walk',
            survey: null,
          },
          setTimeScale(x) {
            app.sim?.send({ v: PROTOCOL_VERSION, type: 'setTimeScale', x });
          },
          setTimeOfDay(fraction) {
            const timeS = light.timeForDayFraction(spec, absS(lastPos), fraction);
            app.sim?.send({ v: PROTOCOL_VERSION, type: 'setTime', timeS });
          },
          setMode(mode) {
            app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode });
          },
          setTelemetryConsent(on) {
            setTelemetry(on);
            const stored = telemetryEnabled({
              search: '',
              cookie: document.cookie,
              gpc: false,
            });
            if (stored !== on) {
              const url = new URL(location.href);
              url.searchParams.set('telemetry', on ? 'on' : 'off');
              location.assign(url.toString());
              return;
            }
            location.reload();
          },
        });

        app.hub.addSink(ui.sink);
        const offView = app.sim?.on('view', (m) => {
          lastPos = m.pos;
          const address = addressFromView(spec, app.address, m);
          ui.update({
            address,
            dayFraction: light.dayFractionAt(spec, absS(m.pos), m.timeS),
            mode: m.mode,
          });
        });
        const offSurvey = app.sim?.on('survey', (m) => {
          const { v: _v, type: _t, ...result } = m;
          ui.update({ survey: result });
        });

        teardown = () => {
          offSurvey?.();
          offView?.();
          app.hub.removeSink(ui.sink);
          ui.destroy();
          root.remove();
        };
      })
      .catch((e) => {
        obs.error(e, { kind: 'flag.apply', flag: 'ui-onboarding-and-privacy' });
      });

    return () => {
      stopped = true;
      teardown?.();
    };
  },
};

export default flag;
