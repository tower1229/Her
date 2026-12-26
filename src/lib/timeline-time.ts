import { formatDate, formatTime, parseTimestampParts } from './time-utils';

export function hostTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function isValidTimezone(zone: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}

function civilAt(ms: number, formatter: Intl.DateTimeFormat): string {
  const parts = formatter.formatToParts(ms);
  const get = (key: string) => parts.find(p => p.type === key)?.value ?? '';
  return `${get('year').padStart(4, '0')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}`;
}

export function timestampMillis(value: string, legacyTimezone?: string): number {
  const p = parseTimestampParts(value);
  if (!p) return NaN;
  const civil = `${formatDate(p)}T${formatTime(p)}`;
  const milliseconds = p.millisecond ?? 0;
  if (p.offset) return Date.parse(`${civil}${p.offset}`) + milliseconds;
  legacyTimezone ??= hostTimezone();
  const naive = Date.parse(`${civil}Z`);
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: legacyTimezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  } catch {
    return NaN;
  }
  // Sample both sides of transitions; validate candidates against the requested civil time.
  // Multiple matches (fold) and zero matches (gap) are deliberately rejected.
  const offsets = new Set<number>();
  for (let h = -36; h <= 36; h += 6) {
    const sample = naive + h * 3_600_000;
    offsets.add(Date.parse(`${civilAt(sample, formatter)}Z`) - sample);
  }
  const candidates = [...offsets].map(o => naive - o).filter(t => civilAt(t, formatter) === civil);
  const [instant] = candidates;
  return candidates.length === 1 && instant !== undefined ? instant + milliseconds : NaN;
}
