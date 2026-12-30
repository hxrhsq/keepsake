/**
 * Local HTTP wrapper around the Lambda handler, for end-to-end testing of the
 * real AI path without deploying:
 *
 *   (backend/)  AWS_REGION=us-east-1 BEDROCK_MODEL_ID=... npm run dev:api
 *   (root)      VITE_KEEPSAKE_API_BASE_URL=http://localhost:8787 npm run dev
 *
 * Uses the same validation, rate limiting and Bedrock adapter as production.
 * AWS credentials are read by the SDK on this machine only — never by the browser.
 */
import { createServer } from 'node:http';
import { createLambdaHandler } from '../src/handler';

const port = Number(process.env.PORT || 8787);
// Bind to loopback only and allow only local Vite origins by default, so the
// local API (backed by real AWS credentials) is not exposed to the LAN or
// arbitrary websites open in the developer's browser.
process.env.ALLOWED_ORIGIN ??= 'http://localhost:5173,http://127.0.0.1:5173';
const handle = createLambdaHandler();

const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > 256 * 1024) {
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
      headers: Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v])
      ),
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

server.listen(port, '127.0.0.1', () => {
  console.log(`Keepsake local API listening on http://127.0.0.1:${port} (loopback only)`);
});
