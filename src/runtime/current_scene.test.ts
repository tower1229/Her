import { CurrentSceneObserver } from './current_scene';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { TimelineEventStore } from '../storage/timeline_event_store';
import { emptyPersonaContract } from '../persona/persona_contract';
import { timelineTransition } from '../tools/timeline_transition';

const draft = { action: '在窗边画草图', location: '工作室窗边', activity_mode: 'work_or_study',
  appearance: '米色针织衫', estimated_duration_minutes: 30 };
const proposal = { action: 'generate_new_fact', request_type: 'now', generated_event: draft };
function fixture() {
  const observer = new CurrentSceneObserver();
  const store = new TimelineEventStore(createInMemoryKeyedStoreV2());
  const contract = emptyPersonaContract();
  contract.identity = { ...contract.identity, home_city: '无锡', home_timezone: 'Asia/Shanghai', home_country: 'CN' };
  const clock = { now: '2026-12-29T14:00:00+08:00', timezone: 'Asia/Shanghai' };
  const completeJson = jest.fn().mockResolvedValue({ data: proposal });
  const deps = { agentId: 'main', partition: 'main:one', store, workspaceDir: '/test',
    currentTime: async () => ({ ...clock }), personaContext: async () => ({ contract, should_constrain_generation: true }),
    lookbackHours: 72, llmClient: { completeJson } };
  const observe = (signal?: AbortSignal) => observer.observe(deps, { assertActive: () => signal?.throwIfAborted(), signal });
  return { store, deps, observe, completeJson, clock, contract };
}

