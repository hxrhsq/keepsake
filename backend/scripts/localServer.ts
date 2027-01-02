/** HTTP around the Lambda handler, for this computer only. Used by local-api.ts and local-ai.ts. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { createLambdaHandler } from '../src/handler';

const MAX_BODY_BYTES = 1024 * 1024;

export interface LocalServer {
  server: Server;
  url: string;
}

/**
 * Listens on 127.0.0.1, so no other computer can reach it. With an allowed origin it also
 * refuses requests from other websites open in the same browser: they could spend the key.
 */
export function serveLocally(options: {
  handle: ReturnType<typeof createLambdaHandler>;
  /** 0 takes any free port. */
  port: number;
  allowedOrigin?: string;
  /** Extra GET routes that answer with JSON. */
  routes?: Record<string, () => unknown>;
}): Promise<LocalServer> {
  const { handle, port, allowedOrigin, routes = {} } = options;
  const server = createServer((req, res) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(allowedOrigin ? { 'Access-Control-Allow-Origin': allowedOrigin } : {}),
      });
      res.end(JSON.stringify(body));
    };
    const { port: ownPort } = server.address() as AddressInfo;
    const isLocalHost = ['127.0.0.1', 'localhost'].some((h) => req.headers.host === `${h}:${ownPort}`);
    const { origin } = req.headers;
    if (allowedOrigin && (!isLocalHost || (origin !== undefined && origin !== allowedOrigin))) {
      json(403, { error: 'Only the local Keepsake page may use this.' });
      return;
    }

    const url = new URL(req.url || '/', `http://127.0.0.1:${ownPort}`);
    const route = Object.hasOwn(routes, url.pathname) ? routes[url.pathname] : undefined;
    if (req.method === 'GET' && route) {
      json(200, route());
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        json(413, { error: 'Request body too large.' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', async () => {
      if (res.writableEnded) return;
      const result = await handle({
        rawPath: url.pathname,
        body: chunks.length ? Buffer.concat(chunks).toString('utf8') : null,
        requestContext: {
          http: { method: req.method, path: url.pathname, sourceIp: '127.0.0.1' },
        },
      });
      res.writeHead(result.statusCode, {
        ...result.headers,
        ...(allowedOrigin ? { 'Access-Control-Allow-Origin': allowedOrigin } : {}),
      });
      res.end(result.body);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    });
  });
}
