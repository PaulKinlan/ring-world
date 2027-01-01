import { seedWorkerDetmath } from '../integration/detmath-seed.ts';
import studyUrl from '../models/site-worker.ts?worker&url';
import { createTrustedModuleWorker } from '../skeleton/trusted-types.ts';
import type { StudyRequest, StudyResult } from './study-search.ts';

/** Each study owns its cold worldgen context only until the result arrives. */
export function startStudySearch(
  request: StudyRequest,
  complete: (result: StudyResult | null) => void,
): (() => void) | null {
  let worker: Worker | undefined;
  const cancel = () => {
    worker?.terminate();
    worker = undefined;
  };
  const finish = (result: StudyResult | null) => {
    if (!worker) return;
    cancel();
    complete(result);
  };
  try {
    worker = seedWorkerDetmath(createTrustedModuleWorker(studyUrl, 'lore-study'));
    worker.onmessage = (event: MessageEvent<StudyResult | null>) => finish(event.data);
    worker.onerror = worker.onmessageerror = () => finish(null);
    worker.postMessage(request);
    return cancel;
  } catch {
    cancel();
    return null;
  }
}
