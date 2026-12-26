import { getHoliday } from './holidays';
import { GENERATED_HOLIDAYS } from './holidays.generated';

describe('getHoliday', () => {
  it('finds observed holidays across adjacent year buckets and keeps countries separate', () => {
    const key = '2099-US';
    const next = '2100-US';
    try {
      GENERATED_HOLIDAYS[key] = [];
      GENERATED_HOLIDAYS[next] = [{ date: '2099-12-31', name: 'New Year observed' }];
      expect(getHoliday('2099-12-31', 'US')).toBe('New Year observed');
      expect(getHoliday('2099-12-31', 'CN')).toBeNull();
    } finally {
      delete GENERATED_HOLIDAYS[key];
      delete GENERATED_HOLIDAYS[next];
    }
  });

  it('resolves an entry from generated data', () => {
    const [key, entries] = Object.entries(GENERATED_HOLIDAYS).find(([, value]) => value.length > 0) || [];
    expect(key).toBeTruthy();
    expect(entries).toBeTruthy();
    if (!key || !entries) throw new Error('generated holidays unexpectedly empty');
    const [year, countryCode] = key.split('-');
    const sample = entries[0];

    if (!sample) throw new Error('Expected a generated holiday');
    expect(getHoliday(sample.date, countryCode as 'CN' | 'US')).toBe(sample.name);
    expect(getHoliday(`${Number(year) + 99}-01-01`, countryCode as 'CN' | 'US')).toBeNull();
  });
});
