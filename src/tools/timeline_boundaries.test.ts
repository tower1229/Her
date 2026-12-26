import { emptyPersonaContract } from '../persona/persona_contract';
import { runBackgroundExtraction } from '../runtime/background_extractor';
import { TimelineEventStore } from '../storage/timeline_event_store';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { timelineResolve, type TimelineResolveInput } from './timeline_resolve';
import { timelineTransition, type TimelineTransitionInput } from './timeline_transition';

const anchor = { now: '2026-12-25T14:00:00+08:00', timezone: 'Asia/Shanghai' };
const scene = { location: '书房', action: '看书' };
const messages = [{ role: 'assistant', content: '我在书房看书。' }];

function dependencies(data: unknown = {}) {
  const completeJson = jest.fn(async (_request: { userPrompt: string }) => ({
    ok: true as const, mode: 'direct' as const, rawText: '{}', data: data as never,
  }));
  return {
    store: new TimelineEventStore(createInMemoryKeyedStoreV2()),
    workspaceDir: '/ws',
    currentTime: jest.fn(async () => anchor),
    personaContext: jest.fn(async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false })),
    llmClient: { completeJson },
  };
}

describe('Timeline input and model boundaries', () => {
  it.each([
    { mode: 'replace' }, { estimatedDurationMinutes: 0 }, { estimatedDurationMinutes: -5 },
    { estimatedDurationMinutes: 2.5 }, { estimatedDurationMinutes: Infinity },
    { estimatedDurationMinutes: Number.MAX_SAFE_INTEGER }, { estimatedDurationMinutes: '30' },
    { activityMode: 'unsupported' }, { socialContext: 'other' }, { locationProps: ['有效', 1] },
    { emotionTags: '开心' }, { appearance: { value: '白衬衫' } },
  ])('rejects invalid structured fields %j without writing', async fields => {
    const deps = dependencies();
    const result = await timelineTransition({ ...scene, ...fields } as TimelineTransitionInput, deps);
    expect(result.ok).toBe(false);
    expect(result.llm_calls).toBe(0);
    expect(deps.llmClient.completeJson).not.toHaveBeenCalled();
    expect(await deps.store.queryEvents()).toEqual([]);
  });

  it.each([
    { location: '客厅', directive: '看书' }, { action: '散步', directive: '出门' },
    { ...scene, location: ' ', directive: '看书' }, { ...scene, directive: 0 },
    { ...scene, action: null, directive: '出门' },
  ])('never falls back to the planner on incomplete or invalid structured input %j', async input => {
    const deps = dependencies({ ...scene, interruption_handling: 'interrupt' });
    const result = await timelineTransition(input as TimelineTransitionInput, deps);
    expect(result).toMatchObject({ ok: false, llm_calls: 0 });
    expect(deps.currentTime).not.toHaveBeenCalled();
    expect(deps.llmClient.completeJson).not.toHaveBeenCalled();
    expect(await deps.store.queryEvents()).toEqual([]);
  });

  it('does not turn a micro-task without an active parent into a standalone interrupt', async () => {
    const deps = dependencies();
    const first = await timelineTransition({ ...scene, estimatedDurationMinutes: 30 }, deps);
    const second = await timelineTransition({ ...scene, mode: 'insert_micro_task', action: '泡茶' }, deps);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(await deps.store.queryEvents()).toEqual([
      expect.objectContaining({ event_id: first.transition?.event_id, status: 'active' }),
    ]);
  });

  it.each([
    { interruption_handling: 'unexpected' }, { interruption_handling: 'interrupt', location: {} },
    { interruption_handling: 'append', estimated_duration_minutes: -1 },
  ])('requires a supported and well-formed model plan %j', async fields => {
    const deps = dependencies({ ...scene, ...fields });
    const result = await timelineTransition({ directive: '看会儿书' }, deps);
    expect(result).toMatchObject({ ok: false, llm_calls: 1 });
    expect(await deps.store.queryEvents()).toEqual([]);
  });

  it.each([{ query: {} }, { mode: 'wrong', query: '读书' }, { mode: 'read_only_fast', query: 123 }])(
    'rejects malformed resolve arguments %j before reading any state', async input => {
      const deps = dependencies();
      const result = await timelineResolve(input as TimelineResolveInput, deps);
      expect(result.error?.code).toBe('INVALID_INPUT');
      expect(deps.currentTime).not.toHaveBeenCalled();
      expect(deps.llmClient.completeJson).not.toHaveBeenCalled();
    },
  );

  it.each([
    { timestamp: '2026-02-30T13:00:00+08:00' }, { location: {} }, { estimated_duration_minutes: 0 },
    { location_props: [42] }, { social_context: 'invalid' }, { confidence: 1.5 },
    { parent_event_tag: 'not-in-candidates', timestamp: '2026-12-23T12:00:00+08:00' },
  ])('never manufactures facts from invalid generated data %j', async fields => {
    const deps = dependencies({ action: 'generate_new_fact', generated_event: { ...scene, ...fields } });
    const result = await timelineResolve({ query: '昨天在做什么' }, deps);
    expect(result.result?.consumption.fact.status).toBe('empty');
    expect(result.resolution_summary.writes_attempted).toBe(0);
    expect(await deps.store.queryEvents()).toEqual([]);
  });

  it.each([
    { has_new_event: 'false', event: scene },
    { has_new_event: true, event: { ...scene, location: {} } },
    { has_new_event: true, event: { ...scene, timestamp: 'not a date' } },
    { has_new_event: true, event: { ...scene, estimated_duration_minutes: -1 } },
  ])('ignores malformed background payloads %j', async payload => {
    const deps = dependencies(payload);
    const result = await runBackgroundExtraction({ messages }, deps);
    expect(result.written).toBe(false);
    expect(await deps.store.queryEvents()).toEqual([]);
  });

  it('does not extract an older assistant reply when the current turn has none', async () => {
    const deps = dependencies({ has_new_event: true, event: scene });
    const pending = [...messages, { role: 'user', content: '现在在做什么？' }];
    const result = await runBackgroundExtraction({ messages: pending }, deps);
    expect(result.reason).toBe('no_assistant_text');
    expect(deps.currentTime).not.toHaveBeenCalled();
    expect(deps.llmClient.completeJson).not.toHaveBeenCalled();
  });

  it('does not accept a stored ID outside the 35 events supplied to the model', async () => {
    const deps = dependencies({ action: 'reuse_existing_fact', selected_event_id: 'hidden' });
    for (let i = 0; i < 36; i++) {
      const timestamp = new Date(Date.parse(anchor.now) - (i + 1) * 60_000).toISOString();
      await deps.store.putEvent({
        ...scene, timestamp, local_date: '2026-12-25', timezone: anchor.timezone,
        schema_version: '3.0', event_id: i === 35 ? 'hidden' : 'event-' + i,
        estimated_duration_minutes: 1, status: 'completed', activity_mode: 'leisure',
        appearance: '毛衣', emotion_primary: '平静', confidence: 1,
        source: 'explicit_transition', fingerprint: 'fp-' + i,
      });
    }
    const result = await timelineResolve({ query: '上一次', mode: 'read_only' }, deps);
    const [request] = deps.llmClient.completeJson.mock.calls[0] ?? [];
    if (!request) throw new Error('Missing model request');
    const sent = JSON.parse(request.userPrompt).candidate_events;
    expect(sent).toHaveLength(35);
    expect(sent[0]?.elapsed_minutes).toBe(1);
    expect(sent).not.toContainEqual(expect.objectContaining({ event_id: 'hidden' }));
    expect(result.result?.episodes).toEqual([]);
  });

  it('reports one attempted write on an unknown commit outcome and never retries it', async () => {
    const deps = dependencies({ action: 'generate_new_fact', generated_event: scene });
    const commit = jest.spyOn(deps.store, 'commitScene').mockRejectedValue(new Error('private store diagnostic'));
    const result = await timelineResolve({ query: '午后', trace: true }, deps);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(result.resolution_summary).toMatchObject({
      mode: 'empty_window', writes_attempted: 1, writes_succeeded: 0, llm_calls: 1,
    });
    expect(result.trace?.error_code).toBe('INTERNAL_DEGRADED');
    expect(JSON.stringify(result)).not.toContain('private store diagnostic');
  });

  it('emits no persona effect when an explicit write is declined', async () => {
    const deps = dependencies();
    jest.spyOn(deps.store, 'commitScene').mockResolvedValue({ written: false, reason: 'newer_scene' });
    const result = await timelineTransition({ ...scene, personaPatch: { type: 'relocation', city: '杭州' } }, deps);
    expect(result.ok).toBe(false);
    expect(result.transition).toBeUndefined();
  });

  it.each([
    ['2026-12-25T13:52:00', '2026-12-25T13:52:00+08:00'],
    ['2026-12-25T13:52:00.678', '2026-12-25T13:52:00.678+08:00'],
    ['2026-12-24T23:52:00.123Z', '2026-12-25T07:52:00.123+08:00'],
  ])('preserves the instant and groups %s by the request timezone', async (timestamp, expected) => {
    const deps = dependencies({ action: 'generate_new_fact', generated_event: { ...scene, timestamp } });
    const result = await timelineResolve({ query: '午后' }, deps);
    expect(result.result?.episodes[0]).toMatchObject({
      timestamp: expected, local_date: '2026-12-25', timezone: anchor.timezone,
    });
    expect(result.resolution_summary).toMatchObject({ writes_attempted: 1, writes_succeeded: 1 });
  });

  it('keeps the request clock and excludes internal errors from tool responses and traces', async () => {
    const deps = dependencies();
    deps.llmClient.completeJson.mockRejectedValue(new Error('private provider diagnostic'));
    const read = await timelineResolve({ query: '昨天', trace: true }, deps);
    expect(read.result?.anchor).toEqual(anchor);
    expect(read.trace).toMatchObject({ error_code: 'INTERNAL_DEGRADED', llm_calls: 1 });
    const write = await timelineTransition({ directive: '回家' }, deps);
    expect(write).toMatchObject({ ok: false, llm_calls: 1 });
    expect(JSON.stringify([read, write])).not.toContain('private provider diagnostic');
  });
});
