import { buildWorldRhythmSlot, validateGeneratedWorldRhythm } from './world_rhythm';

describe('world_rhythm v3 (TC-03)', () => {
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
