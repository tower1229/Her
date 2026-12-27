import { composeCameraRequest } from '../camera/camera-composition';
import { prepareTimelineEvent } from '../core/event_candidate';
import { emptyPersonaContract } from '../persona/persona_contract';
import { runBackgroundExtraction } from '../runtime/background_extractor';
import { prepareLifeWindow } from '../runtime/life_window';
import { TimelineEventStore } from '../storage/timeline_event_store';
import { createInMemoryKeyedStoreV2 } from '../testing/in_memory_keyed_store';
import { timelineResolve } from './timeline_resolve';
import { timelineTransition, type TimelineTransitionInput } from './timeline_transition';

const orange = '橘色风衣';
const everyday = '米白针织衫和深蓝色牛仔裤';
const home = '浅灰家居服';
const seattle = 'US/WA/Seattle';
const depart = '2026-12-27T08:30:00Z';
const after = '2026-12-28T00:00:00Z';
const mall = '前滩太古里';

async function household(city = '上海') {
  const west = city === seattle;
  const anchor = { now: west ? '2026-12-27T00:25:00-08:00' : '2026-12-27T13:00:00+08:00',
    timezone: west ? 'America/Los_Angeles' : 'Asia/Shanghai' };
  const persona = emptyPersonaContract();
  Object.assign(persona.identity, { home_city: west ? 'Seattle' : city, home_timezone: anchor.timezone,
    home_country: west ? 'US' : 'CN', ...(west && { home_area: 'WA' }) });
  Object.assign(persona.appearance, { default_home_style: home, default_outing_style: everyday });
  const store = new TimelineEventStore(createInMemoryKeyedStoreV2());
  const deps = { workspaceDir: '/fixture', store, currentTime: async () => anchor,
    personaContext: async () => ({ contract: persona, should_constrain_generation: true }) };
  const input = (params: TimelineTransitionInput) => timelineTransition(params, deps);
  const commit = async (params: TimelineTransitionInput) => {
    const result = await input(params);
    if (!result.ok || !result.transition) throw new Error(result.notes.join(','));
    return result.transition;
  };
  await commit({ city, location: '家中客厅', action: '在家休息', appearance: home });
  const next = async (iso?: string) => {
    anchor.now = iso ?? new Date(Date.parse(anchor.now) + 60_000).toISOString();
    const window = await prepareLifeWindow(store, anchor, persona, 72, true);
    return window.activeInstant ?? window.activeMacro;
  };
  const current = () => timelineResolve({ mode: 'read_only_fast' }, deps);
  const history = (query: string) => timelineResolve({ mode: 'read_only', query }, { ...deps, photoHistory: true });
  const shoot = async () => composeCameraRequest({ mode: 'direct' }, async () => ({ resolved: await current() }));
  return { store, next, input, commit, current, history, shoot, anchor, persona, deps };
}

async function inStore(outing = everyday) {
  const user = await household();
  user.persona.appearance.default_outing_style = outing;
  await user.next();
  await user.commit({ operation: 'go_shopping', placeName: mall });
  await user.next('2026-12-27T13:31:00+08:00');
  await user.next();
  return user;
}

