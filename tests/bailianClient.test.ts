import { describe, expect, it, vi } from 'vitest';
import { createBailianClient } from '../backend/src/bailianClient';
import type { BedrockConverseInput } from '../backend/src/bedrockAdapter';

const input: BedrockConverseInput = {
  modelId: 'us.amazon.nova-pro-v1:0',
  system: [{ text: 'You are an old camera.' }],
  messages: [{ role: 'user', content: [{ text: 'Hello' }] }],
  inferenceConfig: { maxTokens: 450, temperature: 0.7 },
};

describe('Bailian fallback client', () => {
  it('maps converse input to OpenAI-compatible chat completions', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: '  {"ok":true}  ' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const client = createBailianClient({ apiKey: 'test-key', fetchImpl: fetchImpl as typeof fetch });
    const out = await client.converse(input);
    expect(out).toBe('{"ok":true}');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('qwen-plus');
    expect(body.messages[0]).toEqual({ role: 'system', content: 'You are an old camera.' });
    expect(body.messages[1]).toEqual({ role: 'user', content: 'Hello' });
    expect(body.max_tokens).toBe(450);
  });

  it('fails clearly without an API key', async () => {
    const client = createBailianClient({ apiKey: '' });
    await expect(client.converse(input)).rejects.toThrow(/DASHSCOPE_API_KEY/);
  });

  it('surfaces provider errors without leaking the key', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'invalid api key' } }), { status: 401 })
    );
    const client = createBailianClient({ apiKey: 'secret-key', fetchImpl: fetchImpl as typeof fetch });
    await expect(client.converse(input)).rejects.toThrow(/401.*invalid api key/);
    await expect(client.converse(input)).rejects.not.toThrow(/secret-key/);
  });
});
