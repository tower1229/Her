import { extractMessageText, messageRole } from './conversation_context';

export type PersonaInterviewEffect = 'active' | 'inactive';

// A /persona command bypasses tool history. Only a scoped, active persona
// interview publishes the opaque run ID, and it can only suppress work.
export function isPersonaInterviewRun(runId?: string): boolean {
  const runs = (globalThis as Record<symbol, unknown>)[Symbol.for('openclaw.ecosystem.persona-interview-runs.v1')];
  return Boolean(runId && runs instanceof Set && runs.has(runId));
}

const EXPLICIT_INIT_PATTERNS: readonly RegExp[] = [
  /^\/persona\s+(?:init|rebuild|resume)(?:\s|$)/i,
  /^(?:初始化人格|重建人格|重新生成人格|重置人格|调用\s*persona\s*进行初始化)/i,
  /^(?:initialize\s+persona|run\s+persona\s+initialization|rebuild\s+persona|regenerate\s+persona(?:\s+settings)?)\b/i,
];

const EXPLICIT_CANCEL_RE = /^\/persona\s+cancel(?:\s|$)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function tryParseJsonRecord(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function extractResultDetails(result: unknown): Record<string, unknown> | undefined {
  if (!isRecord(result)) return undefined;
  if (isRecord(result.details)) return result.details;
  if (
    typeof result.interview_active === 'boolean'
    || typeof result.ok === 'boolean'
    || isRecord(result.state)
    || typeof result.code === 'string'
    || typeof result.reference === 'string'
    || result.preflight === true
  ) {
    return result;
  }
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (isRecord(block) && typeof block.text === 'string') {
        const parsed = tryParseJsonRecord(block.text);
        if (parsed) return parsed;
      }
    }
  }
  if (typeof result.text === 'string') {
    return tryParseJsonRecord(result.text);
  }
  return undefined;
}

export function isExplicitPersonaInitPrompt(prompt?: string): boolean {
  const text = prompt?.trim();
  if (!text) return false;
  return EXPLICIT_INIT_PATTERNS.some((pattern) => pattern.test(text));
}

export function isExplicitPersonaCancelPrompt(prompt?: string): boolean {
  const text = prompt?.trim();
  if (!text) return false;
  return EXPLICIT_CANCEL_RE.test(text);
}

export function classifyPersonaToolEffect(
  toolName: string | undefined,
  result: unknown,
): PersonaInterviewEffect | undefined {
  if (
    toolName !== 'persona_interview_advance'
    && toolName !== 'persona_commit_initialization'
    && toolName !== 'persona_rebuild_managed_profile'
  ) {
    return undefined;
  }
  const details = extractResultDetails(result);
  // Prefer the explicit protocol field emitted by Zhuang-Yan.
  if (details && typeof details.interview_active === 'boolean') {
    return details.interview_active ? 'active' : 'inactive';
  }
  // Minimal fallback for older Zhuang-Yan builds lacking interview_active.
  if (toolName === 'persona_interview_advance') {
    if (!details) return 'active';
    if (details.cancelled === true || details.canceled === true || details.cleared === true) {
      return 'inactive';
    }
    if (isRecord(details.state)) {
      return details.state.active === false ? 'inactive' : 'active';
    }
    if (details.code === 'interview_not_ready') return 'inactive';
    if (details.preflight === true || typeof details.reference === 'string' || typeof details.text === 'string') {
      return 'active';
    }
    if (details.ok === true) return 'inactive';
    return undefined;
  }
  if (details?.ok === true || details?.code === 'interview_not_ready') {
    return 'inactive';
  }
  return 'active';
}

function inspectMessageForInterview(message: unknown): boolean | undefined {
  if (!isRecord(message)) return undefined;

  const role = messageRole(message);
  if (role === 'toolResult') {
    const toolName = typeof message.toolName === 'string'
      ? message.toolName
      : typeof message.name === 'string'
        ? message.name
        : undefined;
    const effect = classifyPersonaToolEffect(toolName, message);
    if (effect) return effect === 'active';
  }

  if (message.customType === 'openclaw.nested-tool.v1' && isRecord(message.details)) {
    const toolName = typeof message.details.toolName === 'string' ? message.details.toolName : undefined;
    const effect = classifyPersonaToolEffect(toolName, message.details.result ?? message.details);
    if (effect) return effect === 'active';
  }

  if (role === 'assistant' && Array.isArray(message.content)) {
    for (let i = message.content.length - 1; i >= 0; i -= 1) {
      const block = message.content[i];
      if (!isRecord(block)) continue;
      if (block.type === 'toolCall' || block.type === 'tool_use') {
        const toolName = typeof block.name === 'string' ? block.name : undefined;
        if (
          toolName === 'persona_interview_advance'
          || toolName === 'persona_commit_initialization'
          || toolName === 'persona_rebuild_managed_profile'
        ) {
          return true;
        }
      }
    }
  }

  if (role === 'user') {
    const text = extractMessageText(message);
    if (isExplicitPersonaCancelPrompt(text)) return false;
  }

  return undefined;
}

export function detectPersonaInterviewInMessages(messages: readonly unknown[]): boolean | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const signal = inspectMessageForInterview(messages[i]);
    if (signal !== undefined) return signal;
  }
  return undefined;
}

export function isPersonaInterviewActive(params: {
  prompt?: string;
  messages?: readonly unknown[];
  sessionActive?: boolean;
  allowPromptTrigger?: boolean;
}): boolean {
  if (isExplicitPersonaCancelPrompt(params.prompt)) return false;
  if (params.allowPromptTrigger !== false && isExplicitPersonaInitPrompt(params.prompt)) return true;
  const transcriptSignal = detectPersonaInterviewInMessages(params.messages ?? []);
  if (transcriptSignal !== undefined) return transcriptSignal;
  return Boolean(params.sessionActive);
}
