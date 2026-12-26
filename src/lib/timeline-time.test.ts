import { hostTimezone, isValidTimezone, timestampMillis } from './timeline-time';

describe('timeline-time v3', () => {
  it('parses offset-aware ISO timestamps consistently across timezones', () => {
    const utc = timestampMillis('2026-12-25T01:00:00+00:00');
    const shanghai = timestampMillis('2026-12-25T09:00:00+08:00');
    expect(utc).toBe(shanghai);
  });

  it('validates IANA timezones', () => {
    expect(isValidTimezone('Asia/Shanghai')).toBe(true);
    expect(isValidTimezone('UTC')).toBe(true);
    expect(isValidTimezone('Invalid/Zone_XYZ')).toBe(false);
    expect(typeof hostTimezone()).toBe('string');
  });
});
