export interface TimelineTraceV3 {
  trace_id: string;
  ts: string;
  operation: 'timeline_resolve' | 'timeline_transition' | 'agent_end_extract';
  outcome: string;
  llm_calls: number;
  event_id?: string;
  error_code?: string;
  notes: string[];
  details?: Record<string, unknown>;
}

export function makeTraceId(prefix = 'tl3'): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

export function buildTraceV3(input: Omit<TimelineTraceV3, 'trace_id' | 'ts'>, traceId?: string): TimelineTraceV3 {
  return {
    trace_id: traceId || makeTraceId(),
    ts: new Date().toISOString(),
    ...input,
  };
}
