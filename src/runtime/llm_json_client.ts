import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

export interface LlmJsonClient {
  completeJson<T>(request: {
    agentId: string; systemPrompt: string; userPrompt: string; purpose: string;
  }): Promise<{ data: T }>;
}

// Only the separate, explicitly authorized legacy import can reach this adapter.
export function createLlmJsonClient(llm: Pick<OpenClawPluginApi['runtime']['llm'], 'complete'>): LlmJsonClient {
  return {
    async completeJson({ agentId, systemPrompt, userPrompt, purpose }) {
      const response = await llm.complete({
        agentId, purpose, systemPrompt, messages: [{ role: 'user', content: userPrompt }],
        responseFormat: { type: 'json_object' }, temperature: 0, signal: AbortSignal.timeout(45_000),
      });
      if (response.stopReason && response.stopReason !== 'stop') throw new Error('Incomplete legacy response');
      const text = response.text.trim();
      const lines = text.split(/\r?\n/);
      if (lines[0]?.toLowerCase() === '```json' || lines[0] === '```') {
        if (lines.pop() !== '```') throw new Error('Invalid legacy response');
        lines.shift();
      }
      return { data: JSON.parse(lines.join('\n')) };
    },
  };
}
