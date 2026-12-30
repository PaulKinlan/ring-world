// The Worker entry (wrangler.jsonc `main`). A Workers module may export only handlers and
// Durable Object classes, so the package's public API lives in index.ts instead.
import { handleInboundEmail } from './email/inbound.ts';
import type { Env } from './env.ts';
import { purgeFabric } from './fabric/store.ts';
import { withHeaders } from './headers.ts';
import { json } from './lib/body.ts';
import { telemetryDb, worldDb } from './lib/d1.ts';
import { purgeModerationHistory } from './lib/moderation-retention.ts';
import { purgeRawTelemetry } from './lib/telemetry-retention.ts';
import { PUSH_CRON, runDuePush } from './push/sender.ts';
import { route } from './router.ts';
import { purgeExpiredSignalFires } from './signal-fires/store.ts';

export { RegionShardDO } from './presence-do/region-shard-do.ts';
export { RingPresenceDO } from './presence-do/ring-presence-do.ts';
export { RingRepairsDO } from './ring-repairs/notices.ts';

async function purgeTelemetryDb(db: D1Database, which: 'obs' | 'preview', nowMs: number) {
  const res = await purgeRawTelemetry(db, nowMs);
  console.log(JSON.stringify({ arcward: 'telemetry-retention', db: which, ...res }));
}

async function purgeModerationDb(db: D1Database, which: 'world' | 'preview', nowMs: number) {
  const res = await purgeModerationHistory(db, nowMs);
  if (
    res.deleted.player_reports > 0 ||
    res.deleted.moderation_actions > 0 ||
    res.truncated.length > 0 ||
    res.failed.length > 0
  ) {
    console.log(JSON.stringify({ arcward: 'moderation-retention', db: which, ...res }));
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let response: Response;
    try {
      response = await route(request, env);
    } catch (e) {
      console.error(JSON.stringify({ arcward: 'collector-error', error: String(e) }));
      response = json({ error: 'internal error' }, 500);
    }
    return withHeaders(response, request, env);
  },
  // Inbound mail for arcward.app: Email Routing's catch-all sends it here, and each
  // address forwards to the destination set at /admin/email (src/email/inbound.ts).
  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    await handleInboundEmail(message, worldDb(env));
  },
  // Two schedules (wrangler.jsonc `triggers.crons`), told apart by `controller.cron`:
  //   - `*/5 * * * *`: send the timed notifications that are due (src/push/sender.ts, #4906, #5419);
  //   - `0 * * * *`: clear burnt-out signal fires (src/signal-fires/store.ts, #4927) and delete expired
  //     raw telemetry (7d spans, 30d other tables; src/lib/telemetry-retention.ts, #5917, #6166).
  //     Previews get no schedule, so production also purges the preview database it can read.
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (controller.cron === PUSH_CRON) {
      try {
        await runDuePush(env, controller.scheduledTime);
      } catch (e) {
        console.error(JSON.stringify({ arcward: 'push-run-error', error: String(e) }));
      }
      return;
    }
    const world = worldDb(env);
    const telemetry = telemetryDb(env);
    ctx.waitUntil(
      purgeExpiredSignalFires(world).catch((e) => {
        console.error(JSON.stringify({ arcward: 'collector-scheduled-error', error: String(e) }));
      }),
    );
    const nowMs = controller.scheduledTime;
    // Leave an hour for jobs reserved just before UTC midnight to settle. Previews
    // have no cron; the day-leading primary key also bounds each cleanup scan.
    const keepFrom = new Date(nowMs - 3_600_000).toISOString().slice(0, 10);
    for (const db of new Set([world, env.OBS_DB_PREVIEW])) {
      if (!db) continue;
      ctx.waitUntil(
        db
          .prepare(
            'DELETE FROM sidekick_build_daily WHERE rowid IN (SELECT rowid FROM sidekick_build_daily WHERE day < ? LIMIT 10000)',
          )
          .bind(keepFrom)
          .run()
          .catch((e) => {
            // As with moderation, a preview may not have this migration yet.
            if (/no such table: sidekick_build_daily/i.test(String(e))) return;
            console.error(JSON.stringify({ arcward: 'build-retention-error', error: String(e) }));
          }),
      );
    }
    for (const db of new Set([world, env.OBS_DB_PREVIEW])) {
      if (!db) continue;
      ctx.waitUntil(
        purgeFabric(db, nowMs).catch((e) => {
          // A preview database may not have this migration yet.
          if (/no such table: fabric_/i.test(String(e))) return;
          console.error(JSON.stringify({ arcward: 'fabric-retention-error', error: String(e) }));
        }),
      );
    }
    const logRetentionError = (e: unknown) => {
      console.error(JSON.stringify({ arcward: 'telemetry-retention-error', error: String(e) }));
    };
    ctx.waitUntil(purgeTelemetryDb(telemetry, 'obs', nowMs).catch(logRetentionError));
    ctx.waitUntil(
      purgeModerationDb(world, 'world', nowMs).catch((e) => {
        console.error(JSON.stringify({ arcward: 'moderation-retention-error', error: String(e) }));
      }),
    );
    const previewTelemetry = env.TELEMETRY_DB_PREVIEW ?? env.OBS_DB_PREVIEW;
    if (previewTelemetry && previewTelemetry !== telemetry) {
      ctx.waitUntil(purgeTelemetryDb(previewTelemetry, 'preview', nowMs).catch(logRetentionError));
    }
    if (env.OBS_DB_PREVIEW && env.OBS_DB_PREVIEW !== world && env.OBS_DB_PREVIEW !== telemetry) {
      ctx.waitUntil(
        purgeModerationDb(env.OBS_DB_PREVIEW, 'preview', nowMs).catch((e) => {
          console.error(
            JSON.stringify({ arcward: 'moderation-retention-error', error: String(e) }),
          );
        }),
      );
    }
  },
} satisfies ExportedHandler<Env>;
