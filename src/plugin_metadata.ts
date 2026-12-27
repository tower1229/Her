export const TIMELINE_PLUGIN_ID = 'stella-timeline-plugin';
export const TIMELINE_PLUGIN_NAME = 'Stella Timeline Plugin';
export const TIMELINE_PLUGIN_VERSION = '3.0.0';
export const TIMELINE_PLUGIN_DESCRIPTION =
  'OpenClaw >=2026.12.21 timeline runtime with openKeyedStoreV2 storage, before_prompt_build direct injection, agent_end async extraction, Stella-Selfie visual consumption, and Zhuang-Yan v2.0 after_tool_call evolution.';

export const TIMELINE_TOOL_NAMES = ['timeline_resolve', 'timeline_transition', 'stella_selfie'] as const;
export const TIMELINE_SKILL_PATHS = ['skills/timeline-skill'] as const;
