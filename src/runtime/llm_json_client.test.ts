import { createLlmJsonClient } from './llm_json_client';

it('performs at most one explicit legacy conversion, never retries a malformed response', async () => {
  const complete = jest.fn().mockResolvedValue({ text: 'not JSON' });
  await expect(createLlmJsonClient({ complete }).completeJson({
    agentId: 'iris', purpose: 'import', systemPrompt: 's', userPrompt: 'u',
  })).rejects.toThrow();
  expect(complete).toHaveBeenCalledTimes(1);
  expect(complete).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'iris', messages: [{ role: 'user', content: 'u' }] }));
});

it('accepts one complete JSON envelope and refuses partial or embedded results', async () => {
  for (const reply of [
    { text: '```json\n{"schema_version":"1.0"}\n```', stopReason: 'stop' },
    { text: '```json\n{}\n```\nignored', stopReason: 'stop' },
    { text: '{}', stopReason: 'length' },
  ]) {
    const complete = jest.fn().mockResolvedValue(reply);
    const result = createLlmJsonClient({ complete }).completeJson({
      agentId: 'iris', purpose: 'import', systemPrompt: 's', userPrompt: 'u',
    });
    if (reply.text.includes('schema_version')) await expect(result).resolves.toEqual({ data: { schema_version: '1.0' } });
    else await expect(result).rejects.toThrow();
    expect(complete).toHaveBeenCalledTimes(1);
  }
});
