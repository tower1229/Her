import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildContactFingerprint, configuredOwnerFingerprint } from '../engagement/contact_scope';
import { verifyHeartbeatRoute } from './heartbeat_route';

describe('H0 receipt-owned automation scope', () => {
  const event = { agentId: 'main', sessionKey: 'agent:main:cron:job-1:run:r1' };
  const ctx = { ...event, trigger: 'heartbeat' };
  const owner = ['account:telegram:primary:ann'];
  const target = {
    id: 'job-1', agentId: 'main', enabled: true, payload: { kind: 'agentTurn' },
    delivery: { mode: 'announce', target: 'owner' },
  };

  it('rejects unqualified owner identities, wildcard grants and ambiguous routes', async () => {
    for (const entries of [undefined, [], ['ann'], ['*'], ['telegram:*'], ['ann', 'bob'], ['account:telegram:*:ann']]) {
      expect(configuredOwnerFingerprint(entries)).toBeUndefined();
      expect(await verifyHeartbeatRoute('main', '/ws', event, ctx, entries)).toBeUndefined();
    }
    const direct = { ...ctx, chatId: 'ann', channelId: 'telegram', accountId: 'primary' };
    const expected = await verifyHeartbeatRoute('main', '/ws', event, direct, owner);
    expect(expected).toBe(buildContactFingerprint({ from: 'telegram:ann' }, direct));
    expect(expected).toBeTruthy();
    for (const extra of [
      { channelId: 'discord' }, { accountId: 'other' }, { chatId: 'bob' }, { chatId: 'group:ann' },
      { channelContext: { chat: { type: 'group' } } }, { senderId: 'bob' }, { trigger: 'user' },
      { hookInvocation: { cacheOnly: true } }, { readOnly: true }, { sandboxed: true }, { jobId: 'wrong' },
      { memoryAudience: { kind: 'shared' } }, { memoryAudience: { kind: 'owner-private', agentId: 'other' } },
    ]) {
      expect(await verifyHeartbeatRoute('main', '/ws', event, { ...direct, ...extra }, owner)).toBeUndefined();
    }
    expect(configuredOwnerFingerprint(['telegram:ann'])).toBe(
      buildContactFingerprint({ from: 'ann' }, { channelId: 'telegram' }),
    );
    expect(configuredOwnerFingerprint(['telegram:ann'])).not.toBe(expected);
  });

  it('looks up only the matching owner job via a synthetic public CLI and refuses changed delivery', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'her-owner-job-')));
    const host = path.join(root, 'host');
    const workspace = path.join(root, 'workspace');
    const original = process.argv;
    try {
      fs.mkdirSync(host);
      fs.mkdirSync(workspace);
      const entry = path.join(host, 'openclaw.mjs');
      fs.writeFileSync(path.join(host, 'package.json'), JSON.stringify({
        name: 'openclaw', exports: { './cli-entry': './openclaw.mjs' },
      }));
      fs.writeFileSync(entry, [
        "import fs from 'node:fs';",
        "import assert from 'node:assert/strict';",
        "assert.deepEqual(process.argv.slice(2), ['automations', 'get', 'job-1', '--json']);",
        "fs.appendFileSync('calls', 'get\\n');",
        "process.stdout.write(fs.readFileSync('job.json'));",
      ].join('\n'));
      process.argv = [process.execPath, entry];
      expect(createRequire(entry).resolve('openclaw/cli-entry')).toBe(entry);
      const write = (job: unknown) => fs.writeFileSync(path.join(host, 'job.json'), JSON.stringify(job));
      const verify = () => verifyHeartbeatRoute('main', workspace, event, ctx, owner);
      const calls = path.join(host, 'calls');
      write(target);
      const bad = { ...event, sessionKey: 'agent:main:cron:--other:run:1' };
      expect(await verifyHeartbeatRoute('main', workspace, bad, { ...ctx, ...bad }, owner)).toBeUndefined();
      await expect(verifyHeartbeatRoute('main', host, event, ctx, owner)).rejects.toThrow('workspace CLI');
      expect(fs.existsSync(calls)).toBe(false);
      expect(await verify()).toBe(configuredOwnerFingerprint(owner));
      for (const override of [
        { target: 'other' }, { to: 'group' }, { channel: 'test' }, { directPolicy: 'block' },
        { accountId: 'other' }, { threadId: 123 }, { completionDestination: { mode: 'webhook' } },
      ]) {
        write({ ...target, delivery: { ...target.delivery, ...override } });
        await expect(verify()).rejects.toThrow('Expected owner DM delivery');
      }
      write({ ...target, enabled: false });
      expect(await verify()).toBeUndefined();
      write({ ...target, agentId: 'other' });
      await expect(verify()).rejects.toThrow('requested agent');
      expect(fs.readFileSync(calls, 'utf8').trim().split('\n')).toHaveLength(10);
    } finally {
      process.argv = original;
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
});
