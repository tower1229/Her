import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeHost } from '../testing/private_host';
import { normalizeWorkspace } from '../runtime/scene_provider_protocol';
import { timelineTransition } from '../tools/timeline_transition';
import { TimelineEventStore } from './timeline_event_store';
import { timelinePartitionId } from './keyed_store_adapter';

const partition = (dir: string) => timelinePartitionId('demo', dir) + ':';

async function withWorkspace(check: (app: ReturnType<typeof fakeHost>, alias: string, a: string, b: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'her-binding-'));
  const a = join(root, 'First');
  const b = join(root, 'Second');
  const alias = join(root, 'alias');
  try {
    mkdirSync(a);
    mkdirSync(b);
    symlinkSync(a, alias, 'junction');
    const app = fakeHost({}, alias);
    try { await check(app, alias, a, b); }
    finally { app.dispose(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

it('pins a v4 configured path with its event, epoch and ID index to one real workspace', () =>
  withWorkspace(async (app, alias, a, b) => {
    const key = partition(alias);
    const store = new TimelineEventStore(app.backend, key);
    const epoch = new Date(Date.now() - 120_000).toISOString();
    await app.backend.register(key + 'epoch_start_iso', epoch);
    const old = await timelineTransition({ baseRevision: 0, action: 'ORIGINAL' }, store,
      { operation: 'legacy', now: Date.now(), assertCurrent() {} });
    if (!old.ok) throw Error('Expected a valid v4 event');
    expect((await app.resolve()).details).toMatchObject({ baseRevision: 1, current: { activity: 'ORIGINAL' } });
    const aliasFree = fakeHost({}, a, app.backend);
    try {
      expect((await aliasFree.write(1, 'SECOND')).details.committedRevision).toBe(2);
      const history = await aliasFree.resolve({ kind: 'history', eventId: old.eventId, observedAt: old.timestamp });
      expect(history.details).toMatchObject({ code: 'present', consumption: { scene: { activity: 'ORIGINAL' } } });
    } finally { aliasFree.dispose(); }
    expect(await app.backend.lookup(key + 'epoch_start_iso')).toBe(epoch);
    expect(await app.backend.lookup(key + 'revision')).toBe(2);
    unlinkSync(alias);
    symlinkSync(b, alias, 'junction');
    expect((await app.resolve()).details).toMatchObject({ code: 'empty', baseRevision: 0 });
    expect((await app.write(0, 'INDEPENDENT')).details.committedRevision).toBe(1);
    expect(await app.backend.lookup(key + 'revision')).toBe(2);
    expect(app.warn).toHaveBeenCalled();
  }));

it('quarantines ambiguous historical partitions without scanning other workspaces', () =>
  withWorkspace(async (app, alias, a) => {
    const first = partition(alias) + 'revision';
    const other = partition(normalizeWorkspace(a)) + 'revision';
    await app.backend.register(first, 7);
    await app.backend.register(other, 11);
    expect((await app.resolve()).details.baseRevision).toBe(0);
    expect((await app.write()).details.committedRevision).toBe(1);
    expect(await app.backend.lookup(first)).toBe(7);
    expect(await app.backend.lookup(other)).toBe(11);
    expect(app.warn).toHaveBeenCalledWith(expect.stringContaining('isolated'));
  }));

it('drops queued writes when the agent is rebound and leaves the old workspace intact', () =>
  withWorkspace(async (app, alias, a, b) => {
    expect((await app.write()).details.ok).toBe(true);
    const pending = app.write(1, 'DO_NOT_SAVE');
    app.rebind(b);
    expect((await pending).details.ok).toBe(false);
    expect((await app.resolve()).details.ok).toBe(false);
    expect((await app.resolve({}, { workspaceDir: b })).details.baseRevision).toBe(0);
    app.rebind(a);
    expect((await app.resolve({}, { workspaceDir: alias })).details.baseRevision).toBe(1);
  }));
