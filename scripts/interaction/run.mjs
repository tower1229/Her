// Optional offline interoperability test. Only local, explicitly selected package
// archives are installed in the temporary OpenClaw state. No partner checkouts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runGatewayE2e } from '../gateway-probe.mjs';
import { olderPartners, restricted, writes } from './compatibility.mjs';
import { personaFixture } from './persona.mjs';
import { shots, reference, imageCalls } from './shots.mjs';

const TIMELINE = 'stella-timeline-plugin';
const PERSONA = 'persona-plugin';
const STELLA = 'stella-selfie';
const provider = 'her-images-test';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const json = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj));
function imageProvider(home) {
  const dir = path.join(home, provider);
  fs.mkdirSync(dir);
  json(path.join(dir, 'package.json'), { name: provider, version: '1.0.0', openclaw: { extensions: ['./index.cjs'] } });
  json(path.join(dir, 'openclaw.plugin.json'), {
    id: provider, activation: { onStartup: true }, contracts: { imageGenerationProviders: [provider] },
    configSchema: { type: 'object', additionalProperties: false, properties: {} },
  });
  fs.copyFileSync(new URL('./mock-images.cjs', import.meta.url), path.join(dir, 'index.cjs'));
  return dir;
}

const hostRoot = path.resolve(process.env.OPENCLAW_PACKAGE_ROOT || 'node_modules/openclaw');

function peer(home, reader) {
  const dir = path.join(home, 'witness-test');
  const name = reader ? 'diary_observation' : 'witness_view';
  fs.mkdirSync(dir);
  json(path.join(dir, 'package.json'), { name: 'witness-test', version: '1.0.0', openclaw: { extensions: ['./index.cjs'] } });
  json(path.join(dir, 'openclaw.plugin.json'), {
    id: 'witness-test', activation: { onStartup: true }, contracts: { tools: [name] },
    toolMetadata: { [name]: { profiles: ['coding', 'full'] } },
    configSchema: { type: 'object', additionalProperties: false, properties: { reader: { type: 'boolean' } } },
  });
  fs.copyFileSync(new URL('./mock-scenes.cjs', import.meta.url), path.join(dir, 'index.cjs'));
  return dir;
}

