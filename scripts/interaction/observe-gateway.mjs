import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// The actual host supplies the admission, tool ticket and private WebChat
// delivery. Only model responses, the image provider and the clock are fake.
export async function checkObservation({ turn, scene, time, calls, mock, dir, cam, move, workspace, mode, interview }) {
  const observations = () => mock.requests.filter(r => r.kind === 'observation');
  const images = response => response?.content?.filter(part => part.type === 'image') ?? [];
  const ask = async (text, expected, chat = turn) => {
    await chat(text);
    const request = mock.requests.findLast(r => r.kind === 'main');
    const message = request.systemText + '\n' + request.turnUserText;
    const current = await scene();
    assert.ok(current?.event_id, 'Missing scene after a direct question');
    if (expected) assert.equal(current.event_id, expected);
    assert.ok(message.includes('event_id=' + current.event_id), 'Prompt and persisted event must agree');
    assert.ok(message.includes('appearance=' + current.appearance));
    assert.ok(message.includes('daylight_phase=' + current.daylight_phase));
    return current;
  };
  const shot = async (text, ...steps) => {
    const count = calls().length;
    const response = await turn(text, ...steps, cam());
    assert.equal(images(response).length, 1, JSON.stringify({
      mode, text, response: response?.text, observations: observations().length, imageCalls: calls().length,
    }));
    assert.equal(calls().length, count + 1);
    assert.equal(calls().at(-1).same, true);
    assert.doesNotMatch(calls().at(-1).prompt, /TIMELINE|USER\.md|PERSONA|evt-|trans-/);
    return scene();
  };
  assert.equal(await scene(), undefined);
  const first = await shot('发张自拍');
  assert.equal(observations().length, 1);
  assert.equal(first.activity, '画版型草图');
  assert.match(calls().at(-1).prompt, /画版型草图/);
  assert.match(calls().at(-1).prompt, /浅灰针织衫/);
  assert.match(observations()[0].rawUserText, /蓝色速干上衣/);
  assert.doesNotMatch(observations()[0].rawUserText, /发张自拍|USER\.md/);
  time('2026-12-27T13:03:00+08:00');
  await ask('你现在在做什么？', first.event_id);
  assert.equal((await shot('现在再拍张自拍')).event_id, first.event_id);
  assert.equal(observations().length, 1);
  time('2026-12-27T13:21:00+08:00');
  assert.equal(await scene(), undefined);
  const second = await ask('你现在穿什么？');
  assert.notEqual(second.event_id, first.event_id);
  assert.equal((await shot('发张自拍')).event_id, second.event_id);
  assert.equal(observations().length, 2);

  time('2026-12-27T13:45:00+08:00');
  const third = await shot('你在干嘛，拍来看看');
  assert.notEqual(third.event_id, second.event_id);
  assert.equal(observations().length, 3);
  const question = mock.requests.findLast(r => r.kind === 'main' && r.toolCalls.includes('stella_selfie'));
  assert.ok((question.systemText + question.turnUserText).includes(third.event_id));

  time('2026-12-27T14:10:00+08:00');
  const before = calls().length;
  const identity = path.join(workspace, 'IDENTITY.md');
  const avatar = fs.readFileSync(identity);
  fs.writeFileSync(identity, '- Name: Iris\n');
  assert.equal(images(await turn('发张自拍', cam())).length, 0);
  fs.writeFileSync(identity, avatar);
  assert.equal(images(await turn('昨天在海边那张', cam({ intent: 'history', historyQuery: '海边' }))).length, 0);
  assert.equal(images(await turn('对镜自拍', cam({ mode: 'mirror' }))).length, 0);
  assert.equal(calls().length, before);
  assert.equal(observations().length, 3);
  assert.equal(await scene(), undefined);
  assert.equal(images(await turn('假装在公园自拍', cam({ intent: 'creative', setting: '公园' }))).length, 1);
  assert.equal(await scene(), undefined);
  assert.equal(observations().length, 3);

  fs.writeFileSync(path.join(dir, 'broken'), '');
  assert.equal(images(await turn('发张自拍', cam())).length, 0);
  assert.equal(calls().length, before + 2);
  assert.equal(observations().length, 4);
  const failedId = (await scene()).event_id;
  fs.unlinkSync(path.join(dir, 'broken'));
  await ask('你在干嘛？', failedId);
  assert.equal(observations().length, 4);

  time('2026-12-27T17:30:00+08:00');
  const gym = await shot('去健身房训练再拍张自拍', move({
    location: '健身房窗边', action: '在跑步机上训练', activityMode: 'exercise', mode: 'interrupt',
    estimatedDurationMinutes: 90, lightingHint: '暖橙色落日逆光',
  }));
  assert.equal(gym.daylight_phase, 'dusk');
  assert.equal(gym.appearance, '蓝色速干上衣和黑色运动裤');
  assert.match(calls().at(-1).prompt, /跑步机/);
  assert.match(calls().at(-1).prompt, /蓝色速干上衣/);
  time('2026-12-27T18:20:00+08:00');
  const evening = await ask('你在哪？', gym.event_id);
  assert.equal(evening.daylight_phase, 'dark');
  const prior = await turn('刚才那张近一点', cam({ intent: 'previous', composition: 'closer' }));
  assert.equal(images(prior).length, 1, prior?.text);
  assert.match(calls().at(-1).prompt, /落日/);
  assert.doesNotMatch(calls().at(-1).prompt, /天色已黑/);
  assert.equal((await shot('发张自拍')).event_id, gym.event_id);
  const prompt = calls().at(-1).prompt;
  assert.match(prompt, /窗外天色已黑/);
  assert.doesNotMatch(prompt, /落日|阳光|开衫|外套/);
  time('2026-12-27T21:00:00+08:00');
  assert.equal(await scene(), undefined);
  const ended = await turn('上一张拍宽一点', cam({ intent: 'previous', composition: 'wider' }));
  assert.equal(images(ended).length, 1);
  assert.match(calls().at(-1).prompt, /窗外天色已黑/);
  assert.equal(await scene(), undefined);
  assert.equal(observations().length, 4);

  // Exercise the real host's strict JSON store. A generic work block has
  // capture conditions but no named public place to pass to its child.
  time('2026-12-28T09:00:00+08:00');
  await turn('接下来连续工作三小时', move({
    location: '工作室窗边', action: '工作中', activityMode: 'work_or_study',
    appearance: '浅灰针织衫和蓝色牛仔裤', estimatedDurationMinutes: 180,
  }));
  const block = await scene();
  assert.equal(block.activity, '工作中');
  time('2026-12-28T09:16:00+08:00');
  const detail = await ask('你现在在干嘛？');
  assert.notEqual(detail.event_id, block.event_id);
  assert.equal(detail.activity, '画版型草图');
  assert.equal(detail.location, block.location);
  assert.equal(detail.appearance, block.appearance);
  assert.equal((await shot('发张自拍')).event_id, detail.event_id);
  assert.equal(observations().length, 5);
  if (interview) {
    // A slash command opens the interview without an agent tool result.
    // Run during waking hours so the sleep guard cannot hide a leaked write.
    time('2026-12-29T10:00:00+08:00');
    assert.equal(await scene(), undefined);
    const count = calls().length;
    const opened = await interview.begin();
    assert.match(JSON.stringify(opened) ?? '', /已有档案|继续|取消/);
    const start = mock.requests.length;
    await interview.turn('你现在在干嘛？');
    const chat = mock.requests.slice(start).filter(r => r.kind === 'main');
    const prompt = chat.map(r => r.systemText + '\n' + r.turnUserText).join('\n');
    assert.equal(observations().length, 5, 'A slash-command interview must suppress current observation');
    assert.ok(prompt.includes('PERSONA_INTERVIEW_V2'), 'Expected active interview guidance');
    assert.ok(!/TIMELINE_V3_GUIDANCE|TIMELINE_V3_CONTEXT/.test(prompt), 'Unexpected timeline guidance in interview');
    assert.equal(images(await interview.turn('发张自拍', cam())).length, 0);
    assert.equal(calls().length, count);
    assert.equal(observations().length, 5);
    assert.equal(await scene(), undefined);
    await interview.turn('取消访谈', { name: 'persona_interview_advance', args: { action: 'cancel' } });
    await ask('你现在在干嘛？', undefined, interview.turn);
    assert.equal(observations().length, 6);
  }
  return { firstPhoto: true, interview: Boolean(interview), observations: observations().length, imageCalls: calls().length };
}