describe('authorized observations', () => {
  it('fills only an unspecified outfit in an active scene and preserves the event on subsequent views', async () => {
    const { store, deps, observe, completeJson, contract } = fixture();
    const saved = await timelineTransition({ location: '家中客厅', action: '看书' }, deps);
    const id = saved.transition!.event_id;
    const old = await store.getEventById(id);
    expect(old?.appearance).toBe('日常穿着');
    contract.appearance.default_home_style = '白色短袖或米色针织衫';
    const enriched = (await observe()).window.activeInstant;
    expect(enriched).toEqual({ ...old, appearance: '米色针织衫' });
    contract.appearance.default_home_style = '蓝色睡衣';
    expect((await observe()).window.activeInstant).toEqual(enriched);
    expect(completeJson).not.toHaveBeenCalled();
    expect(await store.queryEvents()).toHaveLength(1);
  });

  it('refuses a stale or cancelled write when filling an old outfit', async () => {
    const { store, deps, clock } = fixture();
    const first = await timelineTransition({ location: '家中客厅', action: '看书' }, deps);
    const revision = await store.readRevision();
    const fill = (assertActive?: () => void) =>
      store.fillCurrentAppearance(first.transition!.event_id, '白色T恤', clock.now, { revision, assertActive });
    await expect(fill(() => { throw new Error('cancelled'); })).rejects.toThrow('cancelled');
    await timelineTransition({ location: '家中厨房', action: '洗水果' }, deps);
    expect(await fill()).toBe(false);
    expect((await store.getEventById(first.transition!.event_id))?.appearance).toBe('日常穿着');
  });

  it('shares one generation across simultaneous sessions and re-observes after expiry without resurrecting an old ID', async () => {
    const { store, observe, completeJson, clock } = fixture();
    const both = await Promise.all([observe(), observe()]);
    const first = both[0].window.activeInstant!;
    expect(first.action).toBe(draft.action);
    expect(both[1].window.activeInstant?.event_id).toBe(first.event_id);
    expect(completeJson).toHaveBeenCalledTimes(1);
    expect(await store.queryEvents()).toHaveLength(1);
    expect((await observe()).window.activeInstant?.event_id).toBe(first.event_id);
    clock.now = '2026-12-29T14:30:00+08:00';
    const next = await observe();
    expect(next.window.activeInstant?.event_id).toBeTruthy();
    expect(next.window.activeInstant?.event_id).not.toBe(first.event_id);
    expect(completeJson).toHaveBeenCalledTimes(2);
    expect(await store.queryEvents()).toHaveLength(2);
  });

  it.each(['interrupt', 'rebuild'] as const)('cannot overwrite a concurrent %s', async mode => {
    const { store, observe, completeJson, clock } = fixture();
    completeJson.mockImplementation(async () => {
      await store.commitScene({ schema_version: '3.0', event_id: 'newer', timestamp: clock.now,
        local_date: '2026-12-29', timezone: clock.timezone, location: '家中客厅', action: '听音乐',
        activity_mode: 'leisure', appearance: '灰色毛衣', emotion_primary: '平静', estimated_duration_minutes: 45,
        status: 'active', source: 'explicit_transition', confidence: 1, fingerprint: 'leisure' }, mode, clock.now);
      return { data: proposal };
    });
    expect((await observe()).window.activeInstant?.event_id).toBe('newer');
    expect(await store.queryEvents()).toHaveLength(1);
  });

  it('releases the shared observation after timeout even when the provider ignores cancellation', async () => {
    jest.useFakeTimers();
    try {
      const { store, completeJson, observe, deps } = fixture();
      Object.assign(deps, { llmTimeoutMs: 150 });
      let late!: (response: unknown) => void;
      completeJson.mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
      const first = expect(observe()).rejects.toThrow(/timed out/);
      await jest.advanceTimersByTimeAsync(151);
      await first;
      expect(completeJson.mock.calls[0]![0]).toMatchObject({ timeoutMs: 150, retryTransient: false, allowIsolatedFallback: false });
      expect((await observe()).window.activeInstant?.action).toBe(draft.action);
      late({ data: { ...proposal, generated_event: { ...draft, action: '迟到的回答' } } });
      await jest.advanceTimersByTimeAsync(1);
      expect(await store.queryEvents()).toMatchObject([{ action: draft.action }]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('honors cancellation before writing and releases the failed operation', async () => {
    const { store, observe, completeJson } = fixture();
    const stop = new AbortController();
    completeJson.mockImplementationOnce(async () => {
      stop.abort();
      return { data: proposal };
    });
    await expect(observe(stop.signal)).rejects.toThrow();
    expect(await store.queryEvents()).toEqual([]);
    expect((await observe()).window.activeInstant?.action).toBe(draft.action);
  });

  it('advances a due journey once and reuses a macro event without fabricating a second activity', async () => {
    const { deps, store, observe, completeJson, clock } = fixture();
    await timelineTransition({ location: '家中书房', city: '无锡', action: '画图', estimatedDurationMinutes: 180 }, deps);
    expect((await observe()).window.activeMacro?.action).toBe('画图');
    await timelineTransition({ operation: 'go_shopping' }, deps);
    clock.now = '2026-12-29T14:31:00+08:00';
    const both = await Promise.all([observe(), observe()]);
    expect(both[0].window.activeInstant?.journey?.phase).toBe('arrived');
    expect(both[1].window.activeInstant?.event_id).toBe(both[0].window.activeInstant?.event_id);
    expect((await store.queryEvents()).filter(e => e.journey?.phase === 'arrived')).toHaveLength(1);
    expect(completeJson).not.toHaveBeenCalled();
  });

  it.each([
    { action: 'return_empty' }, { ...proposal, request_type: 'past_point' },
    { ...proposal, generated_event: { ...draft, location: '京都街边' } },
    { ...proposal, generated_event: { ...draft, action: '和朋友一起画草图' } },
    { ...proposal, generated_event: { ...draft, action: '窗外下雪了' } },
    { ...proposal, generated_event: { ...draft, timestamp: '2026-12-28T08:00:00+08:00' } },
    { ...proposal, generated_event: { ...draft, city: '京都' } },
    { ...proposal, generated_event: { ...draft, action: '刚刚和你一起买了风衣' } },
    { ...proposal, generated_event: { ...draft, action: '已经付款' } },
    { ...proposal, generated_event: { ...draft, journey: {} } },
    { ...proposal, generated_event: { ...draft, location: '酒吧' } },
  ])('rejects unsupported or ungrounded proposals %j', async data => {
    const { store, observe, completeJson, contract } = fixture();
    contract.scene.implausible_or_rare_locations.push('酒吧');
    completeJson.mockResolvedValue({ data });
    expect((await observe()).window.activeInstant).toBeNull();
    expect(await store.queryEvents()).toEqual([]);
  });

  it('allows only a compatible short detail inside a vague macro and caps it at the parent end', async () => {
    const { deps, clock, observe, store, completeJson } = fixture();
    const macro = await timelineTransition({ location: draft.location, activityMode: 'work_or_study',
      action: '工作中', appearance: draft.appearance, estimatedDurationMinutes: 180 }, deps);
    completeJson.mockResolvedValueOnce({ data: { ...proposal, generated_event: { ...draft, location: '咖啡馆' } } });
    expect((await observe()).window.activeInstant).toBeNull();
    clock.now = '2026-12-29T16:52:00+08:00';
    const detail = (await observe()).window.activeInstant;
    expect(detail).toMatchObject({ action: draft.action, estimated_duration_minutes: 8,
      parent_event_tag: macro.transition?.event_id, appearance: draft.appearance });
    expect(detail).toStrictEqual(JSON.parse(JSON.stringify(detail)));
    expect((await observe()).window.activeInstant?.event_id).toBe(detail?.event_id);
    expect(await store.queryEvents()).toHaveLength(2);
    expect(completeJson).toHaveBeenCalledTimes(2);
  });

  it('leaves a blank identity alone and does not write a model reply that has already expired', async () => {
    const { observe, deps, clock, completeJson, store } = fixture();
    deps.personaContext = async () => ({ contract: emptyPersonaContract(), should_constrain_generation: false });
    await observe();
    expect(completeJson).not.toHaveBeenCalled();
    deps.personaContext = async () => ({ contract: emptyPersonaContract(), should_constrain_generation: true });
    completeJson.mockImplementationOnce(async () => {
      clock.now = '2026-12-29T14:31:00+08:00';
      return { data: proposal };
    });
    await observe();
    expect(await store.queryEvents()).toEqual([]);
  });

  it('uses the last verified timezone for a gap and honors the local sleep window', async () => {
    const { observe, deps, clock, contract, completeJson } = fixture();
    contract.world_rhythm_constraints = { sleep: { start: '23:30', end: '07:00' } };
    await timelineTransition({ location: '公园', action: '散步', city: 'Sydney', estimatedDurationMinutes: 10 }, deps);
    clock.now = '2026-12-29T21:00:00+08:00';
    expect((await observe()).window.activeInstant).toBeNull();
    expect(completeJson).not.toHaveBeenCalled();
    clock.now = '2026-12-30T10:00:00+08:00';
    const { window } = await observe();
    expect(window.activeInstant?.timezone).toBe('Australia/Sydney');
    expect(JSON.parse(completeJson.mock.calls[0]![0].userPrompt)).toMatchObject({
      anchor: { timezone: 'Australia/Sydney' }, world_rhythm: { season: 'summer' },
    });
  });
});