const args = process.argv.slice(2);
const flags = new Set(args.filter(a => a.startsWith('--')));
const profile = flags.has('--full') ? 'full' : 'coding';
const archives = args.filter(a => !a.startsWith('--')).map(a => path.resolve(a));
assert.ok(archives.length > 0, 'Supply local OpenClaw .tgz archives');
const alternate = flags.has('--peer');
const onboarding = flags.has('--bootstrap');
function configurePortrait(workspace) {
  fs.mkdirSync(path.join(workspace, 'assets'));
  fs.mkdirSync(path.join(workspace, 'avatars'));
  fs.writeFileSync(path.join(workspace, 'assets/portrait.png'), png);
  fs.writeFileSync(path.join(workspace, 'IDENTITY.md'),
    '<!-- custom image choice -->\n- Avatar: assets/portrait.png\n- AvatarsDir: avatars\n');
}
const persona = personaFixture();
let ids, versions, camera, timeline, character, dir;
const suite = await runGatewayE2e(hostRoot, archives, process.execPath, {
  auxiliary: persona.auxiliary,
  configure(config, env) {
    env.HER_SYNTHETIC_DIAGNOSTICS = '1';
    const workspace = config.agents.defaults.workspace;
    const entries = config.plugins.entries;
    ids = Object.keys(entries).filter(key => key !== 'memory-core');
    assert.ok(ids.every(id => [PERSONA, TIMELINE, STELLA].includes(id)));
    versions = Object.fromEntries(ids.map(id => [
      id, JSON.parse(fs.readFileSync(path.join(env.OPENCLAW_STATE_DIR, 'extensions', id, 'openclaw.plugin.json'))).version,
    ]));
    const current = (id, major) => versions[id]?.startsWith(major + '.');
    camera = current(STELLA, 5);
    timeline = current(TIMELINE, 5);
    character = current(PERSONA, 4);
    config.tools.profile = profile;
    config.agents.defaults.skipBootstrap = !onboarding;
    config.models.providers['mock-openai'].models[0].contextWindow = 256000;
    for (const id of ids) {
      assert.ok(!entries[id].config?.ownerDeviceId && !entries[id].config?.lifeAgents);
    }
    if (flags.has('--restricted')) {
      config.tools.deny = writes;
      for (const id of ids) entries[id].hooks = { allowPromptModification: false };
    }
    if (character && !onboarding) fs.writeFileSync(path.join(workspace, 'USER.md'), '- Notes: PRIVATE_EXISTING\n');
    if (alternate) {
      assert.ok(camera !== timeline);
      config.plugins.allow.push('witness-test');
      config.plugins.load.paths.push(peer(env.OPENCLAW_HOME, !!timeline));
      entries['witness-test'] = { enabled: true, config: { reader: !!timeline } };
    }
    if (ids.includes(STELLA)) {
      if (!onboarding) configurePortrait(workspace);
      dir = env.HER_MOCK_IMAGE_DIR = imageProvider(env.OPENCLAW_HOME);
      config.plugins.allow.push(provider);
      config.plugins.load.paths.push(dir);
      entries[STELLA].config = { model: provider + '/synthetic' };
    }
  },

  async verify({ sendChat, mockServer, workspace, stateDir }) {
    const key = 'agent:main:main';
    const main = () => mockServer.requests.filter(r => r.kind === 'main');
    async function turn(message, ...steps) {
      const start = main().length;
      mockServer.actions.push(...steps);
      const receipt = await sendChat(key, message);
      assert.equal(mockServer.actions.length, 0, 'Host did not consume test actions');
      const calls = main().slice(start);
      for (const request of calls) {
        for (const name of request.toolCalls) assert.ok(request.available.includes(name), 'Missing tool ' + name);
      }
      return JSON.stringify(receipt ?? {});
    }
    await turn('Hello.');
    const catalog = main()[0]?.available ?? [];
    const groups = {
      [TIMELINE]: ['timeline_resolve', 'timeline_transition'],
      [PERSONA]: ['persona_interview_advance', 'persona_commit_initialization', 'persona_rebuild_managed_profile',
        'persona_apply_change', 'persona_lifecycle_status', 'persona_lifecycle_doctor'],
      [STELLA]: ['stella_selfie'],
    };
    const limited = flags.has('--restricted');
    const expected = ids.flatMap(id => groups[id]).filter(name => !limited || !writes.includes(name));
    const bootstrap = path.join(workspace, 'BOOTSTRAP.md');
    const readBootstrap = () => fs.existsSync(bootstrap) ? fs.readFileSync(bootstrap, 'utf8') : null;
    const seed = readBootstrap();
    if (onboarding) {
      assert.ok(seed, 'Expected host onboarding before fixture customization');
      if (dir) {
        configurePortrait(workspace);
        // OpenClaw may finish its own onboarding when an owner customizes IDENTITY.
        // Capture that transition on a control turn, before calling any plugin tool.
        await sendChat('agent:main:dashboard:' + randomUUID(), 'Hello again.');
        assert.ok(main().length >= 2 && main().every(request => request.toolCalls.length === 0));
      }
    }
    const original = readBootstrap();
    if (original !== null) assert.equal(original, seed);
    const allNew = ids.length === [timeline, character, camera].filter(Boolean).length;
    if (allNew) {
      const relevant = catalog.filter(name => Object.values(groups).flat().includes(name) || name === 'persona_propose_change');
      assert.deepEqual(relevant.sort(), expected.sort(), 'Unexpected private tool set');
    }
    const common = { versions, profile, allNew, alternate, visible: catalog.filter(k => expected.includes(k)) };
    if (limited) {
      await restricted({ turn, main, catalog, timeline, character });
      assert.ok(!mockServer.requests.some(r => r.kind === 'auxiliary'));
      if (dir) assert.equal(imageCalls(dir).length, 0);
      return { ...common, restricted: true };
    }
    if (timeline) assert.ok(main()[0].lastUser.includes('Private fictional life context'));
    const evolve = character ? await persona.initialize({ turn, sendChat, key, mockServer, workspace, camera }) : undefined;
    let eventId;
    if (timeline) {
      const action = '在窗台边练习捻一条纸绳。';
      const query = async () => JSON.parse((await sendChat(key, '/timeline')).content[0].text);
      assert.equal((await query()).baseRevision, 0);
      if (!character) {
        const file = path.join(workspace, 'persona/PERSONA_PROFILE.md');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'not a profile');
        await turn('Tell me about your day.');
        assert.ok(main().at(-1).lastUser.includes('"current":null'));
        fs.writeFileSync(file, '## Identity\n<!--\n- occupation_style: HIDDEN_JOB\n' + ' '.repeat(300 * 1024) +
          '\n-->\n- occupation_style: 纸艺教师 <!-- HIDDEN_NOTE -->\n');
      }
      await turn('An ordinary life event.', { name: 'timeline_transition', args: { action, baseRevision: 0 } });
      const context = main().at(-1).lastUser;
      assert.doesNotMatch(context, /HIDDEN_JOB|HIDDEN_NOTE/);
      const job = character ? '服装制版' : '纸艺教师';
      assert.ok(context.includes('An ordinary life event.') && context.includes(job), 'Expected published tendencies in this turn');
      const status = await query();
      assert.equal(status.current.activity, action);
      eventId = status.current.event_id;
      if (alternate) {
        await turn('Read this observation into a diary.', { name: 'timeline_resolve', args: {} }, results =>
          ({ name: 'diary_observation', args: { ref: reference(results) } }));
        assert.equal(JSON.parse(main().at(-1).responses.at(-1)).activity, action);
      }
    }
    const read = timeline ? 'timeline_resolve' : alternate ? 'witness_view' : undefined;
    const photos = camera ? await shots({ turn, read, eventId, dir, stateDir, mockServer,
      faults: ids.length === 1 && !alternate && profile === 'coding' }) : undefined;
    const revision = await evolve?.({ timeline: !!timeline });
    if (timeline) {
      const status = JSON.parse((await sendChat(key, '/timeline')).content[0].text);
      assert.equal(status.baseRevision, 1);
      assert.equal(status.current.event_id, eventId);
    }
    const legacy = await olderPartners({ versions, turn, sendChat, key, main, catalog });
    assert.equal(readBootstrap(), original, 'Bootstrap content changed during plugin operations');
    if (dir && !camera) assert.equal(imageCalls(dir).length, 0);
    const extra = mockServer.requests.filter(r => r.kind === 'auxiliary').length;
    assert.equal(extra, character ? (camera ? 4 : 2) : 0);
    return { ...common, legacy, onboarding: !!seed,
      completedBeforeTools: !!seed && original === null, photos, revision, life: !!eventId, auxiliaryRequests: extra };
  },
});
console.log(JSON.stringify({ ...suite, host: JSON.parse(fs.readFileSync(path.join(hostRoot, 'package.json'), 'utf8')).version }));
