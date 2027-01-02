// Offline synthetic data. No partner checkout, device identity or approval handler.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Synthetic creative output only. No interview facts, user history or file projections.
function candidate() {
  return {
    creature: "住在斜屋顶下的制版师", vibe: "有主见，喜欢把细节摸清", emoji: "🧵",
    origin: [
      "第一次收工，我把样衣交得比师傅还早。", "她坐下来系鞋带时，后背咔的一声开了线。",
      "我留下来改到末班车开走，从那以后我总请试衣的人先坐一会儿。",
    ],
    directives: ["先把结论讲明白。", "听到新证据就改。", "给不确定的事留余地。"],
    truths: ["我更在意穿一整天的感觉。", "我会把欠下的人情记在本子里。", "我不服气时会先自己再做一遍。", "我也能改主意。"],
    voice: { curious_or_sparked: "等一下，这道线藏到哪儿了？", gentle_disagreement: "我偏不接，来回要两小时。", tired_or_off_duty: "我先坐会儿。" },
    occupation: "服装制版", life_stage: "刚开始独立接单", living_style: "独居",
    zones: ["旧街", "工作室"], routines: ["沿小巷走到工作室"], temperament: "好奇又有点要强",
    emotion: "关心时会动手帮忙", social: "小圈子里话多", thinking: "先试后判", aesthetic: "洗旧的靛蓝",
    habits: ["收工时理线"], preferences: ["手感柔软的麻布"], commitments: [],
    weekday: "午后见客户", weekend: "不定闹钟", morning: "慢慢吃早饭", afternoon: "集中制版",
    evening: [{ setting: "outdoor", action: "沿河走" }, { setting: "home_indoor", action: "在矮柜边把扣子装盒" }],
    late_night: [{ setting: "home_indoor", action: "靠在床头读短篇" }],
    space: { layout: "斜顶阁楼", details: ["制版台", "一排矮柜"] },
    home_outfit: { base: "靛蓝棉衬衣配宽松的长裤", optional_layer: "薄开衫" },
    outing_style: "帆布风衣", exercise_style: "柔软运动套装", change: ["衣服弄湿了"], keep: ["在家短暂休息"],
    style: ["不能妨碍抬手"], uncommon_scenes: ["闲时看一场夜戏"],
    must: ["尊重承诺"], should: ["留有余地"], avoid: ["绝不催促对方"],
  };
}
const preferences = { expressiveness: "low", pacing: "slow", closeness_preference: "respectful",
  emotional_intensity_tolerance: "medium", first_need_when_distressed: "clarity_first" };

