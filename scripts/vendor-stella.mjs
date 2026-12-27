// Refresh only from an explicitly selected, reviewed checkout. Builds use the pinned
// source snapshot so neither an adjacent repository nor a registry is required.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const target = join(root, "src", "camera");
const source = process.argv[2];
const modules = ["avatars", "camera", "camera-composition", "errors", "identity", "images",
  "persona-style", "photo-city", "photo-scene", "plugin", "reference-metadata"];
const read = file => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const digest = data => createHash("sha256").update(data).digest("hex");
if (source) {
  const pkg = JSON.parse(read(join(source, "package.json")));
  assert.equal(pkg.name, "stella-selfie");
  assert.equal(pkg.license, "MIT-0");
  assert.equal(read(join(source, "assets/cities.json")), read(join(root, "assets/cities.json")));
  mkdirSync(target, { recursive: true });
  const files = {};
  for (const name of modules) {
    const file = name + ".ts";
    const content = read(join(source, "scripts", file));
    writeFileSync(join(target, file), content);
    files[file] = digest(content);
  }
  writeFileSync(join(target, "snapshot.json"), JSON.stringify({
    source: pkg.homepage, version: pkg.version, license: pkg.license, api: 1, files,
  }, null, 2) + "\n");
}
const snapshot = JSON.parse(read(join(target, "snapshot.json")));
assert.deepEqual(Object.keys(snapshot.files), modules.map(name => name + ".ts"));
for (const [name, hash] of Object.entries(snapshot.files)) assert.equal(digest(read(join(target, name))), hash, name);
console.log("Verified Stella camera " + snapshot.version + " (API " + snapshot.api + ")");
