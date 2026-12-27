// Standalone JSON and canonical OpenClaw block example. No host APIs.
import schema from "../schema.json" with { type: "json" };

const fields = Object.entries(schema.properties).filter(([key]) => key !== "version");

// JSON.parse checks grammar but retains only the last occurrence. Inspect the
// original member names too, including escaped names and objects in extensions.
function duplicates(text) {
  const objects = [];
  const root = new Set();
  let any = false;
  for (const [token, key, colon] of text.matchAll(/("(?:[^"\\]|\\.)*")\s*(:?)|[{}]/g)) {
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (colon) {
      const name = JSON.parse(key);
      const seen = objects.at(-1);
      if (seen.has(name)) {
        any = true;
        if (objects.length === 1) root.add(name);
      }
      seen.add(name);
    }
  }
  return { any, root };
}

export function readJson(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return { preferences: {}, writable: false };
  }
  if (!doc || Array.isArray(doc) || doc.version !== 1) return { preferences: {}, writable: false };
  const repeated = duplicates(text);
  if (repeated.root.has("version")) return { preferences: {}, writable: false };
  const preferences = {};
  let valid = !repeated.any;
  for (const [key, { enum: choices }] of fields) {
    if (!Object.hasOwn(doc, key)) continue;
    if (repeated.root.has(key) || !choices.includes(doc[key])) valid = false;
    else preferences[key] = doc[key];
  }
  return { preferences, writable: valid && Object.keys(preferences).length > 0 };
}

export function toBlock(text) {
  const { writable, preferences } = readJson(text);
  if (!writable) throw new Error("Invalid preference document");
  const lines = Object.entries(preferences).map(([key, value]) => "  - " + key + ": " + value);
  return ["- Support reception mode:", ...lines, ""].join("\n");
}

// Round-trip only the isolated block emitted by toBlock. This intentionally
// rejects a whole USER.md file and hand-edited, noncanonical input.
export function fromBlock(text) {
  const [header, ...lines] = text.replace(/\r?\n$/, "").split(/\r?\n/);
  if (header !== "- Support reception mode:" || !lines.length) throw new Error("Expected a canonical block");
  const document = { version: 1 };
  for (const line of lines) {
    const match = /^  - ([a-z_]+): ([a-z_]+)$/.exec(line);
    if (!match || Object.hasOwn(document, match[1]) ||
        !fields.some(([key, field]) => key === match[1] && field.enum.includes(match[2]))) {
      throw new Error("Invalid or duplicate preference");
    }
    document[match[1]] = match[2];
  }
  return document;
}
