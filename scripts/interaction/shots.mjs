import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const cam = (args = {}) => ({ name: 'stella_selfie', args });
const previous = cam({ source: 'previous' });
const prompt = 'City: Tomorrow · 聚焦雨窗中的倒影。';

export function reference(results) {
  const ref = results.at(-1)?.match(/"scene_ref":"([^"]+)"/)?.[1];
  return ref ?? 'invalid';
}

export function imageCalls(dir) {
  const log = path.join(dir, 'calls.jsonl');
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
}

export async function shots({ turn, read, eventId, dir, stateDir, mockServer, faults }) {
  const calls = () => imageCalls(dir);
  const lookup = async () => {
    const before = calls().length;
    await turn('Which shot could I mean?', previous);
    const output = mockServer.requests.filter(r => r.kind === 'main').at(-1).responses.at(-1);
    assert.equal(calls().length, before);
    assert.doesNotMatch(output, /outbound|prompt|digest|instance|\/selfie /);
    return JSON.parse(output);
  };
  const shoot = async (source, clue, step, idea = prompt) => {
    const before = calls().length;
    const useCamera = results => cam({ source, clue, prompt: idea, ...(step && { scene_ref: reference(results) }) });
    const delivery = await turn('Take one photograph. ' + clue, ...[step, useCamera].filter(Boolean));
    const sent = calls();
    assert.equal(sent.length, before + 1, 'Missing or duplicate shot ' + delivery.slice(0, 190));
    assert.equal(sent.at(-1).prompt, idea, 'The creative text must be identical to the Agent input');
    assert.match(delivery, /image|mediaUrl/i);
    assert.doesNotMatch(delivery, /\/selfie |PRIVATE_|receipt/);
  };

  if (read) {
    const thirdParty = read !== 'timeline_resolve';
    const current = { name: read, args: thirdParty ? {} : { kind: 'current', eventId } };
    await shoot('current', '窗边', current);
    const first = await lookup();
    assert.equal(first.candidates[0].status, 'handed_off');
    const { observation } = first.candidates[0];
    assert.equal(observation.readTool, read);
    if (eventId) assert.equal(observation.eventId, eventId);
    const args = thirdParty ? { original: observation.eventId, instant: observation.observedAt } :
      { kind: 'history', eventId: observation.eventId, observedAt: observation.observedAt };
    const history = { name: observation.readTool, args };
    await shoot('history', '纸鹤特写', history, '靠近桌面，从笔筒的空隙拍一个侧影。');
    await shoot('creative', '街边', null, '想象一条铺满金色落叶的街道，拍平视半身。');
    const selection = await lookup();
    assert.deepEqual(selection.candidates.map(c => c.intended), ['街边', '纸鹤特写', '窗边']);
    assert.ok(!selection.candidates[0].observation);
    const choice = selection.candidates.find(item => item.intended === '窗边').observation;
    assert.deepEqual(choice, observation);
    await shoot('previous', '窗边换角度', { name: choice.readTool, args }, 'Low angle, camera just above the windowsill.');
  } else {
    await shoot('creative', '雨窗');
    assert.equal((await lookup()).candidates[0].type, 'creative');
    const clue = 'wide shot in sunlit workshop, navy knit cap, blue work jacket, wooden model sailboat and full workbench';
    await shoot('creative', clue, null, 'A wide view of a bright workshop with a model sailboat.');
    assert.equal((await lookup()).candidates[0].intended, clue.slice(0, 100));
  }
  const successful = calls().length;
  if (faults) {
    for (const [fault, hint] of [['timeout', '结果未知'], ['invalid', '未通过校验'], ['save', '未能交付']]) {
      const marker = path.join(dir, 'fault');
      const media = path.join(fs.realpathSync(stateDir), 'media');
      const outbound = path.join(media, 'outbound');
      const saved = path.join(media, 'outbound-before-test');
      if (fault === 'save') {
        assert.equal(fs.realpathSync(outbound), outbound);
        assert.ok(!fs.existsSync(saved));
        fs.renameSync(outbound, saved);
        fs.writeFileSync(outbound, 'block a new directory', { flag: 'wx' });
      }
      fs.writeFileSync(marker, fault);
      const before = calls().length;
      try {
        const receipt = await turn('Take one new photo.', cam({ source: 'creative', prompt }));
        assert.ok(receipt.includes(hint) && receipt.includes('可能已收费'), fault + ' ' + receipt.slice(0, 200));
        assert.doesNotMatch(receipt, /Test turn complete|mediaUrl|Synthetic provider/);
        assert.equal(calls().length, before + 1);
      } finally {
        fs.unlinkSync(marker);
        if (fault === 'save') {
          fs.unlinkSync(outbound);
          fs.renameSync(saved, outbound);
        }
      }
    }
    const before = calls().length;
    await turn('Old free preview input.', cam({ intent: 'creative', prompt }));
    await turn('/selfie confirm ' + 'a'.repeat(24));
    await turn('/selfie received ' + 'a'.repeat(24));
    assert.equal(calls().length, before);
  }
  assert.ok(calls().every(x => x.count === 1 && x.same && x.model === 'synthetic'));
  return { imageRequests: calls().length, successful };
}
