import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// Resolve each override as its consumer does, outside Jest's module transform.
const require = createRequire(import.meta.url);
const host = createRequire(require.resolve('openclaw'));
const { parseHTML, DOMParser } = host('linkedom');
const { document } = parseHTML('<html><body><a class="match">a &amp; b</a></body></html>');
assert.equal(document.querySelector('a.match').textContent, 'a & b');
const xml = new DOMParser().parseFromString('<doc><child id="ok"/></doc>', 'text/xml');
assert.equal(xml.querySelector('child').getAttribute('id'), 'ok');

const parser = host('parse5');
assert.equal(parser.serialize(parser.parseFragment('<p>Hello &amp; world')), '<p>Hello &amp; world</p>');
assert.ok(host('minimatch').minimatch('src/lib/timeline-time.ts', 'src/**/*.ts'));
assert.ok(host('npm/package.json').bin.npm.endsWith('npm-cli.js'));
assert.equal(typeof host('ws').WebSocketServer, 'function');
assert.equal(host('ws/package.json').version, require('../package.json').overrides['openclaw@2026.12.21'].ws);

for (const parent of ['jest-config', 'jest-runtime', '@jest/reporters', 'test-exclude']) {
  const child = createRequire(require.resolve(parent));
  const files = child('glob').globSync('src/lib/timeline-*.ts', { ignore: '**/*.test.ts', posix: true });
  assert.ok(files.includes('src/lib/timeline-time.ts'), parent);
  assert.ok(!files.some(file => file.endsWith('.test.ts')), parent);
}
assert.ok(createRequire(require.resolve('test-exclude'))('minimatch').minimatch('src/index.test.ts', '**/*.test.ts'));
console.log('Development dependency contracts passed');
