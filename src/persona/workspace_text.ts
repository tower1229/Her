import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const PROFILE_RELATIVE_PATH = join('persona', 'PERSONA_PROFILE.md');
const MAX_PROFILE_BYTES = 1024 * 1024;
const MAX_LEGACY_BYTES = 256 * 1024;

// Only fixed plugin-owned leaf names are passed here. Never follow a linked
// persona directory or read a device, shared inode or oversized file.
export function workspaceFile(root: string, relativeName: string) {
  const base = realpathSync.native(root);
  const file = join(base, relativeName);
  if (dirname(file) !== base && lstatSync(dirname(file), { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error('Expected a regular workspace directory');
  }
  const stat = lstatSync(file, { throwIfNoEntry: false, bigint: true });
  if (!stat) return;
  const limit = relativeName === PROFILE_RELATIVE_PATH ? MAX_PROFILE_BYTES : MAX_LEGACY_BYTES;
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > limit) {
    throw new Error('Expected a regular workspace file under the size limit');
  }
  const signature = [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size].join(':');
  return { signature, read() {
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const check = () => {
        const current = fstatSync(fd, { bigint: true });
        if (!current.isFile() || current.nlink !== 1n || current.dev !== stat.dev ||
            current.ino !== stat.ino || current.ctimeNs !== stat.ctimeNs || current.size !== stat.size) {
          throw new Error('Workspace file changed');
        }
      };
      check();
      const buffer = Buffer.alloc(Number(stat.size));
      let offset = 0;
      while (offset < buffer.length) {
        const count = readSync(fd, buffer, offset, buffer.length - offset, null);
        if (!count) throw new Error('Workspace file truncated');
        offset += count;
      }
      check();
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } finally {
      closeSync(fd);
    }
  } };
}
