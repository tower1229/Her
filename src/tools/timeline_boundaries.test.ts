import { emptyPersonaContract } from '../persona/persona_contract';
import { prepareTimelineEvent } from '../core/event_candidate';
import { buildDynamicTimelinePromptContext, buildSilentBackgroundNote } from '../core/prompt_context';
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
  it.each(['昨天午后', '刚才在干嘛？', '明天你穿什么？', '假装去购物', 'What were you wearing yesterday?'])(
    'does not accept a generated current event for "%s" even with the default mode', async query => {
      const deps = dependencies({ request_type: 'now', action: 'generate_new_fact', generated_event: scene });
      const result = await timelineResolve({ query }, deps);
      expect(result.result?.consumption.fact.status).toBe('empty');
      expect(result.resolution_summary.writes_attempted).toBe(0);
      expect(await deps.store.queryEvents()).toEqual([]);
    },
  );

  it('reads history without legacy extraction, current profile prose or a generated substitute', async () => {
    const deps = dependencies({ request_type: 'past_point', action: 'generate_new_fact', generated_event: scene });
    const contract = emptyPersonaContract();
    contract.identity.base_environment = 'PRIVATE_CURRENT_HOME';
    deps.personaContext.mockResolvedValue({ contract, should_constrain_generation: true });
    const read = await timelineResolve({ mode: 'read_only', query: '昨天午后' }, deps);
    expect(deps.personaContext).toHaveBeenCalledWith(false);
    expect(deps.llmClient.completeJson.mock.calls[0]?.[0].userPrompt).not.toContain('PRIVATE_CURRENT_HOME');
    expect(read.result?.consumption.fact.status).toBe('empty');
    expect(read.resolution_summary.writes_attempted).toBe(0);
    expect(await deps.store.queryEvents()).toEqual([]);
  });
  it.each([
    { city: '虚构城' }, { city: 'US/Hastings' },
    { personaPatch: { type: 'relocation', city: '虚构城' } },
    { personaPatch: { type: 'relocation', city: '巴黎', country: 'CN' } },
    { personaPatch: { type: 'relocation', city: '东京', timezone: 'Asia/Shanghai' } },
    { city: '杭州', personaPatch: { type: 'relocation', city: 'Tokyo' } },
  ])('rejects ambiguous, fictitious and contradictory destinations before a write %j', async fields => {
    const deps = dependencies();
    const result = await timelineTransition({ ...scene, ...fields } as TimelineTransitionInput, deps);
    expect(result).toMatchObject({ ok: false, llm_calls: 0 });
    expect(result.transition).toBeUndefined();
    expect(await deps.store.queryEvents()).toEqual([]);
  });

  it.each([['JP/Kyoto', 'Asia/Tokyo'], ['AU/Sydney', 'Australia/Sydney'], ['US/Seattle', 'America/Los_Angeles']])(
    'accepts the country-qualified name %s without guessing a catalog region', async (city, timezone) => {
      const deps = dependencies();
      const result = await timelineTransition({ ...scene, city }, deps);
      expect(result.ok).toBe(true);
      expect((await deps.store.queryEvents())[0]?.timezone).toBe(timezone);
    });

  it('binds a relocation to the destination, preserving the instant, event ID and wire digest input', async () => {
    const deps = dependencies();
    const personaPatch = { type: 'relocation' as const, city: '京都' };
    const result = await timelineTransition({ ...scene, personaPatch }, deps);
    expect(result.transition?.persona_patch).toEqual(personaPatch);
    const read = await timelineResolve({ query: '现在', mode: 'read_only_fast' }, deps);
    expect(read.resolution_summary).toMatchObject({ writes_attempted: 0, writes_succeeded: 0, llm_calls: 0 });
    expect(read.result?.consumption.scene).toMatchObject({
      event_id: result.transition?.event_id, city_selector: 'JP/22/Kyoto', city_id: 'GN-1857910',
      timezone: 'Asia/Tokyo', local_timestamp: '2026-12-25T15:00:00+09:00',
    });
  });

  it('checks explicit directive qualifiers even when the planner proposes a different real city', async () => {
    const deps = dependencies({ ...scene, interruption_handling: 'append', city: '上海' });
    for (const city of ['杭州', '虚构城', 'US/Hastings']) {
      const res = await timelineTransition({ directive: '到了', city }, deps);
      expect(res.ok).toBe(false);
      expect(res.transition).toBeUndefined();
    }
    expect(await deps.store.queryEvents()).toEqual([]);
    const match = await timelineTransition({ directive: '到了', city: 'CN/Shanghai' }, deps);
    expect(match.ok).toBe(true);
  });

  it.each(['async_agent_end', 'resolve_generated'] as const)('omits unverified %s cities without assuming home', async source => {
    const { store } = dependencies();
    const persona = emptyPersonaContract();
    persona.identity.home_city = '上海';
    for (const city of ['虚构城', 'Paris', undefined]) {
      const guard = await prepareTimelineEvent({ source, store, persona, anchor, draft: { ...scene, city } });
      expect(guard.ok).toBe(true);
      expect(guard.event).not.toHaveProperty('city');
    }
    const photo = await prepareTimelineEvent({ source, store, persona, anchor,
      draft: { ...scene, action: 'reviewing a photo', city: 'US/Ho' } });
    expect(photo.event?.action).toBe('reviewing a photo');
    expect(photo.event).not.toHaveProperty('city');
    for (const draft of [
      { ...scene, city: '虚构城', location: '虚构城大桥' },
      { ...scene, city: 'US/Hastings', location_props: ['HASTINGS skyline'] },
    ]) {
      const rejected = await prepareTimelineEvent({ source, store, persona, anchor, draft });
      expect(rejected).toMatchObject({ ok: false, issues: ['unverified_or_ambiguous_city'] });
    }
  });

  it('defers outfit defaults until exercise or outing intent is known and keeps a specific change', async () => {
    const deps = dependencies();
    const persona = emptyPersonaContract();
    persona.appearance = { ...persona.appearance, default_home_style: '家居服', default_exercise_style: '运动背心',
      default_outing_style: '长风衣' };
    deps.personaContext.mockResolvedValue({ contract: persona, should_constrain_generation: true });
    for (const [reason, expected, appearance] of [
      ['exercise', '运动背心'], ['formal_outing', '长风衣'], ['exercise', '球衣', '球衣'],
    ]) {
      const res = await timelineTransition({ ...scene, appearanceChangeReason: reason, appearance }, deps);
      expect((await deps.store.getEventById(res.transition!.event_id))?.appearance).toBe(expected);
    }
  });

  it('does not leak retained bad geography or lose zero-progress macro context on a fast read', async () => {
    const deps = dependencies();
    const evt = await prepareTimelineEvent({ source: 'explicit_transition', store: deps.store, anchor,
      persona: emptyPersonaContract(), draft: { ...scene, city: '上海' } });
    const old = { ...evt.event!, city: '虚构城', location: '虚构城大桥', lighting_hint: '虚构城的日落',
      location_props: ['虚构城的路牌', '书'], parent_event_tag: 'macro', parent_event_phase: 'start',
      parent_event_progress: 0 };
    await deps.store.putEvent(old);
    deps.personaContext.mockRejectedValue(new Error('Fast read must not load the present home'));
    const result = await timelineResolve({ mode: 'read_only_fast', query: '现在' }, deps);
    expect(result.result?.consumption.fact.status).toBe('present');
    expect(JSON.stringify(result.result)).not.toContain('虚构城');
    expect(result.result?.consumption.scene?.city_id).toBeUndefined();
    expect(result.result?.consumption.scene?.location_props).toEqual(['书']);
    expect((await deps.store.getEventById(old.event_id))?.city).toBe('虚构城');
    expect((await deps.store.getEventById(old.event_id))?.location).toBe('虚构城大桥');
    const prompt = buildDynamicTimelinePromptContext({ nowIso: anchor.now, timezone: anchor.timezone,
      activeInstant: old, activeMacro: null, recentEvents: [old] });
    expect(prompt).toContain('parent_event_progress=0');
    expect(prompt).not.toContain('city_selector=');
    expect(prompt).not.toContain('虚构城');
    expect(buildSilentBackgroundNote(null, old)).not.toContain('虚构城');
  });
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
    expect(result.result?.consumption.query.preset).toBe('past_point');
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
