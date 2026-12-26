export interface LlmCompleteRuntimeLike {
  complete: (params: Record<string, unknown>) => Promise<{
    text: string;
    provider?: string;
    model?: string;
    execution?: { mode: string };
  }>;
}

export interface LlmJsonRequest {
  agentId?: string;
  systemPrompt: string;
  userPrompt: string;
  purpose: string;
  timeoutMs?: number;
  outputSchema?: Record<string, unknown>;
  useUtilityModel?: boolean;
  maxTokens?: number;
  reasoning?: 'off' | 'minimal' | 'low' | 'medium' | 'high';
  allowIsolatedFallback?: boolean;
}

export interface LlmJsonResponse<T = Record<string, unknown>> {
  ok: true;
  data: T;
  mode: 'direct' | 'isolated';
  rawText: string;
}

export interface LlmJsonClient {
  completeJson<T = Record<string, unknown>>(req: LlmJsonRequest): Promise<LlmJsonResponse<T>>;
}

export function extractJsonObjectFromText(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const text = (fenced?.[1] ?? raw).trim();
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaping = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaping) {
      escaping = false;
      continue;
    }
    if (ch === '\\') {
      escaping = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0 && start !== -1) {
        return text.slice(start, i + 1);
      }
    }
  }
  throw new Error('LLM completion did not return a JSON object');
}

/**
 * Wraps OpenClaw `api.runtime.llm.complete`.
 * Important OpenClaw >=2026.12.21 constraint verified in POC:
 * third-party plugins MUST NOT pass `model` overrides ("Plugin LLM completion cannot override the target model.").
 */
export function createLlmJsonClient(llmRuntime?: LlmCompleteRuntimeLike): LlmJsonClient {
  return {
    async completeJson<T = Record<string, unknown>>(req: LlmJsonRequest): Promise<LlmJsonResponse<T>> {
      if (!llmRuntime || typeof llmRuntime.complete !== 'function') {
        throw new Error('OpenClaw api.runtime.llm.complete is unavailable');
      }
      const timeoutMs = req.timeoutMs ?? 45_000;
      const deadline = Date.now() + timeoutMs;
      const agentId = req.agentId || 'main';
      const commonExtras: Record<string, unknown> = {
        ...(req.useUtilityModel ? { useUtilityModel: true } : {}),
        ...(typeof req.maxTokens === 'number' && req.maxTokens > 0 ? { maxTokens: req.maxTokens } : {}),
        ...(req.reasoning ? { reasoning: req.reasoning } : {}),
      };
      let directError: unknown;

      // 1. Prefer direct provider completion with native JSON responseFormat (no model override).
      try {
        const remainingDirectMs = Math.max(1_000, deadline - Date.now());
        const res = await llmRuntime.complete({
          agentId,
          systemPrompt: req.systemPrompt,
          messages: [{ role: 'user', content: req.userPrompt }],
          responseFormat: { type: 'json_object' },
          temperature: 0,
          purpose: req.purpose,
          ...commonExtras,
          signal: AbortSignal.timeout(remainingDirectMs),
        });
        const jsonText = extractJsonObjectFromText(res.text || '');
        return {
          ok: true,
          data: JSON.parse(jsonText) as T,
          mode: 'direct',
          rawText: res.text || '',
        };
      } catch (error) {
        directError = error;
      }

      const directMsg = directError instanceof Error ? directError.message : String(directError);
      const isAbortOrTimeout =
        (directError instanceof Error && (directError.name === 'AbortError' || directError.name === 'TimeoutError'))
        || /aborted|timed?\s*out/i.test(directMsg);
      const remainingFallbackMs = deadline - Date.now();

      if (req.allowIsolatedFallback === false || isAbortOrTimeout || remainingFallbackMs < 3_000) {
        throw new Error(`llm.complete failed (direct: ${directMsg})`);
      }

      // 2. Fallback to isolated-agent-runtime (for CLI/harness backends) within shared deadline.
      try {
        const res = await llmRuntime.complete({
          agentId,
          systemPrompt: req.systemPrompt,
          messages: [{ role: 'user', content: req.userPrompt }],
          ...(req.outputSchema ? { outputSchema: req.outputSchema } : {}),
          ...commonExtras,
          execution: { mode: 'isolated-agent-runtime', timeoutMs: remainingFallbackMs },
          purpose: `${req.purpose}-isolated`,
          signal: AbortSignal.timeout(remainingFallbackMs),
        });
        const jsonText = extractJsonObjectFromText(res.text || '');
        return {
          ok: true,
          data: JSON.parse(jsonText) as T,
          mode: 'isolated',
          rawText: res.text || '',
        };
      } catch (isolatedError) {
        const isoMsg = isolatedError instanceof Error ? isolatedError.message : String(isolatedError);
        throw new Error(`llm.complete failed (direct: ${directMsg}; isolated: ${isoMsg})`);
      }
    },
  };
}
