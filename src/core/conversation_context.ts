export function extractMessageText(msg: unknown): string {
  if (!msg) return '';
  if (typeof msg === 'string') return msg.trim();
  if (typeof msg !== 'object') return '';
  const rec = msg as Record<string, unknown>;
  if (typeof rec.text === 'string') return rec.text.trim();
  if (typeof rec.content === 'string') return rec.content.trim();
  if (Array.isArray(rec.content)) {
    return rec.content.map(extractMessageText).filter(Boolean).join('\n').trim();
  }
  return '';
}

export function messageRole(msg: unknown): string {
  if (!msg || typeof msg !== 'object') return '';
  const role = (msg as { role?: unknown }).role;
  return typeof role === 'string' ? role : '';
}

export interface ConversationStickinessContext {
  is_recently_active: boolean;
  minutes_since_last_turn: number | null;
  stickiness_window_minutes: number;
  should_prefer_continuity: boolean;
}

function extractTimestampMs(message: unknown): number | null {
  if (!message || typeof message !== 'object') return null;
  const record = message as Record<string, unknown>;
  for (const key of ['timestamp', 'createdAt', 'created_at', 'ts']) {
    const val = record[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val > 1e12 ? val : val * 1000;
    }
    if (typeof val === 'string') {
      const parsed = Date.parse(val);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

export function buildConversationStickinessFromMessages(
  messages: readonly unknown[],
  nowIso: string,
  stickinessWindowMinutes = 10,
): ConversationStickinessContext {
  const nowMs = Date.parse(nowIso);
  if (!Array.isArray(messages) || messages.length === 0 || Number.isNaN(nowMs)) {
    return {
      is_recently_active: false,
      minutes_since_last_turn: null,
      stickiness_window_minutes: stickinessWindowMinutes,
      should_prefer_continuity: false,
    };
  }

  let latestMs: number | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const ts = extractTimestampMs(messages[i]);
    if (ts !== null && ts <= nowMs) {
      latestMs = ts;
      break;
    }
  }

  if (latestMs === null) {
    return {
      is_recently_active: false,
      minutes_since_last_turn: null,
      stickiness_window_minutes: stickinessWindowMinutes,
      should_prefer_continuity: false,
    };
  }

  const minutesSince = Math.max(0, Math.round((nowMs - latestMs) / 60_000));
  const isRecent = minutesSince <= stickinessWindowMinutes;
  return {
    is_recently_active: isRecent,
    minutes_since_last_turn: minutesSince,
    stickiness_window_minutes: stickinessWindowMinutes,
    should_prefer_continuity: isRecent,
  };
}
