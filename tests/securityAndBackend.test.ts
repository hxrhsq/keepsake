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

  it('executes /opening, /story/extract, and /story/synthesize end-to-end and enforces rate limits', async () => {
    const responses = [
      JSON.stringify({
        reply: 'Good morning. How did I find my way to your kitchen table?',
        detected_entities: { people: [], places: [], events: [] },
        emotional_tone: 'warm',
        suggested_follow_up: true,
      }),
      JSON.stringify({
        confirmedPeople: [
          {
            value: 'My sister',
            sourceMessageId: 'm2',
            excerpt: 'My sister gave you to me in Dublin.',
            confidence: 'confirmed',
          },
        ],
        confirmedRelationships: [],
        confirmedLocations: [
          {
            value: 'Dublin',
            sourceMessageId: 'm2',
            excerpt: 'My sister gave you to me in Dublin.',
            confidence: 'confirmed',
          },
        ],
        confirmedEvents: [],
        confirmedDates: [],
        directStatements: [{ messageId: 'm2', text: 'My sister gave you to me in Dublin.' }],
        uncertainDetails: [],
        userCorrections: [],
      }),
      JSON.stringify({
        title: 'The Coffee Mug & Dublin',
        introduction: 'A coffee mug gifted in Dublin.',
        body: 'My sister gave me this coffee mug in Dublin.',
        people: ['My sister', 'Invented Person'],
        places: ['Dublin', 'Invented City'],
      }),
    ];

    let idx = 0;
    const mockClient: BedrockClientLike = {
      async converse() {
        return responses[idx++] ?? '{}';
      },
    };

    const handler = createLambdaHandler({
      getClient: async () => mockClient,
      enableRateLimit: false,
    });

    const openRes = await handler({
      requestContext: { http: { method: 'POST', path: '/opening' } },
      body: JSON.stringify({ object: { id: 'coffee-mug', name: 'Coffee Mug', archetype: 'mug' } }),
    });
    expect(openRes.statusCode).toBe(200);
    expect(JSON.parse(openRes.body).reply).toContain('kitchen table');

    const extractRes = await handler({
      requestContext: { http: { method: 'POST', path: '/story/extract' } },
      body: JSON.stringify({
        object: { id: 'coffee-mug', name: 'Coffee Mug', archetype: 'mug' },
        messages: [
          { id: 'm1', sender: 'object', text: 'How did I end up here?' },
          { id: 'm2', sender: 'person', text: 'My sister gave you to me in Dublin.' },
        ],
      }),
    });
    expect(extractRes.statusCode).toBe(200);
    const extracted = JSON.parse(extractRes.body);
    expect(extracted.confirmedLocations[0].value).toBe('Dublin');

    const synthRes = await handler({
      requestContext: { http: { method: 'POST', path: '/story/synthesize' } },
      body: JSON.stringify({
        object: { id: 'coffee-mug', name: 'Coffee Mug', archetype: 'mug' },
        memoryRecord: extracted,
      }),
    });
    expect(synthRes.statusCode).toBe(200);
    const story = JSON.parse(synthRes.body);
    // Invented Person and Invented City must be stripped by Stage B validator
    expect(story.people).toEqual(['My sister']);
    expect(story.places).toEqual(['Dublin']);

    // Verify per-IP rate limiting rejects burst abuse with HTTP 429
    const limitedHandler = createLambdaHandler({
      getClient: async () => mockClient,
      enableRateLimit: true,
    });
    let saw429 = false;
    for (let i = 0; i < 32; i++) {
      const r = await limitedHandler({
        requestContext: { http: { method: 'POST', path: '/opening', sourceIp: '203.0.113.42' } },
        body: '',
      });
      if (r.statusCode === 429) {
        saw429 = true;
        break;
      }
    }
    expect(saw429).toBe(true);
  });
});
