import type { AnyAgentTool, OpenClawPluginApi, OpenClawPluginToolContext } from 'openclaw/plugin-sdk/core';
import { createSelfieTool, InputError, type CameraConfig } from '../camera/camera';
import { timelineResolve } from '../tools/timeline_resolve';
import type { TimelineTransitionOutput } from '../tools/timeline_transition';
import type { TimelineRuntime } from './timeline_scope';

function settings(api: OpenClawPluginApi) {
  return api.pluginConfig?.selfie as (CameraConfig & { enabled?: boolean }) | undefined;
}

export function photoGuidance(api: OpenClawPluginApi) {
  if (!settings(api)?.enabled) return '';
  return [
    '',
    'Only when the user asks for a photo of you, use stella_selfie as the last step alone. It sends the photo directly. No exec, image_generate, extra send or repeated caption.',
    'For a new action first wait for a successful timeline_transition (e.g. try_on before a mirror shot, leave_shop before a street shot). Never take a substitute after a failure.',
    'Use mode=mirror at a fitting mirror, direct for an ordinary selfie, third_person only if requested. Keep the lens and use composition=closer for a detail.',
    'Current shots need only the lens and framing. For an earlier scene use intent=history and historyQuery in the conversation language (for a fitting use 试穿 followed by the garment name only). This makes a new image of a past scene. Do not claim it retrieves a saved photo. For imagination use intent=creative, city and setting without a transition.',
  ].join('\n');
}

// The host may rebuild a tool set between model steps. Bind only to this run,
// never to an agent's previous photograph or a whole conversation.
export function createPhotoBinding(api: OpenClawPluginApi, runtime: TimelineRuntime) {
  const camera = settings(api);
  if (camera?.enabled !== true) return;
  const { listAgentIds } = require('openclaw/plugin-sdk/agent-scope-runtime') as typeof import('openclaw/plugin-sdk/agent-scope-runtime');
  const transitions = new Map<string, string | null>();
  api.on('agent_end', (event, ctx) => {
    const runId = event.runId || ctx.runId;
    if (runId) transitions.delete(runId);
  });
  api.registerTool(ctx => {
    const tool = createSelfieTool(api, ctx, listAgentIds, camera, async lookup => {
      const expectedEventId = ctx.runId && lookup.mode === 'read_only_fast' ? transitions.get(ctx.runId) : undefined;
      if (expectedEventId === null) throw new InputError('TRANSITION_FAILED', '现场变更失败，未拍摄。');
      const resolved = await timelineResolve(lookup, { ...runtime.scope(ctx), photoHistory: lookup.mode === 'read_only' });
      if (resolved.error) throw new InputError('HISTORY_UNCLEAR', resolved.error.message);
      return { resolved, expectedEventId };
    });
    return { ...tool, parameters: tool.parameters as AnyAgentTool['parameters'] };
  }, { name: 'stella_selfie' });
  return {
    record(ctx: OpenClawPluginToolContext, result: TimelineTransitionOutput) {
      if (!ctx.runId) return;
      transitions.set(ctx.runId, result.transition?.event_id ?? null);
    },
  };
}
