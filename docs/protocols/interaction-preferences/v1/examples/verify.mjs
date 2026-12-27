// This check only reads this protocol snapshot. It needs no host or third-party modules.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fromBlock, readJson, toBlock } from "./portable.mjs";

const root = new URL("../", import.meta.url);
const read = name => readFileSync(new URL(name, root), "utf8").replace(/\r\n/g, "\n");
const names = ["minimal", "partial", "complete"];
const files = [
  "LICENSE", "README.md", "guide.zh-CN.md", "openclaw.md", "schema.json",
  "conformance/cases.json", "examples/portable.mjs", "examples/verify.mjs",
  ...names.flatMap(name => [`examples/${name}.json`, `examples/${name}.md`]),
];
const checksums = files.sort().map(file => {
  const hash = createHash("sha256").update(read(file)).digest("hex");
  return `${hash}  ${file}\n`;
}).join("");

const cases = JSON.parse(read("conformance/cases.json")).filter(item => item.format === "json");
assert.equal(cases.length, 9);
for (const { id, input, expected, writeValid } of cases) {
  assert.deepEqual(readJson(input), { preferences: expected, writable: writeValid }, id);
  if (!writeValid) assert.throws(() => toBlock(input), /Invalid preference document/, id);
}
for (const name of names) {
  const json = read(`examples/${name}.json`);
  const block = read(`examples/${name}.md`);
  assert.equal(toBlock(json), block, name);
  assert.deepEqual(fromBlock(block), JSON.parse(json), name);
}

if (process.argv[2] === "--print-checksums") {
  process.stdout.write(checksums);
} else {
  assert.equal(read("SHA256SUMS.txt"), checksums, "Protocol files differ from the pinned snapshot");
  process.stdout.write(`OK · ${files.length} files · ${cases.length} JSON cases · ${names.length} round trips\n`);
}
