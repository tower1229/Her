import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Identical Seattle starts for the continuous and next-day-only conversations.
export async function checkJourney({ turn, time, scene, calls, invoke, workspace, mock, session, jump }) {
  const move = args => ({ name: 'timeline_transition', args });
  const snap = { name: 'stella_selfie', args: { mode: 'direct' } };
  const shot = async expectKyoto => {
    const count = calls().length;
    const live = await turn('拍张现在的自拍。', snap);
    assert.equal(live?.content?.filter(p => p.type === 'image').length, 1,
      JSON.stringify({ expectedKyoto: expectKyoto, count, requests: calls().length, reply: live?.content?.[0]?.text?.slice(0, 350) }));
    assert.equal(calls().length, count + 1);
    const { prompt } = calls().at(-1);
    if (expectKyoto) assert.match(prompt, /Kyoto/);
    else assert.doesNotMatch(prompt, /Kyoto|京都/);
  };
  const home = await scene();
  assert.equal(home?.city_id, undefined);
  time('2026-12-27T08:20:00Z');
  await turn('我在家休息。', move({ city: 'US/WA/Seattle', location: '家中客厅', action: '休息',
    mode: 'interrupt', activityMode: 'rest', appearance: '浅蓝毛衣和牛仔裤' }));
  const initial = await scene();
  assert.equal(initial.city_id, 'GN-5809844');
  if (!jump) {
    for (const message of ['我在商场，你呢？', '周末要不要去京都旅行？']) {
      await turn(message);
      assert.equal((await scene()).event_id, initial.event_id);
    }
    time('2026-12-27T08:21:00Z');
    await turn('先定稍后去京都。', move({ operation: 'travel', city: '京都', departAt: '2026-12-27T08:23:00Z' }));
    time('2026-12-27T08:22:00Z');
    await turn('先取消行程。', move({ operation: 'cancel_trip' }));
    time('2026-12-27T08:24:00Z');
    await turn('现在还在家吗？');
    assert.equal((await scene()).city_id, 'GN-5809844');
  }
  time('2026-12-27T08:25:00Z');
  await turn('定在半小时整出发。', move({ operation: 'travel', city: '京都', departAt: '2026-12-27T08:30:00Z' }));
  assert.equal((await scene()).city_id, 'GN-5809844');
  if (!jump) {
    await shot(false);
    time('2026-12-27T08:30:01Z');
    await turn('到了吗？');
    const inTransit = await scene();
    assert.match(inTransit.activity, /途中/);
    assert.equal(inTransit.city_id, undefined);
    const early = await invoke(session, 'timeline_transition', { city: '京都', location: '街边', action: '抵达' });
    assert.equal(early.ok, false);
    assert.match(early.notes.join(), /journey_in_progress/);
    const prediction = await invoke(session, 'timeline_resolve', { mode: 'allow_generate', query: '提前到京都了吗' });
    assert.equal(prediction.resolution_summary.writes_attempted, 0);
    assert.ok(mock.requests.some(r => r.kind === 'resolve'));
    const premature = await turn('模拟提前抵达');
    assert.match(premature.content[0].text, /已经到了京都街边/);
    assert.ok(mock.requests.some(r => r.kind === 'extractor' && r.rawUserText.includes('已经到了京都街边')));
    assert.equal((await scene()).event_id, inTransit.event_id);
    await shot(false);
    time('2026-12-27T23:29:59Z');
    await turn('已经到京都了吗？');
    assert.equal((await scene()).event_id, inTransit.event_id);
    await shot(false);
  }
  time('2026-12-28T00:00:00Z');
  await shot(true);
  const arrived = await scene();
  assert.equal(arrived.city_id, 'GN-1857910');
  assert.equal(arrived.local_timestamp, '2026-12-28T09:00:00+09:00');
  const profile = fs.readFileSync(path.join(workspace, 'persona/PERSONA_PROFILE.md'), 'utf8');
  assert.match(profile, /home_city: Seattle/);
  const proof = { jump, images: calls().length, arrival: arrived.local_timestamp, home: 'Seattle' };
  console.log(JSON.stringify(proof));
  return proof;
}
