import { workspaceFile } from './workspace_text';
import { LegacyCoreFiles } from './persona_source_types';

export function readLegacyCoreFiles(workspaceDir: string): LegacyCoreFiles {
  const read = (name: string) => workspaceFile(workspaceDir, name)?.read() ?? '';
  const soul = read('SOUL.md');
  const memory = read('MEMORY.md') || read('memory.md');
  const identity = read('IDENTITY.md') || read('IDENTITY');

  return {
    soul,
    memory,
    identity,
    found: {
      soul: Boolean(soul.trim()),
      memory: Boolean(memory.trim()),
      identity: Boolean(identity.trim()),
    },
  };
}
