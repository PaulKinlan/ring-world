// Headless world perception, navigation, locomotion, and topo-card MCP handlers.
import {
  type AgentNavMode,
  type AgentScoutGoal,
  observeSurroundings,
  runAutopilotSimulation,
  scoutCandidates,
} from '@arcward/sim';
import { describeHabitatGeometry } from '../habitat.ts';
import { aliasRingKey } from '../id-alias.ts';
import { sampleLocalGridFast } from '../local-grid.ts';
import { listNearbyLandmarks, type NearbyLandmarkCategory, planRoute } from '../navigation.ts';
import { classifyWorldAccess, emitAgentPresencePose } from '../presence-hook.ts';
import { buildHabitatProfile } from '../profile.ts';
import { renderTopoCard, type TopoCardView } from '../topo-card.ts';
import { MCP_MAX_MOVE_DURATION_S } from '../types.ts';
import { createHeadlessWalkSystem } from '../world-session.ts';
import {
  finiteOpt,
  type Handler,
  invalidParams,
  okResult,
  parseNavigationTarget,
  presenceId,
  VALID_NAV_MODES,
  VALID_SCOUT_GOALS,
  withSession,
} from './common.ts';

export const sessionToolHandlers = {
  observe_surroundings: withSession(
    true,
    async (args, { ringKey, session, identity, env, opts }) => {
      const surroundings = observeSurroundings(session.world, {
        ctx: session.runtime.ctx,
        ground: session.runtime.ground,
        water: null,
        radiusM: finiteOpt(args.radiusM),
        maxItems: finiteOpt(args.maxItems),
      });
      const habitat = describeHabitatGeometry(session.runtime.spec, surroundings.pose.pos);
      if (opts.verifiedAgent && classifyWorldAccess(args) === 'shared') {
        await emitAgentPresencePose(
          {
            ringKey: session.canonicalRingKey,
            authorId: presenceId(identity.authorId),
            mode: 'walk',
            pos: surroundings.pose.pos,
            yawRad: (surroundings.pose.yawDeg * Math.PI) / 180,
            pitchRad: (surroundings.pose.pitchDeg * Math.PI) / 180,
            circumferenceM: session.runtime.spec.circumferenceM,
          },
          env,
          opts.onAgentPose,
        );
      }
      return okResult({
        ringKey,
        canonicalRingKey: session.canonicalRingKey,
        authorId: identity.authorId,
        habitat,
        surroundings,
      });
    },
  ),

  list_nearby_landmarks: withSession(false, (args, { ringKey, session }) => {
    const rawCat = typeof args.category === 'string' ? args.category : 'all';
    const validCat: NearbyLandmarkCategory =
      rawCat === 'landmark' || rawCat === 'overlook' || rawCat === 'shoreline' || rawCat === 'river'
        ? rawCat
        : 'all';
    const landmarks = listNearbyLandmarks(session, {
      radiusM: finiteOpt(args.radiusM),
      maxItems: finiteOpt(args.maxItems),
      category: validCat,
    });
    const habitat = describeHabitatGeometry(session.runtime.spec, session.footPos);
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      habitat,
      landmarks,
    });
  }),

  plan_route: withSession(false, (args, { ringKey, session }) => {
    const targetRes = parseNavigationTarget(args.target, 10_000);
    if (!targetRes.ok) return targetRes.outcome;
    const route = planRoute(session, targetRes.value, finiteOpt(args.steps) ?? 12, {
      avoidWindowStrips: args.avoidWindowStrips === true,
    });
    const habitat = describeHabitatGeometry(session.runtime.spec, session.footPos);
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      habitat,
      route,
    });
  }),

  get_habitat_profile: withSession(false, (_args, { ringKey, session }) => {
    const profile = buildHabitatProfile(session.runtime.spec, session.footPos);
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      profile,
    });
  }),

  sample_local_grid: withSession(false, (args, { ringKey, session }) => {
    const grid = sampleLocalGridFast(session.world, {
      size: finiteOpt(args.size),
      stepM: finiteOpt(args.stepM),
      ctx: session.runtime.ctx,
      ground: session.runtime.ground,
      water: null,
    });
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      grid,
    });
  }),

  scout_for: withSession(false, (args, { ringKey, session }) => {
    const goal = typeof args.goal === 'string' ? args.goal : '';
    if (!VALID_SCOUT_GOALS.has(goal)) {
      return invalidParams(
        'goal must be one of overlook, waterfall, ruin, transit, rim_cascade, nearest_explorer',
      );
    }
    const candidates = scoutCandidates(session.world, goal as AgentScoutGoal, {
      ctx: session.runtime.ctx,
      ground: session.runtime.ground,
      water: null,
      radiusM: finiteOpt(args.radiusM),
      maxItems: finiteOpt(args.maxItems),
    });
    return okResult({
      ringKey,
      goal,
      candidates,
    });
  }),

  move_to: withSession(true, async (args, { ringKey, session, identity, env, opts }) => {
    const targetRes = parseNavigationTarget(args.target, 2_000);
    if (!targetRes.ok) return targetRes.outcome;

    const mode: AgentNavMode =
      typeof args.mode === 'string' && VALID_NAV_MODES.has(args.mode)
        ? (args.mode as AgentNavMode)
        : 'walk';
    const requestedMaxS = finiteOpt(args.maxDurationS) ?? 10;
    const maxDurationS = Math.max(0.5, Math.min(MCP_MAX_MOVE_DURATION_S, requestedMaxS));
    const walkSystem = createHeadlessWalkSystem(session.runtime.ground);
    const runResult = runAutopilotSimulation(
      session.world,
      [walkSystem],
      {
        target: targetRes.value,
        mode,
        arrivalRadiusM: finiteOpt(args.arrivalRadiusM),
        maxDurationS,
        run: typeof args.run === 'boolean' ? args.run : true,
        ground: session.runtime.ground,
        water: null,
      },
      1 / 20, // 20 Hz headless steps keep Worker CPU < 10 ms even for full 20 s walks
    );
    if (opts.verifiedAgent && classifyWorldAccess(args) === 'shared') {
      await emitAgentPresencePose(
        {
          ringKey: session.canonicalRingKey,
          authorId: presenceId(identity.authorId),
          mode,
          pos: runResult.finalPos,
          yawRad: (runResult.surroundings.pose.yawDeg * Math.PI) / 180,
          pitchRad: (runResult.surroundings.pose.pitchDeg * Math.PI) / 180,
          circumferenceM: session.runtime.spec.circumferenceM,
        },
        env,
        opts.onAgentPose,
      );
    }
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      authorId: identity.authorId,
      move: runResult,
    });
  }),

  render_topo_card: withSession(true, (args, { ringKey, session }) => {
    const view: TopoCardView = args.view === 'horizon' ? 'horizon' : 'topdown';
    const radiusM = finiteOpt(args.radiusM);
    const surroundings =
      view === 'horizon'
        ? observeSurroundings(session.world, {
            ctx: session.runtime.ctx,
            ground: session.runtime.ground,
            water: null,
            radiusM: radiusM ?? 1_200,
            maxItems: 24,
          })
        : null;
    const card = renderTopoCard(session.world, {
      view,
      radiusM,
      widthPx: finiteOpt(args.widthPx),
      heightPx: finiteOpt(args.heightPx),
      ctx: session.runtime.ctx,
      ground: session.runtime.ground,
      water: null,
      radar: surroundings?.radar,
      pose: surroundings?.pose,
    });
    return okResult(
      {
        ringKey: aliasRingKey(ringKey),
        view: card.view,
        widthPx: card.widthPx,
        heightPx: card.heightPx,
        radiusM: card.radiusM,
        mimeType: card.mimeType,
        habitat: card.habitat,
        svg: card.svg,
      },
      card.svg,
    );
  }),
} satisfies Record<string, Handler>;
