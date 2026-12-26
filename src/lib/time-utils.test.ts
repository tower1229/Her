import { addMinutesToTimestampString } from './time-utils';

describe('addMinutesToTimestampString', () => {
  it('adds minutes across day boundaries with fixed offset', () => {
    expect(addMinutesToTimestampString('2026-04-01T13:46:42+08:00', 2880)).toBe('2026-04-03T13:46:42+08:00');
  });

  it('preserves milliseconds and rejects invalid or overflowing durations', () => {
    const timestamp = '2026-04-01T05:00:00.625Z';
    expect(addMinutesToTimestampString(timestamp, 2)).toBe('2026-04-01T05:02:00.625Z');
    expect(addMinutesToTimestampString(timestamp, Infinity)).toBeNull();
    expect(addMinutesToTimestampString(timestamp, Number.MAX_SAFE_INTEGER)).toBeNull();
  });

  it('handles Zulu offset', () => {
    expect(addMinutesToTimestampString('2026-04-01T05:00:00Z', 90)).toBe('2026-04-01T06:30:00Z');
  });
});
