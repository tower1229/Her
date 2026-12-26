import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { appendTraceLog } from './trace_log';

describe('trace_log v3', () => {
  it('appends JSONL records when path is configured and no-ops when omitted', () => {
    expect(appendTraceLog({ event: 'noop' }, undefined)).toBe(false);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-trace-'));
    try {
      const logPath = path.join(dir, 'trace.jsonl');
      expect(appendTraceLog({ trace_id: 't1', outcome: 'ok' }, logPath)).toBe(true);
      const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines.join('\n')).trace_id).toBe('t1');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
