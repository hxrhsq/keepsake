import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLambdaHandler } from '../backend/src/handler';
import type { BedrockClientLike } from '../backend/src/bedrockAdapter';

function collectSourceFiles(dir: string): string[] {
  const entries = readdirSync(dir);
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

describe('Security & Backend Request Safety', () => {
  it('never exposes secret API keys, AWS credentials, or Bearer tokens in frontend src/', () => {
    const srcFiles = collectSourceFiles(join(process.cwd(), 'src'));
    expect(srcFiles.length).toBeGreaterThan(0);

    const forbiddenPatterns = [
      /VITE_[A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL)/i,
      /AWS_SECRET_ACCESS_KEY/,
      /AWS_ACCESS_KEY_ID/,
      /Authorization['"]?\s*[:=]\s*['"`]?Bearer/i,
      /AKIA[0-9A-Z]{16}/,
    ];

    for (const file of srcFiles) {
      const content = readFileSync(file, 'utf-8');
      for (const pattern of forbiddenPatterns) {
        expect(
          pattern.test(content),
          `Forbidden secret pattern ${pattern} found in frontend file ${file}`
        ).toBe(false);
      }
    }
  });

  it('does not expose internal backend configuration on GET /health', async () => {
    const handler = createLambdaHandler({ enableRateLimit: false });
    const res = await handler({
      requestContext: { http: { method: 'GET', path: '/health' } },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body).toEqual({ status: 'ok', service: 'keepsake-story-api' });
    expect(res.body).not.toContain('BEDROCK');
    expect(res.body).not.toContain('AWS');
    expect(res.body).not.toContain('anthropic');
  });

  it('safely rejects invalid, empty, malformed, and oversized backend requests', async () => {
    const handler = createLambdaHandler({ enableRateLimit: false });

    const emptyRes = await handler({
      requestContext: { http: { method: 'POST', path: '/reply' } },
      body: '',
    });
    expect(emptyRes.statusCode).toBe(400);

    const malformedRes = await handler({
      requestContext: { http: { method: 'POST', path: '/reply' } },
      body: '{invalid-json',
    });
    expect(malformedRes.statusCode).toBe(400);

    const oversizedRes = await handler({
      requestContext: { http: { method: 'POST', path: '/reply' } },
      body: JSON.stringify({ pad: 'a'.repeat(70_000) }),
    });
    expect(oversizedRes.statusCode).toBe(413);

    const missingUserTurnRes = await handler({
      requestContext: { http: { method: 'POST', path: '/reply' } },
      body: JSON.stringify({
        object: { name: 'Old Camera', archetype: 'camera' },
        messages: [{ id: 'm1', sender: 'object', text: 'Hello' }],
      }),
    });
    expect(missingUserTurnRes.statusCode).toBe(400);

    const methodNotAllowedRes = await handler({
      requestContext: { http: { method: 'DELETE', path: '/reply' } },
    });
    expect(methodNotAllowedRes.statusCode).toBe(405);
  });

  it('executes /reply and hides internal stack traces on model errors', async () => {
    const okClient: BedrockClientLike = {
      async converse() {
        return JSON.stringify({
          reply: 'A road trip across Oregon sounds unforgettable. Who rode shotgun?',
          detected_entities: { people: [], places: ['Oregon'], events: ['road trip'] },
          emotional_tone: 'adventurous',
          suggested_follow_up: true,
        });
      },
    };

    const okHandler = createLambdaHandler({
      getClient: async () => okClient,
      enableRateLimit: false,
    });

    const okRes = await okHandler({
      requestContext: { http: { method: 'POST', path: '/prod/reply' } },
      body: JSON.stringify({
        object: { id: 'old-camera', name: 'Old Camera', archetype: 'camera' },
        messages: [
          { id: 'm1', sender: 'object', text: 'Where did we go together?' },
          { id: 'm2', sender: 'person', text: 'We took a road trip across Oregon.' },
        ],
      }),
    });
    expect(okRes.statusCode).toBe(200);
    const parsed = JSON.parse(okRes.body);
    expect(parsed.reply).toContain('Oregon');

    // Failing Bedrock client must not leak internal errors or stack traces
    const failingClient: BedrockClientLike = {
      async converse() {
        throw new Error('AccessDeniedException: arn:aws:iam::123456789012:role/secret');
      },
    };
    const failHandler = createLambdaHandler({
      getClient: async () => failingClient,
      enableRateLimit: false,
    });

    const failRes = await failHandler({
      requestContext: { http: { method: 'POST', path: '/reply' } },
      body: JSON.stringify({
        object: { id: 'old-camera', name: 'Old Camera', archetype: 'camera' },
        messages: [
          { id: 'm1', sender: 'object', text: 'Where did we go?' },
          { id: 'm2', sender: 'person', text: 'Oregon.' },
        ],
      }),
    });
    expect(failRes.statusCode).toBe(502);
    expect(failRes.body).not.toContain('123456789012');
    expect(failRes.body).not.toContain('AccessDeniedException');
  });
});
