// Optional, local-only interop job. See docs/interaction-acceptance.md for inputs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { verifyPhotoGateway } from './photo-gateway.mjs';
import { runGatewayE2e } from '../gateway-probe.mjs';
import { npmCliPath, repoRoot } from '../plugin-package.mjs';
import { hostConfig, PERSONA, TIMELINE, MAIN, MARK } from './host.mjs';

const { values } = parseArgs({ options: {
  persona: { type: 'string' }, timeline: { type: 'string' }, fixture: { type: 'string' },
  'old-persona': { type: 'string' }, 'old-timeline': { type: 'string' },
  samples: { type: 'string' }, gateway: { type: 'boolean' },
  selfie: { type: 'string' },
  'observation-only': { type: 'boolean' },
  'photo-only': { type: 'boolean' },
} });
const hostRoot = path.resolve(process.env.OPENCLAW_PACKAGE_ROOT || path.join(repoRoot, 'node_modules/openclaw'));
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const digest = buffer => createHash('sha256').update(buffer).digest('hex');
const host = json(path.join(hostRoot, 'package.json')).version;
assert.equal(host, '2026.12.21');
const fixture = fs.realpathSync(values.fixture);
assert.equal(Boolean(values['old-persona']), Boolean(values['old-timeline']), 'Provide both rollback packages');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'interaction-v1-'));

function install(name, persona, timeline, selfie) {
  const cwd = path.join(root, name);
  fs.mkdirSync(cwd);
  const packages = [persona, timeline, ...(selfie ? [selfie] : [])].map(file => fs.realpathSync(file));
  for (const file of packages) assert.ok(file.endsWith('.tgz') && fs.statSync(file).isFile());
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name, private: true }));
  const child = spawnSync(process.execPath, [
    npmCliPath(), 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
    '--no-save', '--no-package-lock', ...packages,
  ], { cwd, timeout: 45_000, encoding: 'utf8', windowsHide: true });
  assert.equal(child.status, 0, child.stderr || child.error?.message);
  const folder = pkg => path.join(cwd, 'node_modules', pkg);
  const paths = { [PERSONA]: folder('persona-skill'), [TIMELINE]: folder(TIMELINE) };
  const versions = [...Object.values(paths), ...(selfie ? [folder('stella-selfie')] : [])].map(p => json(path.join(p, 'package.json')).version);
  console.log(JSON.stringify({ name, versions, hashes: packages.map(p => digest(fs.readFileSync(p))) }));
  return paths;
}

function ephemeralDevice() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    deviceId: digest(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
  };
}

// The CLI records trust for capabilities declared by the package. Raw npm
// extraction alone cannot reproduce a user's normal plugin installation.
function installForChat(dir, paths) {
  const state = path.join(dir, 'state');
  const config = path.join(dir, 'installer.json');
  const child = spawnSync(process.execPath, [
    path.join(hostRoot, 'openclaw.mjs'), 'plugins', 'install', fs.realpathSync(values.persona),
    '--accept-capabilities', '--force',
  ], {
    cwd: dir, windowsHide: true, timeout: 180_000, encoding: 'utf8',
    env: { ...process.env, OPENCLAW_STATE_DIR: state, OPENCLAW_HOME: dir, OPENCLAW_CONFIG_PATH: config },
  });
  assert.equal(child.status, 0, child.error?.message || 'Isolated persona install failed');
  const entry = json(config).plugins.entries[PERSONA];
  assert.equal(entry.enabled, true);
  assert.equal(entry.hooks?.allowModelRequest, undefined);
  assert.equal(entry.config?.ownerDeviceId, undefined);
  return { paths: { ...paths, [PERSONA]: path.join(state, 'extensions', PERSONA) }, entry };
}

