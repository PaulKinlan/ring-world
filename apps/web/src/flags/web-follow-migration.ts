// ?flags=follow-migration (task web-follow-migration, #4948, idea G8, design 58): join a herd
// for a ring year. A card lists the journey's stages with their windows in your local time, a
// marker shows where the herd is, each stage you are there for becomes a pinned journal page,
// and the journey ends on a last page with a postcard offer. Off by default. The code stays
// behind a dynamic import, so the default page pays nothing for it.
import type { FollowMigrationController } from '../follow-migration/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const FOLLOW_MIGRATION_WEB_FLAG = 'follow-migration';

const flag: FeatureFlag = {
  name: FOLLOW_MIGRATION_WEB_FLAG,
  task: 'web-follow-migration',
  defaultEnabled: false,
  turnsOn:
    'Follow the migration: join a herd for a ring year, see each stage and its window in local time, a herd marker and next-stage waypoint, journal pages for stages you were there for, and a last page',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: FollowMigrationController | undefined;
    void import('../follow-migration/boot.ts').then(
      ({ attachFollowMigration }) => {
        if (stopped) return;
        controller = attachFollowMigration(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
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
