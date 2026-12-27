import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { verifyJob } from '../../scripts/proactive-target.cjs';
import { buildContactFingerprint, configuredOwnerFingerprint } from '../engagement/contact_scope';

interface HeartbeatRoute {
  agentId?: string;
  jobId?: string;
  memoryAudience?: { kind: string; agentId?: string };
  assertMemoryAudienceCurrent?: () => void;
  sessionKey?: string;
  chatId?: string;
  senderId?: string;
  accountId?: string;
  channel?: string;
  channelId?: string;
  trigger?: string;
  inputProvenance?: unknown;
  turnTainted?: boolean | 'unknown';
  hookInvocation?: { signal?: AbortSignal; cacheOnly?: boolean };
  sandboxed?: boolean;
  readOnly?: boolean;
  channelContext?: { chat?: { id?: string; type?: string } };
}

// The receipt-owned heartbeat hook in 2026.12.21 omits delivery. Resolve the
// host's public CLI export, never an executable relative to a workspace or PATH.
async function readJob(id: string, workspaceDir: string, signal?: AbortSignal) {
  const launcher = process.argv[1];
  if (!launcher || !path.isAbsolute(launcher)) throw new Error('Unknown host launcher');
  const cli = realpathSync.native(createRequire(launcher).resolve('openclaw/cli-entry'));
  const relative = path.relative(realpathSync.native(workspaceDir), cli);
  if (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep)) {
    throw new Error('Refusing workspace CLI');
  }
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'automations', 'get', id, '--json'], {
    cwd: path.dirname(cli), encoding: 'utf8', shell: false, windowsHide: true,
    timeout: 15_000, maxBuffer: 512 * 1024, signal,
  });
  return JSON.parse(stdout) as Parameters<typeof verifyJob>[0];
}

export async function verifyHeartbeatRoute(
  agentId: string, workspaceDir: string, event: HeartbeatRoute, ctx: HeartbeatRoute,
  owners?: readonly (string | number)[],
): Promise<string | undefined> {
  const session = ctx.sessionKey;
  const chat = ctx.channelContext?.chat;
  if (ctx.trigger !== 'heartbeat' || ctx.turnTainted || ctx.inputProvenance || ctx.sandboxed || ctx.readOnly ||
      ctx.hookInvocation?.cacheOnly || ctx.hookInvocation?.signal?.aborted || !session ||
      event.sessionKey !== session || event.agentId !== agentId || ctx.agentId !== agentId ||
      !session.startsWith('agent:' + agentId + ':') || /:(group|channel|thread|topic|subagent)(:|$)/i.test(session) ||
      (chat?.type && chat.type !== 'private' && chat.type !== 'direct') || (chat?.id && chat.id !== ctx.chatId)) return;

  const id = /^agent:[\w-]+:cron:([A-Za-z0-9][\w.-]{0,127}):run:[\w.-]+$/.exec(session)?.[1];
  if ((!id && session !== 'agent:' + agentId + ':main') || (ctx.jobId && ctx.jobId !== id)) return;
  if (ctx.memoryAudience !== undefined) {
    if (ctx.memoryAudience.kind !== 'owner-private' || ctx.memoryAudience.agentId !== agentId ||
        typeof ctx.assertMemoryAudienceCurrent !== 'function') return;
    ctx.assertMemoryAudienceCurrent();
  }
  const owner = configuredOwnerFingerprint(owners);
  // Explicit direct delivery must also match the retained primary fingerprint
  // before reading preferences and again inside the reservation transaction.
  if (ctx.chatId !== undefined) {
    const channelId = ctx.channel || ctx.channelId;
    if (!ctx.chatId.trim() || !channelId || /^(?:group:|channel:|topic:|thread:|-)|@g\.us$/i.test(ctx.chatId) ||
        (ctx.senderId && ctx.senderId !== ctx.chatId) ||
        (ctx.channel && ctx.channelId && ctx.channel !== ctx.channelId)) return;
    const fingerprint = buildContactFingerprint({ from: ctx.chatId }, { channelId, accountId: ctx.accountId });
    if (!fingerprint || (owners?.length && owner !== fingerprint)) return;
    return fingerprint;
  }
  // A job targeting "owner" does not prove that the first inbound was theirs.
  if (!owner || !id || ctx.senderId || ctx.channel || ctx.channelId || ctx.accountId) return;
  const job = await readJob(id, workspaceDir, ctx.hookInvocation?.signal);
  verifyJob(job, agentId, id);
  return job.enabled === true ? owner : undefined;
}
