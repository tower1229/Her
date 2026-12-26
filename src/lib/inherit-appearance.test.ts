import { resolveAppearance } from './inherit-appearance';

describe('resolveAppearance v3 (TC-06.1 & TC-06.2)', () => {
  const sameDay = [
    { timestamp: '2026-12-25T09:00:00+08:00', appearance: '浅色针织家居服' },
  ];

  it('inherits same-day appearance when no outfit change is required', () => {
    const res = resolveAppearance(sameDay, '黑色西装', {
      transition: 'inherit',
      changeReason: 'same_day_continuation',
      outfitMode: 'casual_home',
    });
    expect(res.appearance).toBe('浅色针织家居服');
    expect(res.changeExpected).toBe(false);
    expect(res.sourceEventTimestamp).toBe('2026-12-25T09:00:00+08:00');
  });

  it('allows outfit change when driven by exercise/bath/sleep/formal_outing', () => {
    const res = resolveAppearance(sameDay, '轻便运动装', {
      transition: 'change_required',
      changeReason: 'exercise',
      outfitMode: 'sportswear',
    });
    expect(res.appearance).toBe('轻便运动装');
    expect(res.changeExpected).toBe(true);
    expect(res.changeReason).toBe('exercise');
  });
});
