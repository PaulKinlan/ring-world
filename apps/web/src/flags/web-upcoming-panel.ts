// ?flags=ring-alerts (task web-upcoming-panel, #4905, design 46, idea W6 "The ring keeps
// time"): an "Upcoming" panel that lists what is about to happen at the places you watch
// (eclipses, first light, season turns, storms), with times on your own clock and a button to
// set a waypoint. Watched places are saved in this browser; nothing is sent anywhere.
// Notifications (task web-ring-alerts, #4907) are the same flag: a "Notify me" button on each
// line and a "Notifications" section. The browser's permission prompt appears only after a
// press; the server gets a push subscription, a time and one fixed sentence.
import { obs } from '@arcward/obs';
import type { RingAlertsController } from '../ring-alerts/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { UpcomingAlerts, UpcomingController } from '../upcoming/boot.ts';

export const RING_ALERTS_FLAG = 'ring-alerts';

/** The controller's methods as plain functions, so they can be spread into an options object. */
function bind(alerts: RingAlertsController): UpcomingAlerts {
  return {
    kinds: () => alerts.kinds(),
    press: (line) => alerts.press(line),
    lines: (lines, ring) => alerts.lines(lines, ring),
    watched: (place) => alerts.watched(place),
    onChange: (redraw) => alerts.onChange(redraw),
    stop: () => alerts.stop(),
  };
}

const flag: FeatureFlag = {
  name: RING_ALERTS_FLAG,
  task: 'web-upcoming-panel',
  turnsOn:
    'Upcoming: a list of what is about to happen at the places you watch (eclipses, first light, season turns, storms) in your local time, with a button to set a waypoint, and "Notify me" for notifications when the game is closed (needs ring-real-time)',
  apply(app) {
    let stopped = false;
    let controller: UpcomingController | undefined;
    void Promise.all([
      import('../upcoming/boot.ts'),
      import('../ring-alerts/boot.ts'),
      import('../ring-alerts/section.ts'),
    ]).then(
      ([{ attachUpcoming }, { createRingAlerts }, { mountRingAlertsSection }]) => {
        if (stopped) return;
        const alerts = createRingAlerts();
        const section = mountRingAlertsSection(document, alerts, (text) => {
          const status = controller?.element.querySelector('[role=status]');
          if (status) status.textContent = text;
        });
        alerts.onChange(() => section.update());
        controller = attachUpcoming(app, { alerts: { ...bind(alerts), element: section.element } });
      },
      (err: unknown) => {
        if (!stopped) obs.error(err, { kind: 'flag.apply', flag: RING_ALERTS_FLAG });
      },
    );
    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
