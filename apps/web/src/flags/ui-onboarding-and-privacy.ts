// ?flags=ui-onboarding-and-privacy: mounts @arcward/ui (including first-run telemetry
// notice, contextual onboarding hints, and survey reticle) over the walking skeleton.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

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

    void Promise.all([
      import('@arcward/core'),
      import('@arcward/light'),
      import('@arcward/obs'),
      import('@arcward/ringspec'),
      import('@arcward/ui'),
      import('../world.ts'),
    ])
      .then(([core, light, obsPkg, ringspec, uiPkg, world]) => {
        if (stopped) return;
        const root = document.createElement('div');
        root.id = 'arcward-ui';
        root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10';
        document.body.append(root);

        let lastPos =
          world.placeFromAddress(spec, app.address)?.pos ??
          core.fromAbsS(0, spec.circumferenceM, 0, 0);
        const dayLen = light.dayLengthS(spec);
        const presets = Object.keys(ringspec.presets).map((id) => ({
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
            dayFraction: app.address.t ?? light.dayFractionAt(spec, core.absS(lastPos), 0),
            timeScale: 1,
            mode: 'walk',
            survey: null,
          },
          setTimeScale(x) {
            app.sim?.send({ v: core.PROTOCOL_VERSION, type: 'setTimeScale', x });
          },
          setTimeOfDay(fraction) {
            const timeS = light.timeForDayFraction(spec, core.absS(lastPos), fraction);
            app.sim?.send({ v: core.PROTOCOL_VERSION, type: 'setTime', timeS });
          },
          setMode(mode) {
            app.sim?.send({ v: core.PROTOCOL_VERSION, type: 'setMode', mode });
          },
          setTelemetryConsent(on) {
            obsPkg.setTelemetry(on);
            const stored = obsPkg.telemetryEnabled({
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
          const address = world.addressFromView(spec, app.address, m);
          ui.update({
            address,
            dayFraction: light.dayFractionAt(spec, core.absS(m.pos), m.timeS),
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
