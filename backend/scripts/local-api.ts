/**
 * Local HTTP wrapper around the Lambda handler, for end-to-end testing with a paid key
 * and production settings. To simply try the app with AI, use docs/LOCAL_AI.md.
 *
 *   (backend/)  npm run dev:api   with GEMINI_API_KEY and
 *               GEMINI_PAID_TIER_CONFIRMED=yes and AI_DAILY_LIMIT_USD in the environment;
 *               paid calls
 *   (root)      VITE_KEEPSAKE_API_BASE_URL=http://127.0.0.1:8787 npm run dev
 *
 * Uses the same validation, rate limiting and model adapter as production. The daily
 * limit is counted in this process, so it starts again when you restart it. The key
 * stays on this machine, never in the browser.
 */
import { createLambdaHandler } from '../src/handler';
import { createModelClient } from '../src/modelClient';
import { createMemorySpendStore } from '../src/spendLimit';
import { serveLocally } from './localServer';

const port = Number(process.env.PORT || 8787);
const store = createMemorySpendStore();
const handle = createLambdaHandler({
  getClient: async (visitorAddress) => createModelClient(process.env, { store, visitorAddress }),
});

// The address of the local site as `npm run dev` prints it. Requests from other pages are refused.
const allowedOrigin = process.env.SITE_ORIGIN || 'http://localhost:5173';
const { url } = await serveLocally({ handle, port, allowedOrigin });
console.log(`Keepsake local API listening on ${url}, for the site at ${allowedOrigin}`);
