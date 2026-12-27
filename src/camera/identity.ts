import * as fs from "fs";
import * as path from "path";
import { InputError } from "./errors";

export interface IdentityConfig {
  avatar: string | null;
  avatarsDir: string | null;
}

/**
 * Resolve a path from IDENTITY.md relative to the workspace root.
 * Absolute paths are returned as-is.
 */
function resolvePath(value: string, workspaceRoot: string): string {
  if (path.isAbsolute(value)) {
    return value;
  }
  return path.resolve(workspaceRoot, value);
}

/**
 * Parse a single key: value line from IDENTITY.md.
 * Supports plain `Key: value` as well as Markdown list+bold variants:
 *   - **Key:** value
 *   - **Key**: value
 *   * **Key:** value
 * Returns null if the line doesn't match.
 */
function parseLine(line: string): [string, string] | null {
  const match = line.match(
    /^(?:[-*]\s*)?(?:\*{1,2})?([A-Za-z][A-Za-z0-9_]*)\*{0,2}:\*{0,2}(.*)$/
  );
  if (!match?.[1] || match[2] === undefined) return null;
  // A hash inside a path is literal. Only a whitespace-separated hash starts a comment.
  const value = match[2].replace(/\s#.*$/, "").trim();
  return [match[1], value];
}

/**
 * Read and parse IDENTITY.md from the OpenClaw workspace.
 * Returns resolved absolute paths for Avatar and AvatarsDir.
 */
export function parseIdentity(
  workspaceRoot: string
): IdentityConfig {
  const identityPath = path.join(workspaceRoot, "IDENTITY.md");

  if (!fs.existsSync(identityPath)) {
    throw new Error(`IDENTITY.md not found at: ${identityPath}`);
  }

  const content = fs.readFileSync(identityPath, "utf-8");
  const lines = content.split("\n");

  const fields = new Map<string, string>();
  for (const line of lines) {
    const parsed = parseLine(line.trim());
    if (!parsed) continue;
    const [key, value] = parsed;
    if (key !== "Avatar" && key !== "AvatarsDir") continue;
    // A blank placeholder plus a populated entry is still ambiguous to editors.
    if (fields.has(key)) {
      throw new InputError("IDENTITY_UNREADABLE", `Duplicate ${key} in IDENTITY.md. Keep only one ${key} line.`);
    }
    fields.set(key, value);
  }

  const avatar = fields.get("Avatar");
  const avatarsDir = fields.get("AvatarsDir");
  return {
    avatar: avatar ? resolvePath(avatar, workspaceRoot) : null,
    avatarsDir: avatarsDir ? resolvePath(avatarsDir, workspaceRoot) : null,
  };
}
