// Test process only. Keep transport timeouts, host scheduling and signatures on
// real time. Only the two actual reads of Her's wall clock see the fixture time.
import fs from 'node:fs';
import path from 'node:path';
const timeFile = process.env.HER_TEST_CLOCK;
if (!timeFile || path.dirname(timeFile) !== process.env.OPENCLAW_HOME) throw new Error('Isolated clock required');
const Clock = globalThis.Date;
globalThis.Date = new Proxy(Clock, {
  construct(target, args, newTarget) {
    if (!args.length && /[\\/]runtime[\\/](timeline_scope|persona_lifecycle_hook)\.[jt]s:/.test(new Error().stack)) {
      const now = Clock.parse(fs.readFileSync(timeFile, 'utf8'));
      if (!Number.isFinite(now)) throw new Error('Bad fixture time');
      return new Clock(now);
    }
    return Reflect.construct(target, args, newTarget);
  },
});
