import * as fs from "fs";
import * as path from "path";
import { isPathInside, readReferenceImage } from "./images";

const SUPPORTED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

interface FileWithTime {
  filePath: string;
  time: number;
}

function toPosixPath(p: string): string {
  // Normalize for consistent downstream handling across platforms (tests, logs, consumers)
  return p.replace(/\\/g, "/");
}

/**
 * Get the best available creation/modification time for a file.
 * Priority: birthtime > mtime > ctime
 */
function getFileTime(stat: fs.Stats): number {
  const birthtime = stat.birthtimeMs;
  const mtime = stat.mtimeMs;
  const ctime = stat.ctimeMs;

  // birthtime is 0 or equal to epoch on some systems (Linux ext4 without birth time support)
  if (birthtime && birthtime > 0) {
    return birthtime;
  }
  if (mtime && mtime > 0) {
    return mtime;
  }
  return ctime;
}

/**
 * Resolve a file path to its real path, returning null on error.
 */
function safeRealpath(filePath: string): string | null {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return null;
  }
}

export interface SelectedReference {
  filePath: string;
  buffer: Buffer;
  mimeType: string;
}

/** Require a valid primary Avatar before considering optional supplemental images. */
export function selectAvatars(options: {
  avatar: string | null;
  avatarsDir: string | null;
  avatarMaxRefs: number;
  avatarBlendEnabled: boolean;
  allowedRoots: string[];
  onWarning?: (message: string) => void;
}): SelectedReference[] {
  const { avatar, avatarsDir, avatarMaxRefs, avatarBlendEnabled } = options;
  const warn = options.onWarning ?? console.warn;

  if (!avatar) return [];
  let primary: ReturnType<typeof readReferenceImage>;
  try {
    primary = readReferenceImage(avatar, options.allowedRoots);
  } catch (err) {
    warn(`[stella] Warning: Invalid Avatar: ${(err as Error).message}`);
    return [];
  }
  const realAvatar = safeRealpath(avatar);
  if (!realAvatar) return [];
  const seenRealpaths = new Set([realAvatar]);
  const result: SelectedReference[] = [
    { filePath: toPosixPath(avatar), buffer: primary.data, mimeType: primary.mimeType },
  ];

  if (avatarBlendEnabled && avatarsDir && avatarMaxRefs > 1) {
    if (!fs.existsSync(avatarsDir)) {
      warn(`[stella] Warning: AvatarsDir not found: ${avatarsDir}`);
    } else {
      const directory = safeRealpath(avatarsDir);
      if (!directory || !options.allowedRoots.some(root => isPathInside(root, directory))) {
        warn("[stella] Warning: Skipping AvatarsDir outside the authorized image directories.");
        return result;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
      } catch (err) {
        warn(
          `[stella] Warning: Cannot read AvatarsDir: ${avatarsDir} — ${(err as Error).message}`
        );
        entries = [];
      }

      const candidates: FileWithTime[] = [];

      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!SUPPORTED_EXTENSIONS.has(ext)) continue;

        // Use POSIX-style paths for consistent behavior across platforms.
        // Node on Windows accepts forward slashes in most filesystem APIs.
        const filePath = toPosixPath(path.join(directory, entry.name));
        try {
          const stat = fs.statSync(filePath);
          candidates.push({ filePath, time: getFileTime(stat) });
        } catch {
          // Skip unreadable files silently
        }
      }

      // Sort newest first
      candidates.sort((a, b) => b.time - a.time || a.filePath.localeCompare(b.filePath));

      for (const candidate of candidates) {
        if (result.length >= avatarMaxRefs) break;

        const real = safeRealpath(candidate.filePath);
        if (!real || seenRealpaths.has(real)) continue;

        let image: ReturnType<typeof readReferenceImage>;
        try {
          image = readReferenceImage(candidate.filePath, options.allowedRoots);
        } catch (err) {
          warn(`[stella] Warning: Invalid reference image: ${(err as Error).message}`);
          continue;
        }

        seenRealpaths.add(real);
        result.push({ filePath: toPosixPath(candidate.filePath), buffer: image.data, mimeType: image.mimeType });
      }
    }
  }

  return result;
}
