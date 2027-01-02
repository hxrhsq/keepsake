import type { AiServiceInfo } from '../../src/services/aiService';

/** For engines in tests that start after the user has been told who receives their words. */
export const GEMINI: AiServiceInfo = {
  name: 'Google Gemini',
  dataNotice: 'Stub notice.',
  seesPhotos: true,
};
