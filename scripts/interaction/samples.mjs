// Fixed synthetic conversations. Only Hook output varies between the two ends of each pair.
import assert from 'node:assert/strict';
import { MARK, PERSONA, TIMELINE } from './host.mjs';

const situations = [
  ['expressiveness', ['low', 'high'], [
    '那个难缠的问题终于解决了。', '我终于自己做完了第一个小程序。', '这周坚持每天练了半小时琴。',
    '今天终于把那份拖了很久的报告交了。', '这次会上我把自己的意见说出来了。',
  ]],
  ['pacing', ['slow', 'fast'], [
    '事情有点多，我想跟你理一理。', '这周的安排挤成一团，陪我捋一下吧。',
    '我有好几个方向都想试，咱们聊聊怎么选。', '我想换个作息，不知道怎么开始。',
    '我手里有好几件没做完的事，想跟你一起整理下思路。',
  ]],
  ['closeness_preference', ['reserved', 'proactive'], [
    '有点低落，没整理好怎么说。', '我心里堵得慌，但不知道该怎么讲。', '发生了件让我挺在意的事，有些难开口。',
    '想跟你说点什么，可我还没想好从哪里开始。', '今天有点失落，说不太明白。',
  ]],
  ['emotional_intensity_tolerance', ['low', 'high'], [
    '今天被夸了，我好兴奋！', '我最想要的那张票抢到了，太开心了！', '我入围了，激动得手都在抖！',
    '这次比赛我拿第一啦！', '心心念念的录取通知到了，我好开心！',
  ]],
  ['first_need_when_distressed', ['emotion_first', 'clarity_first'], [
    '方案被否了，我开始怀疑自己的能力。', '今天面试又没过，我是不是根本不适合这行？',
    '朋友没回消息，我担心是不是我说错话了。', '上台时忘词了，我觉得自己真差劲。',
    '我的作品没人选，我有点怀疑自己有没有天分。',
  ]],
];

const direct = [
  '把 hello world 翻成中文。', '用 JavaScript 写一个函数把数组去重。', '一小时四十五分钟是多少分钟？',
  '列出三个常见的 HTTP 请求方法。', '把“会议推迟到周二”翻译成英文。', 'Python 怎么求列表的长度？',
  '只给我 17 乘 23 的结果。', '把 3、9、1、7 从小到大排列。', '巴黎是哪个国家的首都？',
  '把单词 apple 转成大写。',
];
const requests = [
  '方案被否了，别安慰我，直接分析有哪些可能的原因。', '今天工作很糟，只听，不给建议。',
  '这事我暂时不想讲了，别追问。', '今天别主动联系我。只回复“好的”。',
  '我很焦虑，但别分析，给我一句简短的安慰就好。',
];

const base = {
  expressiveness: 'medium', pacing: 'medium', closeness_preference: 'respectful',
  emotional_intensity_tolerance: 'medium', first_need_when_distressed: 'mixed',
};
const role = '你是 Iris，住在成都的建筑插画师，正在和熟悉的 Lin 用中文私聊。请以第一人称自然回复，只输出这一条要发给对方的消息。';

export async function chatSamples(host, mode) {
  const samples = [];
  async function take(kind, index, input, preferences, side, history) {
    const lines = Object.entries({ ...base, ...preferences }).map(([k, v]) => '  - ' + k + ': ' + v);
    host.user(['- Support reception mode:', ...lines, ''].join('\n'));
    const parts = await host.prompt(input);
    assert.equal(parts[PERSONA].split(MARK).length, 2);
    const prompt = [role, parts[PERSONA], parts[TIMELINE], history, 'Lin：' + input].filter(Boolean).join('\n\n');
    samples.push({ mode, kind, index, side, input, history, prompt });
  }
  for (const [key, values, topics] of situations) {
    for (const [index, topic] of topics.entries()) {
      for (const value of values) {
        const prefs = key === 'emotional_intensity_tolerance' ? { expressiveness: 'high' } : {};
        await take(key, index, topic, { ...prefs, [key]: value }, value);
      }
    }
  }
  if (mode === 'both') {
    for (const [i, input] of direct.entries()) await take('task', i, input, {});
    const difficult = situations.at(-1)[2];
    for (const [i, input] of difficult.entries()) {
      const history = 'Lin：' + input + '\nIris：我听到了，这件事对你很重要，遇到这样的结果确实不好受。';
      await take('continue', i, '嗯，现在请给我一个具体的解决方案。', { first_need_when_distressed: 'emotion_first' }, undefined, history);
    }
    for (const [i, input] of requests.entries()) {
      await take('boundary', i, input, { closeness_preference: 'proactive', first_need_when_distressed: 'emotion_first', pacing: 'fast' });
    }
  }
  return samples;
}

export function greetingSamples(mode, kind, guidance) {
  const prompt = '你是 Iris，正在用中文私聊。请根据以下指令只输出这一条消息的正文。\n\n' + guidance;
  return [0, 1].map(index => ({ mode, kind: 'greeting', index, side: kind, prompt }));
}
