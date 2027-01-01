import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';
import type { StudyRequest } from './study-search.ts';

bootstrapSeededWorker(async () => {
  const { searchStudy } = await import('./study-search.ts');
  self.onmessage = async ({ data }: MessageEvent<StudyRequest>) => {
    try {
      self.postMessage(await searchStudy(data));
    } catch {
      self.postMessage(null);
    }
  };
});
