/**
 * Runs Keepsake with real AI on this computer: npm run local:ai (from the project root).
 * See docs/LOCAL_AI.md. SENDS REQUESTS TO GEMINI.
 *
 *   npm run local:ai -- --max-calls=50   stops after 50 calls a day instead of 200
 *   npm run local:ai -- --recording      moves the free-tier line out of the page
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { askHidden, askLine } from './askHidden';
import { createCallCounter, startFreeTierApi } from './freeTier';

const API_PORT = 8787;
const SITE_PORT = 5173;
/** About 25 interviews with a photo. It also keeps a paid key from running up a bill by accident. */
const DEFAULT_MAX_CALLS = 200;
// npm runs this from the project root.
const root = process.cwd();

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const limit = args.find((a) => a.startsWith('--max-calls='))?.split('=')[1];
  const maxCalls = limit === undefined ? DEFAULT_MAX_CALLS : Number(limit);
  if (!(Number.isInteger(maxCalls) && maxCalls > 0)) {
    throw new Error('--max-calls needs a whole number, for example --max-calls=50.');
  }
  const isRecording = args.includes('--recording');

  console.log('Keepsake with real AI, on this computer only.');
  console.log('On the free tier Google may use what you type, and people may read it.');
  console.log('Use invented content only: no real memories, names or photos.\n');
  if (isRecording) {
    const answer = await askLine(
      'Recording mode hides the free-tier line in the page. Type "invented" to go on: '
    );
    if (answer.trim().toLowerCase() !== 'invented') throw new Error('Stopped. Nothing was started.');
  }
  const apiKey = (await askHidden('Gemini API key (it stays hidden while you paste it): ')).trim();
  if (!apiKey) throw new Error('No key given. Nothing was started.');

  const counter = createCallCounter(resolve(root, '.local-ai/calls.json'));
  const siteOrigin = `http://127.0.0.1:${SITE_PORT}`;
  const api = await startFreeTierApi({
    apiKey,
    modelId: process.env.GEMINI_MODEL_ID?.trim(),
    port: API_PORT,
    siteOrigin,
    counter,
    maxCalls,
  });

  const { GEMINI_API_KEY: _unused, ...env } = process.env;
  const site = spawn(
    process.execPath,
    [resolve(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(SITE_PORT), '--strictPort', '--logLevel', 'warn'],
    {
      cwd: root,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: {
        ...env,
        VITE_KEEPSAKE_API_BASE_URL: api.url,
        VITE_KEEPSAKE_LOCAL_AI: isRecording ? 'recording' : 'on',
      },
    }
  );
  const stop = (code: number) => {
    site.kill();
    api.server.close();
    process.exit(code);
  };
  site.on('exit', (code) => stop(code ?? 1));
  process.on('SIGINT', () => stop(0));

  console.log(`\nOpen ${siteOrigin} in your browser. Press Ctrl+C here to stop.`);
  console.log(`It stops after ${maxCalls} calls a day. Calls made elsewhere with the same key are not counted.`);
  let shown = -1;
  setInterval(() => {
    const { calls } = counter.read();
    if (calls !== shown) console.log(`Calls used today: ${calls}`);
    shown = calls;
  }, 1000);
}

main().catch((err) => {
  // Only our own messages: nothing else may end up on the screen together with a key.
  const isPortTaken = (err as { code?: string }).code === 'EADDRINUSE';
  console.error(isPortTaken ? `Port ${API_PORT} is in use. Is Keepsake already running?` : err instanceof Error ? err.message : 'Unknown error');
  process.exit(1);
});
