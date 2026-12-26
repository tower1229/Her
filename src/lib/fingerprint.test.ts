import { computeFingerprint, halfHourTimelineBucket } from './fingerprint';

describe('fingerprint v3', () => {
  it('buckets timestamps into half-hour slots', () => {
    expect(halfHourTimelineBucket('2026-12-25T09:12:00+08:00')).toBe('09:00');
    expect(halfHourTimelineBucket('2026-12-25T09:45:00+08:00')).toBe('09:30');
  });

  it('produces identical fingerprints for same half-hour bucket and normalized text', () => {
    const a = computeFingerprint({ timestamp: '2026-12-25T14:05:00+08:00', location: '家中书房', action: '看小说！' });
    const b = computeFingerprint({ timestamp: '2026-12-25T14:25:00+08:00', location: '家中书房', action: '看小说' });
    expect(a).toBe(b);
  });
});