describe('Travel phases and read-only camera boundaries', () => {
  it('H02 verifies the requested venue against the city and advances at 30 minutes', async () => {
    const { input, anchor, store, persona, next, commit } = await household();
    const draft = { place_name: '某某影城', location: '某某影城的虚构店', action: '在虚构店' };
    const auto = await prepareTimelineEvent({ draft, store, anchor, persona, source: 'async_agent_end' });
    expect(auto.event).toMatchObject({ location: '商场女装店内', action: '逛店' });
    expect(auto.event?.place).toBeUndefined();
    await next();
    expect((await input({ operation: 'go_shopping', placeName: '某某影城' })).ok).toBe(false);
    expect((await input({ operation: 'go_shopping', city: '北京', placeName: mall })).ok).toBe(false);
    const trip = await commit({ operation: 'go_shopping', placeName: mall });
    expect(trip.journey?.phase).toBe('transit');
    expect((await next())?.journey?.phase).toBe('transit');
    expect(await next(trip.journey!.arrive_at)).toMatchObject({
      journey: { phase: 'arrived' }, place: { name: mall, city_id: 'CN-310000' }, appearance: everyday,
    });
  });

  it.each([true, false])('H03–06 scheduled, transit, midnight, arrival with intermediate turns=%s', async intermediate => {
    const { next, commit, deps, input, anchor, shoot, persona, store } = await household(seattle);
    await next();
    const trip = await commit({ operation: 'travel', city: '京都', departAt: depart });
    expect(trip.journey).toMatchObject({ phase: 'scheduled', arrive_at: '2026-12-27T23:30:00.000Z' });
    expect((await next())?.city_id).toBe('GN-5809844');
    expect(JSON.stringify(await shoot())).not.toMatch(/Kyoto|京都/);
    if (intermediate) {
      const transit = await next('2026-12-27T08:30:01Z');
      expect(transit?.journey?.phase).toBe('transit');
      expect(transit?.city_id).toBeUndefined();
      const early = { city: '京都', action: '到了京都', location: '街边' };
      expect((await input(early)).ok).toBe(false);
      const data = { action: 'generate_new_fact', generated_event: early, has_new_event: true, event: early };
      const llmClient = { completeJson: async () => ({ ok: true as const, mode: 'direct' as const, rawText: '{}', data: data as never }) };
      const generated = await timelineResolve({ mode: 'allow_generate', query: '已到京都吗' }, { ...deps, llmClient });
      expect(generated.resolution_summary.writes_attempted).toBe(0);
      const extracted = await runBackgroundExtraction({ messages: [{ role: 'assistant', content: '我到了京都。' }] },
        { ...deps, llmClient });
      expect(extracted.reason).toContain('journey_in_progress');
      expect(JSON.stringify(await shoot())).not.toMatch(/Kyoto|京都/);
      expect((await next('2026-12-27T23:29:59Z'))?.journey?.phase).toBe('transit');
      expect(JSON.stringify(await shoot())).not.toMatch(/Kyoto|京都/);
    }
    anchor.now = after;
    const before = await store.queryEvents();
    await prepareLifeWindow(store, anchor, persona, 72, false);
    expect(await store.queryEvents()).toEqual(before);
    const arrival = await next(after);
    expect(arrival).toMatchObject({ city_id: 'GN-1857910', journey: { phase: 'arrived' },
      timestamp: '2026-12-28T09:00:00+09:00', timezone: 'Asia/Tokyo' });
    const snapshot = await store.queryEvents();
    expect(JSON.stringify(await shoot())).toMatch(/Kyoto|京都/);
    expect(await store.queryEvents()).toEqual(snapshot);
    expect(persona.identity.home_city).toBe('Seattle');
  });

  it('H07 excludes the user, hypothetical outings and cancelled journeys', async () => {
    const { deps, next, commit, store } = await household(seattle);
    for (const content of ['我在商场，你呢', '周末要不要去京都旅行', '如果你去商场呢']) {
      const completeJson = jest.fn();
      const result = await runBackgroundExtraction({ messages: [{ role: 'user', content },
        { role: 'assistant', content: '我想想。' }] }, { ...deps, llmClient: { completeJson } });
      expect(result.reason).toBe('user_or_hypothetical');
      expect(completeJson).not.toHaveBeenCalled();
    }
    await next();
    await commit({ operation: 'travel', city: '京都', departAt: depart });
    await next();
    await commit({ operation: 'cancel_trip' });
    await next(after);
    expect((await store.queryEvents()).every(event => event.city_id === 'GN-5809844')).toBe(true);
  });
});

describe('Shopping facts remain local to a scene', () => {
  it('F04–05 changes the fitting, restores clothing and disambiguates old scenes at home', async () => {
    const { next, commit, current, history, store } = await inStore();
    const first = await commit({ operation: 'try_on', item: orange });
    expect(first.appearance).toContain(orange);
    expect((await current()).result?.consumption.scene?.event_id).toBe(first.event_id);
    await next();
    const other = await commit({ operation: 'try_on', item: '深蓝色风衣' });
    expect(other.event_id).not.toBe(first.event_id);
    expect(other.appearance).not.toContain(orange);
    await next();
    expect((await commit({ operation: 'return_item' })).appearance).toBe(everyday);
    await next();
    await commit({ operation: 'leave_shop' });
    expect(JSON.stringify(await current())).not.toContain(orange);
    await next();
    const travel = await commit({ operation: 'go_home' });
    expect((await next(travel.journey!.arrive_at))?.appearance).toBe(home);
    const snapshot = await store.queryEvents();
    expect((await history('试穿橘色风衣')).result?.consumption.scene?.event_id).toBe(first.event_id);
    expect((await history('试穿橘色的风衣')).result?.consumption.scene?.event_id).toBe(first.event_id);
    expect((await history('试穿风衣')).error?.message).toContain('不止一次');
    expect((await history('试穿红色羽绒服')).result?.consumption.fact.status).toBe('empty');
    expect((await history('试穿绿色风衣')).result?.consumption.fact.status).toBe('empty');
    expect((await history('潜水')).result?.consumption.fact.status).toBe('empty');
    expect((await current()).result?.consumption.scene?.appearance).toBe(home);
    expect(await store.queryEvents()).toEqual(snapshot);
  });

  it('F04 replaces the outer coat during the fitting and restores the entire outfit when leaving', async () => {
    const outfit = '浅焦糖色灯芯绒短外套，内搭奶白色棉T恤和深蓝色牛仔裤';
    const { commit, next } = await inStore(outfit);
    expect((await commit({ operation: 'try_on', item: orange })).appearance).toBe(orange + '，内搭奶白色棉T恤和深蓝色牛仔裤');
    await next();
    expect((await commit({ operation: 'leave_shop' })).appearance).toBe(outfit);
  });

  it('F07 never sells a fitting and records only a stated price', async () => {
    const { commit, store, next, persona } = await inStore();
    await commit({ operation: 'try_on', item: orange });
    expect((await store.queryEvents()).some(event => event.purchase)).toBe(false);
    await next();
    await commit({ operation: 'buy' });
    expect((await store.queryEvents())[0]?.purchase).toEqual({ item: orange });
    await next();
    await commit({ operation: 'buy', item: orange, priceYuan: 390 });
    const events = await store.queryEvents();
    expect(events[0]?.purchase).toEqual({ item: orange, price_yuan: 390 });
    expect(events[0]?.action).toContain('核对小票');
    expect(events.filter(e => e.action.includes('结账购买'))).toHaveLength(1);
    expect(persona.appearance.default_outing_style).toBe(everyday);
  });
});