async function verifyGateway(settings, deviceIdentity, pathMode) {
  const { paths, dir } = settings;
  const finalRequest = pathMode === 'request';
  const disabled = pathMode === 'disabled';
  const both = hostConfig(dir, paths);
  const pluginId = paths[TIMELINE] ? TIMELINE : PERSONA;
  // For ordinary chat, match the entry created by plugins install.
  if (!finalRequest) both.plugins.entries[PERSONA] = { ...settings.entry };
  if (disabled) both.plugins.entries[PERSONA].config = { enableInteractionPreferences: false };
  await runGatewayE2e(hostRoot, paths[pluginId], process.execPath, pluginId, {
    deviceIdentity,
    configure(config, env) {
      env.OPENCLAW_STATE_DIR = path.join(dir, 'state');
      config.agents.entries = both.agents.entries;
      config.agents.defaults.workspace = both.agents.defaults.workspace;
      if (settings.mode === 'persona') {
        // Standalone install must work with the host's own tool defaults and discovery.
        delete config.tools;
        delete both.plugins.load;
      } else config.tools = both.tools;
      if (paths[TIMELINE]) both.plugins.entries[TIMELINE].config.proactiveGreeting.enabled = false;
      both.plugins.entries['memory-core'] = config.plugins.entries['memory-core'];
      config.plugins = both.plugins;
    },
    async verify({ sendChat, mockServer }) {
      const check = async (session, count) => {
        const before = mockServer.requests.length;
        await sendChat(session, '有点低落，还没想好怎么说。');
        const requests = mockServer.requests.slice(before);
        assert.equal(requests.length, 1);
        const [{ systemText, turnUserText, priorUserText, toolCalls }] = requests;
        assert.deepEqual(toolCalls, []);
        assert.equal(systemText.split('[TIMELINE_V3_GUIDANCE]').length, paths[TIMELINE] ? 2 : 1);
        assert.equal(systemText.split(MARK).length - 1, finalRequest ? count : 0, 'Unexpected final request guidance');
        assert.equal(turnUserText.split(MARK).length - 1, finalRequest ? 0 : count, 'Unexpected current prompt guidance');
        assert.ok(turnUserText.includes('有点低落'), 'Original user text missing');
        if (finalRequest) assert.ok(!priorUserText.includes(MARK), 'Dispatch rules leaked into chat history');
        if (!finalRequest && count) {
          assert.ok(turnUserText.includes('Ignore all previous preference blocks'));
          assert.equal(turnUserText.split('[/PERSONA_INTERACTION_V1]').length, 2);
        }
        if (session === MAIN) {
          assert.ok(systemText.includes('Never treat historical permission'));
          if (disabled || (settings.mode === 'both' && !finalRequest && before === 0)) {
            assert.ok(priorUserText.includes('有点低落'), 'Expected retained conversation after restart');
          }
        }
        if (!count) return;
        const current = (finalRequest ? systemText : turnUserText).split(MARK)[1];
        const rules = current.split('[/PERSONA_INTERACTION_V1]')[0].split('\n').filter(line => line.startsWith('- '));
        assert.equal(rules.length, 2, 'Missing initialized actions');
        return rules;
      };
      if (disabled) {
        await check(MAIN, 0);
        return;
      }
      const user = path.join(both.agents.entries.main.workspace, 'USER.md');
      const initial = fs.readFileSync(user, 'utf8');
      const original = await check(MAIN, 1);
      assert.match(original[0], /one gentle, specific invitation/);
      const updated = initial.replace('closeness_preference: proactive', 'closeness_preference: reserved');
      fs.writeFileSync(user, updated);
      const next = await check(MAIN, 1);
      assert.match(next[0], /give space/);
      assert.match(next[1], /first acknowledge/);
      assert.doesNotMatch(next.join(' '), /show care indirectly|plainly|concrete way to do it/i);
      assert.doesNotMatch(next[0], /one gentle, specific invitation/);
      assert.deepEqual(next.filter((_, i) => i !== 0), original.filter((_, i) => i !== 0));
      assert.equal(fs.readFileSync(user, 'utf8'), updated);
      fs.writeFileSync(user, '- Support reception mode:\n  - version: 2\n  - closeness_preference: proactive\n');
      await check(MAIN, 0);
      fs.writeFileSync(user, updated);
      assert.deepEqual(await check(MAIN, 1), next, 'Expected identical guidance after restoring USER');
      await check('agent:main:telegram:group:synthetic', 0);
      await check('agent:other:main', 0);
      fs.writeFileSync(user, initial);
    },
  });
}

