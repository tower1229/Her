import { definePluginEntry } from 'openclaw/plugin-sdk/core';
import {
  TIMELINE_PLUGIN_DESCRIPTION,
  TIMELINE_PLUGIN_ID,
  TIMELINE_PLUGIN_NAME,
} from './src/plugin_metadata';
import { registerTimelineV3Plugin } from './src/runtime/openclaw_plugin_runtime';

const timelinePluginEntry = definePluginEntry({
  id: TIMELINE_PLUGIN_ID,
  name: TIMELINE_PLUGIN_NAME,
  description: TIMELINE_PLUGIN_DESCRIPTION,
  register(api) {
    registerTimelineV3Plugin(api);
  },
});

export { timelinePluginEntry };
export default timelinePluginEntry;
