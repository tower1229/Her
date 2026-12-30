import * as fs from "node:fs";
import * as path from "node:path";

export const SCENE_PROVIDER_SYMBOL = Symbol.for("openclaw.ecosystem.scene-provider.v1");

export const SCENE_PROVIDER_V2_SYMBOL = Symbol.for("openclaw.ecosystem.scene-provider.v2");

export interface SceneLookup {
  query: string;
  mode: "read_only_fast" | "read_only";
}

export interface SceneInvocation {
  toolCallId: string;
  runId?: string;
  agentId: string;
  sessionKey: string;
  workspaceDir: string;
}

export interface SceneReadRequest extends SceneInvocation {
  lookup: SceneLookup;
}

export type SceneReadResponse =
  | { ok: true; resolved: unknown; expectedEventId?: string }
  | { ok: false; code: string; message: string };

export interface SceneProviderV1 {
  readonly version: 1;
  readonly pluginId: string;
  matchesScope(workspaceRealPath: string, agentId: string): boolean;
  readScene(request: SceneReadRequest): Promise<SceneReadResponse>;
}

export interface SceneReference {
  eventId: string;
  observedAt: string;
}

export interface SceneProviderV2 extends Omit<SceneProviderV1, "version"> {
  readonly version: 2;
  observeCurrent(request: SceneInvocation & { signal?: AbortSignal }): Promise<SceneReadResponse>;
  revisitScene?(request: SceneInvocation & { reference: SceneReference }): Promise<SceneReadResponse>;
}

type Provider = SceneProviderV1 | SceneProviderV2;

export function normalizeWorkspaceScope(dir: string): string {
  let resolved: string;
  try {
    resolved = fs.realpathSync.native(dir);
  } catch {
    resolved = path.resolve(dir);
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function getRegistry(version: Provider["version"]): Map<symbol, Provider> {
  const key = version === 2 ? SCENE_PROVIDER_V2_SYMBOL : SCENE_PROVIDER_SYMBOL;
  const holder = globalThis as Record<PropertyKey, unknown>;
  const existing = holder[key];
  if (existing instanceof Map) {
    return existing as Map<symbol, Provider>;
  }
  const created = new Map<symbol, Provider>();
  holder[key] = created;
  return created;
}

export function registerSceneProvider(provider: Provider): () => void {
  const registry = getRegistry(provider.version);
  const token = Symbol(provider.pluginId);
  registry.set(token, provider);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    registry.delete(token);
  };
}

export function findSceneProvider(workspaceDir: string, agentId: string): Provider | undefined {
  if (!workspaceDir || !agentId) return undefined;
  const normalized = normalizeWorkspaceScope(workspaceDir);
  for (const version of [2, 1] as const) {
    const providers = [...getRegistry(version).values()];
    for (let i = providers.length - 1; i >= 0; i -= 1) {
      const provider = providers[i];
      if (provider?.version === version && provider.matchesScope(normalized, agentId)) return provider;
    }
  }
  return undefined;
}