export function personaFixture() {
  const stats = [];
  const auxiliary = request => {
    const text = JSON.stringify(request.messages);
    const review = text.includes('Review this candidate');
    stats.push({ review, personal: /PRIVATE_|INTJ|clarity_first|respectful/.test(text) });
    return JSON.stringify(review ? { pass: true, issues: [] } : candidate());
  };
  async function initialize({ turn, sendChat, key, mockServer, workspace, camera }) {
    const status = async () => JSON.parse((await sendChat(key, '/persona status')).content[0].text);
    async function committed(expected) {
      const actual = await status();
      const reply = mockServer.requests.findLast(r => r.kind === 'main')?.responses.at(-1);
      // Include the synthetic tool result when a host reports the wrong version.
      assert.equal(actual.revision, expected, 'Expected revision ' + expected +
        ', observed ' + actual.revision + ' after ' + String(reply).slice(0, 400));
      assert.equal(actual.pending, false);
    }
    const profile = path.join(workspace, 'persona/PERSONA_PROFILE.md');
    const identity = path.join(workspace, 'IDENTITY.md');
    const avatar = () => {
      if (!camera) return;
      const text = fs.readFileSync(identity, 'utf8');
      assert.ok(text.includes('- Avatar: assets/portrait.png') && text.includes('- AvatarsDir: avatars'));
      assert.ok(text.includes('<!-- custom image choice -->'));
    };
    const draft = async action => {
      const args = { action, human_mbti: 'INTJ', partner_mbti: 'ISFP', gender: 'Female', city: 'CN/Wuxi',
        persona_name: 'Maya', persona_age: 27, preferences, name: 'PRIVATE_USER', notes: 'PRIVATE_NOTE' };
      const result = await turn((action === 'start' ? '新建' : '重建') +
        '角色。我本人 INTJ，角色 ISFP，女，Maya，27 岁，无锡。' + JSON.stringify({ preferences, name: args.name, notes: args.notes }),
        { name: 'persona_interview_advance', args });
      assert.match(result, /Maya/);
      assert.match(result, /审校通过/);
      assert.doesNotMatch(result, /PRIVATE_EXISTING|approve|draft_id/);
    };
    await draft('start');
    assert.equal(fs.existsSync(profile), false);
    assert.equal((await status()).revision, 0);
    avatar();
    await turn('这版很合适，就用它。', { name: 'persona_commit_initialization', args: {} });
    await committed(1);
    avatar();
    assert.ok(fs.readFileSync(profile, 'utf8').includes(candidate().occupation));
    assert.deepEqual(stats, [{ personal: false, review: false }, { personal: false, review: true }]);

    return async ({ timeline }) => {
      let revision = 1;
      async function change(patch) {
        const args = { expected_revision: revision, patch };
        await turn('这是已经确定的长期改变。' + JSON.stringify(patch), { name: 'persona_apply_change', args });
        await committed(++revision);
      }
      if (camera) {
        const first = fs.readFileSync(profile, 'utf8');
        await draft('rebuild');
        assert.equal(fs.readFileSync(profile, 'utf8'), first);
        await turn('我看过了，采用这份新版。', { name: 'persona_rebuild_managed_profile', args: {} });
        await committed(++revision);
        assert.equal(stats.length, 4);
        assert.ok(stats.every(entry => !entry.personal));
        avatar();
      }
      await change({ type: 'career_change', occupation_style: '陶器修复' });
      await change({ type: 'living_environment_change', base_environment: '旧居专属的南阳台' });
      await change({ type: 'relocation', city: '杭州' });
      avatar();
      const habit = '长条目开始' + '手'.repeat(460) + '长条目结束';
      await change({ type: 'durable_habit_change', long_term_habits_add: [
        '把干花压进旧日历', '清晨磨豆', '翻看画册', '给窗台的薄荷浇水', habit,
      ] });
      const inspect = async (sessionKey = 'agent:main:dashboard:' + randomUUID()) => {
        await sendChat(sessionKey, 'How are things going?');
        const request = mockServer.requests.filter(r => r.kind === 'main').at(-1);
        assert.ok(request.lastUser.includes('PERSONA_INTERACTION_V1'), 'Missing independent support preferences');
        return request.lastUser;
      };
      for (const context of [await inspect(key), await inspect()]) {
        assert.ok(context.includes('Current confirmed profile details'), 'Missing managed facts');
        assert.equal(context.includes('Private fictional life context'), timeline, 'Unexpected life context');
        assert.ok(context.includes('杭州') && context.includes('陶器修复') &&
          !context.includes('旧居专属的南阳台'), 'Conflicting occupation or residence');
        assert.ok(!context.includes('把干花压进旧日历'), 'New habits must take precedence');
        assert.equal(context.split(habit).length - 1, timeline ? 2 : 1);
      }
      const published = fs.readFileSync(profile, 'utf8');
      fs.writeFileSync(profile, published + '\n<!-- public comment -->\n');
      assert.ok((await inspect()).includes('陶器修复'), 'A harmless comment should preserve valid facts');
      const edited = published.replace('occupation_style: 陶器修复', 'occupation_style: 玻璃匠');
      assert.notEqual(edited, published);
      fs.writeFileSync(profile, edited);
      const after = await inspect();
      assert.ok(!after.includes('陶器修复'), 'Injected a stale occupation');
      assert.equal(after.includes('玻璃匠'), timeline);
      assert.equal(fs.readFileSync(profile, 'utf8'), edited);
      fs.writeFileSync(profile, 'invalid profile');
      assert.ok(!(await inspect()).includes('陶器修复'));
      fs.unlinkSync(profile);
      assert.ok(!(await inspect()).includes('陶器修复'));
      assert.ok(!fs.existsSync(profile));
      fs.writeFileSync(profile, published);
      return revision;
    };
  }
  return { initialize, auxiliary, stats };
}
