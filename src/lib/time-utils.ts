export interface TimestampParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond?: number;
  offset?: string;
}

const TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,3}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/;

export function parseTimestampParts(timestamp: string): TimestampParts | null {
  if (typeof timestamp !== 'string') return null;
  const value = timestamp.trim();
  const match = value.match(TIMESTAMP_RE);
  if (!match) return null;
  // Date.parse normalizes February 30 into March. A timeline must retain the requested day.
  const day = value.slice(0, 10);
  const date = new Date(day);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return null;

  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6]),
    ...(match[7] ? { millisecond: Number(match[7].padEnd(3, '0')) } : {}),
    offset: match[8],
  };
}

export function parseClockToMinutes(raw?: string): number | null {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours === 24 && minutes === 0) return 1_440;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function formatDate(parts: TimestampParts): string {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

export function formatTime(parts: TimestampParts): string {
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}:${String(parts.second).padStart(2, '0')}`;
}

function formatTimestamp(parts: TimestampParts, includeOffset = true): string {
  const fraction = parts.millisecond === undefined ? '' : '.' + String(parts.millisecond).padStart(3, '0');
  const base = `${formatDate(parts)}T${formatTime(parts)}${fraction}`;
  return includeOffset && parts.offset ? `${base}${parts.offset}` : base;
}

/** Convert an instant to civil time fields for a fixed numeric offset (e.g. +08:00) or UTC when offset omitted. */
function toPartsAtInstant(d: Date, offset?: string): TimestampParts {
  if (!offset || offset === 'Z') {
    const base = {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
    };
    return offset === 'Z' ? { ...base, offset: 'Z' } : base;
  }
  const m = offset.match(/^([+-])(\d{2}):(\d{2})$/);
  if (!m) {
    return toPartsAtInstant(d, undefined);
  }
  const sign = m[1] === '+' ? 1 : -1;
  const offsetMin = sign * (Number(m[2]) * 60 + Number(m[3]));
  const shifted = new Date(d.getTime() + offsetMin * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    offset,
  };
}

/**
 * Add minutes to a canonical timeline timestamp.
 * Uses the offset embedded in the string (e.g. +08:00 or Z) as a fixed numeric offset, not an IANA timezone
 * (no DST rules). Returns null if the input is not parseable.
 */
export function addMinutesToTimestampString(timestamp: string, deltaMinutes: number): string | null {
  const parts = parseTimestampParts(timestamp);
  if (!parts) return null;
  const normOffset = parts.offset && parts.offset !== 'Z' ? parts.offset : undefined;
  const iso =
    normOffset != null
      ? `${formatDate(parts)}T${formatTime(parts)}${normOffset}`
      : `${formatDate(parts)}T${formatTime(parts)}Z`;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime()) || !Number.isFinite(deltaMinutes)) return null;
  if (!Number.isFinite(d.setTime(d.getTime() + deltaMinutes * 60_000))) return null;
  const out = toPartsAtInstant(d, parts.offset === 'Z' ? 'Z' : normOffset);
  if (parts.millisecond !== undefined) out.millisecond = parts.millisecond;
  return formatTimestamp(out, true);
}

export function dayOfWeek(parts: TimestampParts): number {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

export function formatTimestampInTimeZone(
  date: Date,
  preferredTimeZone?: string,
): { now: string; timezone: string } {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const hostTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const candidateTz = (preferredTimeZone || '').trim() || hostTz;

  const formatForTz = (tz: string): { now: string; timezone: string } | null => {
    try {
      const dtf = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
      const parts = dtf.formatToParts(date);
      const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
      const year = Number(get('year'));
      const month = Number(get('month'));
      const day = Number(get('day'));
      const hour = Number(get('hour'));
      const minute = Number(get('minute'));
      const second = Number(get('second'));
      if (![year, month, day, hour, minute, second].every(Number.isFinite)) return null;

      // Compute exact UTC offset in minutes by comparing local wall-clock treated as UTC against date.getTime()
      const wallAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
      const offsetMinutes = Math.round((wallAsUtcMs - date.getTime()) / 60_000);
      const sign = offsetMinutes >= 0 ? '+' : '-';
      const abs = Math.abs(offsetMinutes);
      const offsetStr = `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
      return {
        now: formatTimestamp({
          year, month, day, hour, minute, second,
          millisecond: date.getUTCMilliseconds() || undefined, offset: offsetStr,
        }),
        timezone: tz,
      };
    } catch {
      return null;
    }
  };

  return formatForTz(candidateTz) ?? formatForTz(hostTz) ?? {
    now: date.toISOString().replace(/(?:\.000)?Z$/, '+00:00'),
    timezone: 'UTC',
  };
}
