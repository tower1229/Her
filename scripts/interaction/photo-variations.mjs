// Additional client turns for the linked tool. Only the local test provider is installed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const photo = args => ({ name: 'stella_selfie', args });
const move = args => ({ name: 'timeline_transition', args });

export async function checkPurchase({ turn, time, scene }) {
  const item = '深蓝色风衣';
  assert.match((await scene()).activity, /试穿/);
  time('2026-12-27T13:33:10+08:00');
  await turn('这件买下吧。', move({ operation: 'buy', item }));
  assert.match((await scene()).activity, /结账购买.*价格未记录/);
  time('2026-12-27T13:33:30+08:00');
  await turn('小票上实付 390 元。', move({ operation: 'buy', item, priceYuan: 390 }));
  const paid = await scene();
  assert.match(paid.activity, /核对小票.*390/);
  assert.doesNotMatch(paid.activity, /结账购买/);
  assert.doesNotMatch(paid.appearance, /风衣/);
}

export async function checkAtHome({ turn, time, scene, calls, images, failure }) {
  const count = calls().length;
  time('2026-12-27T13:35:00+08:00');
  await turn('回家吧。', move({ operation: 'go_home' }));
  time('2026-12-27T14:06:00+08:00');
  const past = await turn('把之前试穿橘色风衣的镜拍拉近一点。',
    photo({ intent: 'history', historyQuery: '试穿橘色风衣', mode: 'mirror', composition: 'closer' }));
  assert.equal(images(past).length, 1);
  const close = calls().at(-1).prompt;
  for (const detail of ['橘色风衣', '一部手机', '袖口']) assert.ok(close.includes(detail));
  assert.equal(await scene(), undefined, 'A historical shot must not advance the due journey home');
  const current = await turn('拍张现在的。', photo({ mode: 'direct' }));
  const home = await scene();
  assert.match(home.location, /客厅/);
  assert.match(home.appearance, /家居服/);
  assert.equal(images(current).length, 1);
  assert.match(calls().at(-1).prompt, /客厅[\s\S]*家居服/);
  assert.doesNotMatch(calls().at(-1).prompt, /风衣|太古里|试衣/);
  const missing = await turn('找一下之前试绿色风衣的照片。',
    photo({ mode: 'mirror', intent: 'history', historyQuery: '试穿绿色风衣' }));
  await failure(missing, /没有找到/);
  assert.equal(calls().length, count + 2);
  const imagine = city => photo({ intent: 'creative', mode: 'direct', city, setting: '街边' });
  const imagined = await turn('想象在京都街边的样子。', imagine('京都'));
  assert.equal(images(imagined).length, 1);
  assert.match(calls().at(-1).prompt, /Kyoto/);
  await failure(await turn('虚构城的街边呢？', imagine('虚构城')), /无法唯一核实/);
  assert.equal(calls().length, count + 3);
  assert.equal((await scene()).event_id, home.event_id);
}

export async function checkDeliveryFailures({ workspace, calls, turn, images, failure, invoke }) {
  const root = fs.realpathSync(path.dirname(workspace));
  assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()));
  assert.match(path.basename(root), /^her-v3-e2e-[a-zA-Z0-9]{6}$/);
  assert.equal(fs.realpathSync(workspace), path.join(root, 'workspace'));
  const count = calls().length;
  const denied = await invoke('agent:main:telegram:group:synthetic', 'stella_selfie', { mode: 'direct' });
  assert.equal(denied.stage, 'permission');
  const identity = path.join(workspace, 'IDENTITY.md');
  const before = fs.readFileSync(identity);
  const shot = text => turn(text, photo({ mode: 'direct' }));
  try {
    fs.writeFileSync(identity, '- Avatar: assets/absent.png\n');
    await failure(await shot('头像不在时拍照。'), /拍照准备失败/);
  } finally {
    fs.writeFileSync(identity, before);
  }
  assert.equal(calls().length, count);
  // Only obstruct the synthetic gateway's outbound directory, after delivery checks.
  const target = path.join(root, 'state', 'media', 'outbound');
  assert.equal(fs.realpathSync(target), target);
  assert.ok(fs.statSync(target).isDirectory());
  const saved = target + '-before-test';
  assert.ok(!fs.existsSync(saved));
  fs.renameSync(target, saved);
  try {
    fs.writeFileSync(target, 'test-only', { flag: 'wx' });
    const failed = await shot('本次模拟媒体保存失败。');
    await failure(failed, /保存失败/);
    assert.equal(images(failed).length, 0);
    assert.equal(calls().length, count + 1);
  } finally {
    if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === 'test-only') fs.unlinkSync(target);
    fs.renameSync(saved, target);
  }
}
