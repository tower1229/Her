import { buildWorldRhythmSlot, validateGeneratedWorldRhythm } from './world_rhythm';

describe('world_rhythm v3 (TC-03)', () => {
  it.each([
    [31, 'winter', 'dark'], [-33, 'summer', 'daylight'],
  ] as const)('uses verified latitude %s for the same seasonal clock reading', (latitude, season, light) => {
    const slot = buildWorldRhythmSlot('2026-12-30T05:30:00+08:00', undefined, 'Asia/Shanghai', latitude);
    expect(slot).toMatchObject({ season, time_of_day: 'morning', daylight_phase: light });
  });

  it.each([
    ['04:59', 'late_night', 'sleep'], ['05:00', 'early_morning', 'breakfast'],
    ['09:00', 'morning_work', 'work_or_study'], ['12:00', 'midday', 'lunch'],
    ['14:00', 'afternoon', 'exercise'], ['17:00', 'dinner_window', 'dinner'],
    ['20:00', 'evening', 'leisure'], ['23:00', 'late_evening', 'rest'],
  ])('assigns %s to %s without duplicating weekend suggestions', (time, band, mode) => {
    const slot = buildWorldRhythmSlot('2026-10-17T' + time + ':00+08:00');
    expect(slot?.time_band).toBe(band);
    expect(slot?.season).toBe('autumn');
    expect(slot?.encouraged_modes).toContain(mode);
    expect(slot?.encouraged_modes).toContain('social');
    expect(slot?.encouraged_modes).toEqual([...new Set(slot?.encouraged_modes)]);
  });

  it.each([
    ['咖啡馆', '看书'], ['Coffee shop', 'reading a book'],
  ])('does not infer breakfast from an afternoon venue %s', (location, action) => {
    const draft = { location, action, timestamp: '2026-03-12T16:00:00+08:00' };
    const result = validateGeneratedWorldRhythm(draft);
    expect(result.ok).toBe(true);
    expect(result.matched_modes).toContain('leisure');
    expect(validateGeneratedWorldRhythm({ ...draft, action: '正在吃早餐' }).ok).toBe(false);
    expect(validateGeneratedWorldRhythm({ ...draft, action: 'having breakfast' }).ok).toBe(false);
  });

  it.each(['2026-02-30T12:00:00Z', '2026-02-28T24:07:00Z', '2026-02-28T12:61:00+08:00'])(
    'does not invent a valid world slot for %s', timestamp => {
      expect(buildWorldRhythmSlot(timestamp)).toBeNull();
    },
  );

  it('uses the activity type before ambiguous descriptive text', () => {
    const timestamp = '2026-03-12T12:00:00+08:00';
    expect(buildWorldRhythmSlot(timestamp)?.season).toBe('spring');
    expect(validateGeneratedWorldRhythm({ timestamp, action: '睡前', activityMode: 'bath' }))
      .toMatchObject({ ok: true, matched_modes: ['rest', 'domestic'] });
    expect(validateGeneratedWorldRhythm({ timestamp, action: '读书', activityMode: 'transition' }).matched_modes)
      .toEqual(['commute']);
    expect(validateGeneratedWorldRhythm({ timestamp, activityMode: 'shopping' }).matched_modes)
      .toEqual(['errands', 'social']);
  });

  it('identifies late_night, weekend, workday, and southern-hemisphere season flip', () => {
    const lateNight = buildWorldRhythmSlot('2026-12-25T02:00:00+08:00');
    expect(lateNight?.time_band).toBe('late_night');

    const northJuly = buildWorldRhythmSlot('2026-07-15T14:00:00+08:00');
    const southJuly = buildWorldRhythmSlot('2026-07-15T14:00:00+10:00');
    expect(northJuly?.season).toBe('summer');
    expect(southJuly?.season).toBe('winter');

    const weekend = buildWorldRhythmSlot('2026-12-26T15:00:00+08:00');
    expect(weekend?.day_kind).toBe('weekend');
  });

  it('supports split windows and rejects malformed clock ranges without throwing', () => {
    const draft = { timestamp: '2026-12-25T08:10:00Z', activityMode: 'exercise' as const };
    const exercise = { ranges: [{ start: '18:00', end: '19:00' }, { start: '07:00', end: '08:30' }] };
    expect(validateGeneratedWorldRhythm(draft, { exercise }).ok).toBe(true);
    expect(validateGeneratedWorldRhythm(draft, { exercise: { start: 'oops', end: '10:99' } }).ok).toBe(false);
  });

  it('rejects lunch at 03:00 and allows custom night-owl world_rhythm_constraints', () => {
    const badLunch = validateGeneratedWorldRhythm({
      timestamp: '2026-12-25T03:00:00+08:00',
      location: '餐厅',
      action: '吃午饭',
    });
    expect(badLunch.ok).toBe(false);

    const defaultNightWork = validateGeneratedWorldRhythm({
      timestamp: '2026-12-25T04:00:00+08:00',
      location: '书房',
      action: '写代码',
      activityMode: 'work_or_study',
    });
    expect(defaultNightWork.ok).toBe(false);

    const nightOwlWork = validateGeneratedWorldRhythm(
      {
        timestamp: '2026-12-25T04:00:00+08:00',
        location: '书房',
        action: '写代码',
        activityMode: 'work_or_study',
      },
      { work_or_study: { start: '14:00', end: '06:00' } },
    );
    expect(nightOwlWork.ok).toBe(true);

    // Late-night exercise and shopping/errands are blocked by default (TC-03.1)
    expect(validateGeneratedWorldRhythm({
      timestamp: '2026-12-25T02:00:00+08:00',
      location: '健身房',
      action: '跑步健身',
      activityMode: 'exercise',
    }).ok).toBe(false);
    expect(validateGeneratedWorldRhythm({
      timestamp: '2026-12-25T02:30:00+08:00',
      location: '商场',
      action: '逛街买东西',
      activityMode: 'shopping',
    }).ok).toBe(false);

    // Custom persona constraints can override default exercise window
    expect(validateGeneratedWorldRhythm(
      {
        timestamp: '2026-12-25T02:00:00+08:00',
        location: '24小时健身房',
        action: '夜跑',
        activityMode: 'exercise',
      },
      { exercise: { start: '00:00', end: '23:59' } },
    ).ok).toBe(true);
  });
});
