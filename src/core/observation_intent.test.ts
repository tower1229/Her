import { isCurrentStateQuery, observationIntent } from './observation_intent';

describe('admission of a request about the present', () => {
  it.each(['你在干嘛？', '你正在干什么呢？', '你现在在干啥', '你在忙些什么？', '穿的什么衣服呀', '你这会儿在哪里',
    '你现在穿什么？', 'What are you wearing right now?', 'What are you up to?'])(
    'recognizes the same current question for prompts and resolution: %s', text => {
      expect(isCurrentStateQuery(text)).toBe(true);
      expect(observationIntent(text)).toMatchObject({ current: true, photoNow: false });
    });
  it.each(['发张自拍', '现在再拍张自拍', '发张你现在的照片', '给我来张自拍吧', '拍张照片给我看看', '来张你的近照',
    '拍照给我看看', '想看看你现在的样子', 'send me a selfie'])(
    'allows the camera to verify a current request: %s', text => {
      expect(observationIntent(text)).toMatchObject({ photoNow: true, current: false });
    });
  it('recognizes a single combined request', () => {
    expect(observationIntent('你在干嘛，拍来看看')).toMatchObject({ current: true, photoNow: true });
  });
  it('keeps a historical close-up separate from current journey progress', () => {
    expect(observationIntent('把之前试穿橘色风衣的镜拍拉近一点。')).toMatchObject({
      readOnly: true, picture: true, current: false, photoNow: false,
    });
    expect(observationIntent('拍张现在的。').photoNow).toBe(true);
  });
  it.each(['自拍真好看', '我拍张自拍发你', '上一张拍宽一点', '刚才的自拍再来一张', '如果你在家，发张自拍',
    '发张昨天的自拍', '对镜自拍', '不要发自拍', '这张自拍好看', '你会自拍吗', '翻译，发张自拍', '我现在在干嘛',
    '你在哪家公司工作？', '我刚才问你，你在干嘛？', '给我看看你的代码', '你发的自拍很好看', '别发照片',
    '你自拍发给谁？', '我来拍张照片给你看看', 'show me your work', 'my selfie'])(
    'does not authorize generation: %s', text => {
      expect(observationIntent(text)).toMatchObject({ photoNow: false, current: false });
    });
});
