import { hostTimezone, isValidTimezone, timestampMillis } from './timeline-time';

describe('timeline-time v3', () => {
  it('parses offset-aware ISO timestamps consistently across timezones', () => {
    const utc = timestampMillis('2026-12-25T01:00:00+00:00');
    const shanghai = timestampMillis('2026-12-25T09:00:00+08:00');
    expect(utc).toBe(shanghai);
  });

  it('preserves fractional seconds and rejects impossible or ambiguous civil time', () => {
    const instant = '2026-12-25T01:00:00.456Z';
    expect(timestampMillis(instant)).toBe(Date.parse(instant));
    expect(timestampMillis('2026-12-25T09:00:00.456', 'Asia/Shanghai')).toBe(Date.parse(instant));
    expect(timestampMillis('2026-02-30T01:00:00+08:00')).toBeNaN();
    expect(timestampMillis('2026-03-08T02:30:00', 'America/New_York')).toBeNaN();
    expect(timestampMillis('2026-11-01T01:30:00', 'America/New_York')).toBeNaN();
  });

  it('validates IANA timezones', () => {
    expect(isValidTimezone('Asia/Shanghai')).toBe(true);
    expect(isValidTimezone('UTC')).toBe(true);
    expect(isValidTimezone('Invalid/Zone_XYZ')).toBe(false);
    expect(typeof hostTimezone()).toBe('string');
  });
});
