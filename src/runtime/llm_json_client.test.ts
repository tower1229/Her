import { createLlmJsonClient } from './llm_json_client';

describe('createLlmJsonClient (TC-07.2)', () => {
  it('calls direct mode without model override and forwards responseFormat', async () => {
    const complete = jest.fn(async (params: Record<string, unknown>) => {
      expect(params.model).toBeUndefined();
      expect(params.responseFormat).toEqual({ type: 'json_object' });
      return { text: '{"ok":true,"value":42}' };
    });

    const client = createLlmJsonClient({ complete });
    const res = await client.completeJson<{ ok: boolean; value: number }>({
      agentId: 'main',
      systemPrompt: 'json only',
      userPrompt: 'test',
      purpose: 'unit-test',
    });
    expect(res.mode).toBe('direct');
    expect(res.data).toEqual({ ok: true, value: 42 });
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('falls back to isolated-agent-runtime with outputSchema when direct fails', async () => {
    const complete = jest.fn()
      .mockRejectedValueOnce(new Error('direct not supported on cli backend'))
      .mockResolvedValueOnce({ text: '```json\n{"fallback":true}\n```' });

    const client = createLlmJsonClient({ complete });
    const res = await client.completeJson<{ fallback: boolean }>({
      agentId: 'main',
      systemPrompt: 'json only',
      userPrompt: 'test',
      purpose: 'unit-test',
      outputSchema: { type: 'object' },
    });
    expect(res.mode).toBe('isolated');
    expect(client.callCount).toBe(2);
    expect(res.data).toEqual({ fallback: true });
    expect(complete).toHaveBeenCalledTimes(2);
    expect((complete.mock.calls[1][0] as Record<string, unknown>).model).toBeUndefined();
  });

  it('forwards useUtilityModel/reasoning/maxTokens without model and skips isolated fallback when disabled or aborted', async () => {
    const complete = jest.fn().mockRejectedValueOnce(new Error('direct failed'));
    const client = createLlmJsonClient({ complete });

    await expect(
      client.completeJson({
        agentId: 'main',
        systemPrompt: 'json only',
        userPrompt: 'test',
        purpose: 'bg-extract',
        timeoutMs: 18_000,
        useUtilityModel: true,
        reasoning: 'off',
        maxTokens: 600,
        allowIsolatedFallback: false,
      }),
    ).rejects.toThrow(/direct failed/);

    expect(complete).toHaveBeenCalledTimes(1);
    const call = complete.mock.calls[0][0] as Record<string, unknown>;
    expect(call.model).toBeUndefined();
    expect(call.useUtilityModel).toBe(true);
    expect(call.reasoning).toBe('off');
    expect(call.maxTokens).toBe(600);
  });

  it('does not retry a failed single-shot observation', async () => {
    const complete = jest.fn().mockResolvedValue({ text: '' });
    const client = createLlmJsonClient({ complete });
    await expect(client.completeJson({
      systemPrompt: 'json only', userPrompt: '{}', purpose: 'timeline-v3-observe-current',
      retryTransient: false, allowIsolatedFallback: false,
    })).rejects.toThrow(/empty text/);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('retries once on transient empty text / ECONNRESET transport failure and succeeds', async () => {
    const complete = jest.fn()
      .mockResolvedValueOnce({ text: '' })
      .mockResolvedValueOnce({ text: '{"has_new_event":false}' });
    const client = createLlmJsonClient({ complete });

    const res = await client.completeJson<{ has_new_event: boolean }>({
      agentId: 'main',
      systemPrompt: 'json only',
      userPrompt: 'test',
      purpose: 'bg-extract',
      timeoutMs: 18_000,
      useUtilityModel: true,
      allowIsolatedFallback: false,
    });
    expect(res.data).toEqual({ has_new_event: false });
    expect(complete).toHaveBeenCalledTimes(2);
  });
});
