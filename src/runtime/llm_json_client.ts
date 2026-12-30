import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

type CompletionParameters = Parameters<OpenClawPluginApi['runtime']['llm']['complete']>[0];

export interface LlmCompleteRuntimeLike {
  complete: (params: CompletionParameters) => Promise<{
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
  retryTransient?: boolean;
}

export interface LlmJsonResponse<T = Record<string, unknown>> {
  ok: true;
  data: T;
  mode: 'direct' | 'isolated';
  rawText: string;
}

export interface LlmJsonClient {
  readonly callCount?: number;
  completeJson<T = Record<string, unknown>>(req: LlmJsonRequest): Promise<LlmJsonResponse<T>>;
}

// One meter per tool invocation. The runtime counter includes provider retries and
// any legacy persona extraction. Clients without counters expose logical requests.
export function measureLlmCalls(client?: LlmJsonClient) {
  if (!client) return;
  const start = client.callCount ?? 0;
  let requests = 0;
  return {
    get callCount() { return client.callCount === undefined ? requests : client.callCount - start; },
    completeJson<T>(request: LlmJsonRequest) {
      requests++;
      return client.completeJson<T>(request);
    },
  };
}

export function extractJsonObjectFromText(raw: string): string {
  if (!raw || !raw.trim()) {
    throw new Error('LLM completion returned empty text (transient transport failure)');
  }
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

const TRANSIENT_TRANSPORT_RE = /returned empty text|econnreset|fetch failed|socket hang up|epipe|econnrefused|network/i;

function isTransientTransportError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return TRANSIENT_TRANSPORT_RE.test(msg);
}

/**
 * Wraps OpenClaw `api.runtime.llm.complete`.
 * Important OpenClaw >=2026.12.21 constraint verified in POC:
 * third-party plugins MUST NOT pass `model` overrides ("Plugin LLM completion cannot override the target model.").
 */
export function createLlmJsonClient(llmRuntime?: LlmCompleteRuntimeLike): LlmJsonClient {
  let calls = 0;
  return {
    get callCount() { return calls; },
    async completeJson<T = Record<string, unknown>>(req: LlmJsonRequest): Promise<LlmJsonResponse<T>> {
      if (!llmRuntime || typeof llmRuntime.complete !== 'function') {
        throw new Error('OpenClaw api.runtime.llm.complete is unavailable');
      }
      const timeoutMs = req.timeoutMs ?? 45_000;
      const deadline = Date.now() + timeoutMs;
      const agentId = req.agentId || 'main';
      const commonExtras = {
        ...(req.useUtilityModel ? { useUtilityModel: true } : {}),
        ...(typeof req.maxTokens === 'number' && req.maxTokens > 0 ? { maxTokens: req.maxTokens } : {}),
        ...(req.reasoning ? { reasoning: req.reasoning } : {}),
      };
      let directError: unknown;

      // 1. Prefer direct provider completion with native JSON responseFormat (no model override).
      // Retry once on transient transport errors (empty text / ECONNRESET / fetch failed) within deadline.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const remainingDirectMs = Math.max(1_000, deadline - Date.now());
          calls++;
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
          if (req.retryTransient !== false && attempt === 0 && isTransientTransportError(error) && deadline - Date.now() >= 3_000) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            continue;
          }
          break;
        }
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
        calls++;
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
