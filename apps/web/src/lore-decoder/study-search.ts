import {
  ensureGeneratorForSpec,
  needsWorldGeneratorLoad,
  planExpedition,
  ringContext,
} from '@arcward/worldgen';
import { resolveReachableJourneyClue } from './journey-clue.ts';

export type StudyRequest = Omit<Parameters<typeof resolveReachableJourneyClue>[0], 'ctx'> & {
  readonly findClue: boolean;
  readonly planRegion: boolean;
};

export async function searchStudy(request: StudyRequest) {
  const { spec, history, anchorPos } = request;
  if (needsWorldGeneratorLoad(spec)) await ensureGeneratorForSpec(spec);
  const ctx = ringContext(spec);
  return {
    expedition: request.planRegion ? planExpedition(ctx, history, anchorPos) : undefined,
    clue: request.findClue ? resolveReachableJourneyClue({ ...request, ctx }) : null,
  };
}

export type StudyResult = Awaited<ReturnType<typeof searchStudy>>;
