import { calendar } from './world_rhythm';
import { resolveCity } from '../geography';

it('provides a verified local calendar without deciding an activity or light', () => {
  const now = new Date('2026-12-31T17:16:00Z');
  const shanghai = calendar(now, resolveCity({ city: '上海' }));
  expect(shanghai.now).toContain('2027-01-01T01:16:00');
  expect(shanghai).not.toHaveProperty('encouraged_modes');
  expect(shanghai).not.toHaveProperty('daylight_phase');
  expect(calendar(now)).not.toHaveProperty('holiday');
});
