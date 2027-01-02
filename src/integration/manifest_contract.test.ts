import * as fs from 'fs';
import * as path from 'path';
import {
  TIMELINE_PLUGIN_DESCRIPTION,
  TIMELINE_PLUGIN_ID,
  TIMELINE_PLUGIN_NAME,
  TIMELINE_PLUGIN_VERSION,
  TIMELINE_SKILL_PATHS,
  TIMELINE_TOOL_NAMES,
} from '../plugin_metadata';

describe('manifest, metadata, package files, and setup configSchema contract', () => {
  const repoRoot = path.resolve(__dirname, '../..');
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'openclaw.plugin.json'), 'utf8'));

  it('keeps package.json, openclaw.plugin.json, and plugin_metadata.ts aligned', () => {
    expect(pkg.name).toBe(TIMELINE_PLUGIN_ID);
    expect(manifest.id).toBe(TIMELINE_PLUGIN_ID);
    expect(manifest.name).toBe(TIMELINE_PLUGIN_NAME);
    expect(manifest.description).toBe(TIMELINE_PLUGIN_DESCRIPTION);

    expect(pkg.version).toBe(TIMELINE_PLUGIN_VERSION);
    expect(manifest.version).toBe(TIMELINE_PLUGIN_VERSION);

    expect(manifest.contracts?.conversationAccess).toEqual(['read']);
    expect(Object.keys(manifest.toolMetadata)).toEqual([...TIMELINE_TOOL_NAMES]);
    for (const name of TIMELINE_TOOL_NAMES) expect(manifest.toolMetadata[name].profiles).toEqual(['coding', 'full']);
    expect(manifest.contracts?.tools).toEqual([...TIMELINE_TOOL_NAMES]);
    expect(manifest.skills).toEqual([...TIMELINE_SKILL_PATHS]);
    for (const skillPath of TIMELINE_SKILL_PATHS) {
      expect(fs.existsSync(path.join(repoRoot, skillPath, 'SKILL.md'))).toBe(true);
    }

    expect(pkg.openclaw?.compat?.pluginApi).toBe(pkg.peerDependencies?.openclaw);
    expect(pkg.openclaw?.install?.minHostVersion).toBe(pkg.peerDependencies?.openclaw);
  });

  it('has no missing static entries in package.json files whitelist', () => {
    for (const entry of pkg.files as string[]) {
      if (entry === 'dist') continue;
      expect(fs.existsSync(path.join(repoRoot, entry))).toBe(true);
    }
  });

  it('has no scheduled sender or life controls', () => {
    expect(manifest.configSchema.properties.personaSource.default).toBe('profile');
    for (const key of ['lifeAgents', 'enablePromptTimelineContext', 'allowPersonaInPrompt', 'allowLegacyImport']) {
      expect(manifest.configSchema.properties[key].deprecated).toBe(true);
      expect(manifest.configSchema.properties[key].default).toBeUndefined();
    }
    expect(manifest.configSchema.properties.proactiveGreeting.deprecated).toBe(true);
    expect(manifest.configSchema.properties.enableAsyncExtraction.deprecated).toBe(true);
    expect(pkg.files.join(' ')).not.toMatch(/engagement|proactive/);
  });
});
