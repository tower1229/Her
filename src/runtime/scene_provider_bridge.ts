import { randomUUID } from 'node:crypto';
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import type { Scene } from '../lib/types';
import type { TimelineEventStore } from '../storage/timeline_event_store';
import { visibleScene } from '../core/consumption_view';
import { activeAt, observedAt } from '../storage/timeline_event_store';
import { PUBLISHED_SCENES, type PublishedSceneSource, type SceneInvocation } from './scene_provider_protocol';

interface Published {
  scope: SceneInvocation;
  store: TimelineEventStore;
  kind: 'current' | 'history';
  scene: Scene;
  expires: number;
  checkBinding?: () => void;
}

// The registry discovers the original instance. The instance alone verifies an
// opaque reference against the view that it released in this private run.
export function createSceneProviderBridge(api: OpenClawPluginApi) {
  const holder = globalThis as Record<symbol, unknown>;
  const found = holder[PUBLISHED_SCENES] ??= new Map<string, PublishedSceneSource>();
  // Discovery is optional. An incompatible reader must not disable local life.
  if (!(found instanceof Map)) return () => undefined;
  const registry: Map<string, PublishedSceneSource> = found;
  const instance = randomUUID();
  const published = new Map<string, Published>();
  function valid(ref: string, record: Published, scope: SceneInvocation) {
    return published.get(ref) === record && registry.get(instance) === source && record.expires > Date.now() &&
      (Object.keys(record.scope) as (keyof SceneInvocation)[]).every(key => record.scope[key] === scope[key]);
  }
  const source: PublishedSceneSource = {
    readTool: 'timeline_resolve',
    async resolvePublished(ref, scope) {
      const record = published.get(ref);
      if (!record || !valid(ref, record, scope)) return { ok: false, code: 'expired' };
      const { kind, scene, store } = record;
      try {
        record.checkBinding?.();
        const revision = await store.readRevision();
        const row = kind === 'current' ? await store.current(Date.now()) : await store.byId(scene.event_id);
        if (!row || row.event_id !== scene.event_id || !observedAt(row, Date.parse(scene.observed_at)) ||
            JSON.stringify(visibleScene(row, scene.observed_at)) !== JSON.stringify(scene) ||
            revision !== await store.readRevision() || (kind === 'current' && !activeAt(row, Date.now()))) {
          return { ok: false, code: 'changed' };
        }
        record.checkBinding?.();
        if (!valid(ref, record, scope)) return { ok: false, code: 'expired' };
        return { ok: true, kind, scene: structuredClone(scene) };
      } catch {
        return { ok: false, code: 'unavailable' };
      }
    },
  };
  function dispose() {
    registry.delete(instance);
    published.clear();
  }
  api.on('agent_end', (event, ctx) => {
    for (const [key, item] of published) {
      if (item.scope.runId === (ctx.runId ?? event.runId) || item.expires <= Date.now()) published.delete(key);
    }
  });
  api.on('gateway_stop', dispose);
  api.lifecycle?.registerRuntimeLifecycle?.({ id: 'timeline-published-scenes', dispose });
  registry.set(instance, source);
  return function publish(scope: SceneInvocation, store: TimelineEventStore, kind: Published['kind'], scene: Scene,
    checkBinding?: () => void) {
    if (registry.get(instance) !== source) return;
    const ref = instance + '.' + randomUUID();
    if (published.size >= 256) published.delete(published.keys().next().value!);
    published.set(ref, { scope, store, kind, checkBinding, scene: structuredClone(scene), expires: Date.now() + 180_000 });
    return ref;
  };
}
