/**
 * Local HTTP wrapper around the Lambda handler, for end-to-end testing of the
 * real AI path without deploying:
 *
 *   (backend/)  npm run dev:api   with GEMINI_API_KEY and
 *               GEMINI_PAID_TIER_CONFIRMED=yes and AI_DAILY_LIMIT_USD in the environment;
 *               paid calls
 *   (root)      VITE_KEEPSAKE_API_BASE_URL=http://localhost:8787 npm run dev
 *
 * Uses the same validation, rate limiting and model adapter as production. The daily
 * limit is counted in this process, so it starts again when you restart it. The key
 * stays on this machine, never in the browser.
 */
import { createServer } from 'node:http';
import { createLambdaHandler } from '../src/handler';
import { createModelClient } from '../src/modelClient';
import { createMemorySpendStore } from '../src/spendLimit';

const port = Number(process.env.PORT || 8787);
const store = createMemorySpendStore();
const handle = createLambdaHandler({
  getClient: async (visitorAddress) => createModelClient(process.env, { store, visitorAddress }),
});

const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > 1024 * 1024) {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Request body too large.' }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', async () => {
    if (res.writableEnded) return;
    const url = new URL(req.url || '/', `http://localhost:${port}`);
    const result = await handle({
      rawPath: url.pathname,
      body: chunks.length ? Buffer.concat(chunks).toString('utf8') : null,
      requestContext: {
        http: {
          method: req.method,
          path: url.pathname,
          sourceIp: req.socket.remoteAddress || 'local',
        },
      },
    });
    res.writeHead(result.statusCode, result.headers);
    res.end(result.body);
  });
});

server.listen(port, () => {
  console.log(`Keepsake local API listening on http://localhost:${port}`);
});
