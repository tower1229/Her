import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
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

  it('aligns setup-openclaw-workspace.mjs allowed config keys with openclaw.plugin.json configSchema', () => {
    const schemaTopKeys = Object.keys(manifest.configSchema.properties).sort();
    const schemaGreetingKeys = Object.keys(manifest.configSchema.properties.proactiveGreeting.properties).sort();

    const sampleTop: Record<string, unknown> = { __unknownTopKey__: true };
    for (const k of schemaTopKeys) {
      if (k === 'proactiveGreeting') continue;
      sampleTop[k] = k === 'traceLogPath' ? '/tmp/trace.log' : k.startsWith('enable') ? true : 42;
    }
    const sampleGreeting: Record<string, unknown> = { __unknownGreetingKey__: true };
    for (const k of schemaGreetingKeys) {
      sampleGreeting[k] = k === 'userTimezone' || k.startsWith('activeHours') ? '09:00' : k === 'enabled' || k === 'singleUserGuard' ? true : 10;
    }
    sampleTop.proactiveGreeting = sampleGreeting;

    const script = [
      `import { patchOpenClawConfigV3 } from ${JSON.stringify(`file://${path.join(repoRoot, 'scripts/setup-openclaw-workspace.mjs').replace(/\\/g, '/')}`)};`,
      `const out = patchOpenClawConfigV3({ plugins: { entries: { ${JSON.stringify(TIMELINE_PLUGIN_ID)}: { enabled: true, config: ${JSON.stringify(sampleTop)} } } } });`,
      `console.log(JSON.stringify(out.plugins.entries[${JSON.stringify(TIMELINE_PLUGIN_ID)}].config));`,
    ].join('\n');

    const patchedConfig = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }),
    );
    expect(Object.keys(patchedConfig).sort()).toEqual(schemaTopKeys);
    expect(Object.keys(patchedConfig.proactiveGreeting).sort()).toEqual(schemaGreetingKeys);
    expect(patchedConfig.__unknownTopKey__).toBeUndefined();
    expect(patchedConfig.proactiveGreeting.__unknownGreetingKey__).toBeUndefined();
  });
});