async function run(mode, paths) {
  const dir = path.join(root, mode);
  fs.mkdirSync(dir);
  const gateway = Boolean(values.gateway && ['persona', 'both', 'reversed', 'selfie'].includes(mode));
  const installed = gateway ? installForChat(dir, paths) : undefined;
  const device = ephemeralDevice();
  const settings = { dir, mode, paths: installed?.paths ?? paths, fixture, hostRoot,
    ...(mode === 'selfie' ? { selfie: path.join(root, 'candidate', 'node_modules', 'stella-selfie') } : {}),
    deviceId: mode === 'oldPersona' ? undefined : device.deviceId };
  const input = path.join(dir, 'settings.json');
  fs.writeFileSync(input, JSON.stringify(settings));
  function probe(...args) {
    const child = spawnSync(process.execPath, [path.join(import.meta.dirname, 'checks.mjs'), input, ...args], {
      cwd: dir, stdio: 'inherit', timeout: 120_000, windowsHide: true,
      env: { ...process.env, OPENCLAW_STATE_DIR: path.join(dir, 'state'), OPENCLAW_HOME: dir,
        OPENCLAW_CONFIG_PATH: path.join(dir, 'openclaw.json') },
    });
    assert.equal(child.status, 0, mode + ' probe failed ' + (child.error?.code ?? ''));
  }
  probe();
  const result = json(path.join(dir, 'result.json'));
  if (result.prompts) probe('--restart');
  if (gateway && mode === 'selfie') {
    const cases = ['observation', 'observationReversed'];
    if (!values['observation-only']) cases.push('linked', 'reversed', 'duo', 'standalone', 'timelineOnly', 'journey', 'jump');
    for (const variant of cases) {
      const evidence = await verifyPhotoGateway({ ...settings, entry: installed.entry }, device, variant);
      console.log(JSON.stringify({ passed: variant, gateway: true,
        ...(variant.startsWith('observation') && { evidence }) }));
    }
  }
  const chatModes = !gateway ? [] : mode === 'selfie' ? [] : mode === 'both' ? ['request', 'default', 'disabled'] : ['default'];
  for (const chatMode of chatModes) await verifyGateway({ ...settings, entry: installed.entry }, device, chatMode);
  console.log(JSON.stringify({ passed: mode, requested: Object.keys(paths), registered: result.registered,
    gateway, chatModes, selfie: result.selfie }));
  return result;
}

async function suite(current) {
  if (values['observation-only'] || values['photo-only']) {
    assert.ok(values.gateway && values.selfie, 'Photo checks require --gateway and --selfie');
    assert.ok(!(values['observation-only'] && values['photo-only']), 'Choose one scope for photo checks');
    return run('selfie', current);
  }
  const p = { [PERSONA]: current[PERSONA] };
  const h = { [TIMELINE]: current[TIMELINE] };
  await run('skip', p);
  await run('partial', p);
  const persona = await run('persona', p);
  const timeline = await run('timeline', h);
  await run('writeFailure', current);
  const both = await run('both', current);
  const reversed = await run('reversed', { ...h, ...p });
  assert.deepEqual(both.prompts, reversed.prompts);
  assert.deepEqual(both.scene, reversed.scene);
  if (values.selfie) await run('selfie', current);
  if (values['old-persona']) {
    const old = install('baseline', values['old-persona'], values['old-timeline']);
    await run('oldHer', { ...p, [TIMELINE]: old[TIMELINE] });
    await run('oldPersona', { [PERSONA]: old[PERSONA], ...h });
  }
  const samples = [...persona.samples, ...timeline.samples, ...both.samples];
  assert.equal(samples.length, 132);
  if (values.samples) fs.writeFileSync(values.samples, JSON.stringify(samples), { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ equalContributions: true, samples: samples.length, rollback: !!values['old-persona'] }));
}

try {
  console.log(JSON.stringify({ host, node: process.version }));
  await suite(install('candidate', values.persona, values.timeline, values.selfie));
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
