import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkAtHome, checkDeliveryFailures, checkPurchase } from './photo-variations.mjs';
import { checkJourney } from './journey-gateway.mjs';
import { checkObservation } from './observe-gateway.mjs';
import { runGatewayE2e } from '../gateway-probe.mjs';
import { MAIN, PERSONA, TIMELINE } from './host.mjs';

const STELLA = 'stella-selfie';
const provider = 'her-images-test';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const cam = (args = {}) => ({ name: 'stella_selfie', args });
const move = args => ({ name: 'timeline_transition', args });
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

// Real Gateway client and in-process image provider. All artifacts are installed
// from tarballs. Only the loopback chat model is scripted.
export async function verifyPhotoGateway(settings, deviceIdentity, mode) {
  const { paths, hostRoot, selfie } = settings;
  const linked = mode !== 'standalone';
  const hasStella = mode !== 'timelineOnly';
  const journey = mode === 'journey' || mode === 'jump';
  const ids = mode === 'timelineOnly'
    ? [TIMELINE]
    : linked
      ? [TIMELINE, STELLA, ...(paths[PERSONA] && mode !== 'duo' ? [PERSONA] : [])]
      : [STELLA];
  if (mode === 'reversed' || mode === 'observationReversed') ids.reverse();
  let dir, clock, workspace;
  const time = iso => fs.writeFileSync(clock, iso);
  const calls = () => {
    const log = path.join(dir, 'calls.jsonl');
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
  };
  return runGatewayE2e(hostRoot, hasStella ? selfie : paths[TIMELINE], process.execPath, hasStella ? STELLA : TIMELINE, {
    deviceIdentity, clock: true,
    configure(config, env) {
      workspace = config.agents.defaults.workspace;
      if (journey) fs.writeFileSync(path.join(workspace, 'persona/PERSONA_PROFILE.md'), [
        '# PERSONA_PROFILE', '## Meta', '- schema_version: 1.0', '- home_city: Seattle', '- home_country: US',
        '- home_area: WA', '- home_timezone: America/Los_Angeles', '## Appearance Tendencies',
        '- default_outing_style: 米白针织衫和深蓝色牛仔裤',
      ].join('\n'));
      if (mode === 'linked') fs.appendFileSync(path.join(workspace, 'persona/PERSONA_PROFILE.md'),
        '\n## Appearance Tendencies\n- default_home_style: 浅灰家居服\n');
      if (mode.startsWith('observation')) fs.appendFileSync(path.join(workspace, 'persona/PERSONA_PROFILE.md'),
        '\n## Appearance Tendencies\n- default_home_style: 浅灰家居服\n- default_exercise_style: 蓝色速干上衣和黑色运动裤\n- default_outing_style: 白色衬衫和牛仔裤\n');
      fs.mkdirSync(path.join(workspace, 'assets'));
      fs.writeFileSync(path.join(workspace, 'assets/portrait.png'), png);
      fs.writeFileSync(path.join(workspace, 'IDENTITY.md'), '- Name: Iris\n- Avatar: assets/portrait.png\n');
      clock = env.HER_TEST_CLOCK = path.join(env.OPENCLAW_HOME, 'clock');
      time('2026-12-27T13:00:00+08:00');
      dir = env.HER_MOCK_IMAGE_DIR = imageProvider(env.OPENCLAW_HOME);
      const roots = { ...paths, [STELLA]: selfie };
      // Keep each full itinerary in context, including prior tool messages and media.
      config.models.providers['mock-openai'].models[0].contextWindow = 256000;
      const explicit = mode === 'reversed';
      const model = provider + '/synthetic';
      config.agents.defaults.mediaModels = { image: { primary: explicit ? 'unused/host' : model } };
      config.plugins.allow = [...ids, provider, 'memory-core'];
      config.plugins.load.paths = [...ids.map(id => roots[id]), dir];
      config.tools.alsoAllow = ids;
      config.plugins.entries[provider] = { enabled: true };
      if (hasStella) {
        config.plugins.entries[STELLA] = { enabled: true, config: explicit ? { model } : {} };
      }
      if (linked) config.plugins.entries[TIMELINE] = { enabled: true, hooks: { allowPromptModification: true,
        allowConversationAccess: true }, config: { enableAsyncExtraction: true } };
      if (ids.includes(PERSONA)) {
        // Each photo probe has fresh host state, without the installer's
        // capability receipts. Interview checks use tri-suite's hook grants.
        const entry = settings.entry ?? { enabled: true };
        config.plugins.entries[PERSONA] = mode.startsWith('observation')
          ? { ...entry, hooks: { ...entry.hooks, allowConversationAccess: true, allowPromptModification: true } }
          : entry;
      }
      config.skills = { entries: { [STELLA]: { enabled: false, config: { model: 'unused/legacy' } } } };
    },
    async verify({ sendChat, history, mockServer: mock, invoke }) {
      const inSession = session => async (text, ...actions) => {
        const start = mock.requests.length;
        mock.actions.push(...actions);
        const live = await sendChat(session, text);
        const main = mock.requests.slice(start).filter(req => req.kind === 'main');
        assert.ok(main.length, 'Chat did not reach the mock with its normal tool set');
        if (hasStella) {
          assert.equal(main[0].available.filter(name => name === 'stella_selfie').length, 1, JSON.stringify(main[0].available));
        } else {
          assert.equal(main[0].available.includes('stella_selfie'), false, JSON.stringify(main[0].available));
          assert.doesNotMatch(main[0].systemText, /stella_selfie|拍照工具自行读取/);
        }
        assert.deepEqual(main.flatMap(r => r.toolCalls), actions.map(a => a.name));
        return live;
      };
      const turn = inSession(MAIN);
      if (mode === 'timelineOnly') {
        await turn('我在家休息。', move({ city: '上海', location: '家中客厅', action: '休息',
          mode: 'interrupt', activityMode: 'domestic', appearance: '浅灰家居服' }));
        return { timelineOnly: true, stellaSelfieExposed: false };
      }
      const scene = async () => (await invoke(MAIN, 'timeline_resolve', { query: '现在', mode: 'read_only_fast' })).result.consumption.scene;
      if (mode.startsWith('observation')) {
        const session = 'agent:main:dashboard:' + crypto.randomUUID();
        return checkObservation({ turn, scene, time, calls, mock, dir, cam, move, workspace, mode,
          interview: ids.includes(PERSONA) ? {
            begin: () => sendChat(session, '/persona init'), turn: inSession(session),
          } : undefined });
      }
      if (journey) {
        return checkJourney({ turn, scene, invoke, workspace, session: MAIN, time, calls, mock, jump: mode === 'jump' });
      }
      if (linked) {
        await turn('在家休息。', move({ city: '上海', location: '家中客厅', action: '休息',
          mode: 'interrupt', activityMode: 'domestic', appearance: '米白针织衫和深蓝色牛仔裤' }));
        assert.match((await scene()).local_timestamp, /2026-12-27T13:00/);
        time('2026-12-27T13:01:00+08:00');
        await turn('去前滩太古里。', move({ operation: 'go_shopping', placeName: '前滩太古里' }));
        time('2026-12-27T13:02:00+08:00');
        await turn('已经到了吗？');
        assert.match((await scene()).location, /车厢/);
        time('2026-12-27T13:31:00+08:00');
        await turn('到哪儿了？看看有没有风衣。');
        const shopping = await scene();
        assert.equal(shopping.city_id, 'CN-310000');
        assert.equal(shopping.place?.name, '前滩太古里');
        time('2026-12-27T13:32:00+08:00');
      }
      const caption = '今天就这件。';
      const args = { mode: linked ? 'mirror' : 'direct', caption, resolution: '2K', aspectRatio: '3:4',
        ...(!linked && { setting: '公园' }) };
      const live = await turn('拍给我看看，配文“今天就这件。”',
        ...(linked ? [move({ operation: 'try_on', item: '橘色风衣' })] : []), cam(args));
      const messages = await history(MAIN);
      const last = messages.filter(m => m.role === 'assistant').at(-1);
      assert.equal(calls().length, 1, live?.text);
      const [request] = calls();
      assert.deepEqual({ ...request, prompt: '' }, { count: 1, same: true, resolution: '2K', aspectRatio: '3:4',
        model: 'synthetic', prompt: '' });
      assert.doesNotMatch(request.prompt, /今天就这件|USER\.md|IDENTITY\.md|PERSONA|TIMELINE|Shanghai|上海/);
      if (linked) assert.match(request.prompt, /橘色风衣/);
      else assert.match(request.prompt, /公园/);
      assert.equal(live.content.filter(p => p.text === caption).length, 1);
      assert.equal(last.content.filter(p => p.text === caption).length, 1);
      const messageText = msg => msg?.content?.filter?.(p => p.type === 'text').map(p => p.text).join('') ?? msg?.text ?? '';
      const failure = async (response, expected) => {
        const results = (await history(MAIN)).filter(m => m.role === 'toolResult' && m.toolName === 'stella_selfie');
        const latest = results.at(-1);
        assert.match(messageText(latest), expected);
        assert.match(messageText(response), expected, JSON.stringify(response));
      };
      const images = msg => msg?.content?.filter?.(p => p.type === 'image') ?? [];
      const [first] = images(live);
      assert.equal(images(live).length, 1);
      assert.equal(images(last).length, 1);
      assert.equal(first.mimeType, 'image/png');
      assert.ok(first.artifactId && first.artifactId === images(last)[0].artifactId);
      const originals = path.join(path.dirname(dir), 'state/media/outgoing/originals');
      const files = fs.readdirSync(originals);
      assert.equal(files.length, 1);
      assert.deepEqual(fs.readFileSync(path.join(originals, files[0])), png);
      if (linked) {
        const current = await scene();
        assert.match(current.appearance, /橘色风衣/);
        const before = calls().length;
        const denied = await turn('转场失败时不拍', move({ operation: 'travel', city: '虚构城' }),
          move({ location: '前往商场的路上', action: '改用普通通勤出发', activityMode: 'commute' }),
          cam({ mode: 'mirror' }));
        assert.equal(images(denied).length, 0);
        await failure(denied, /变更失败/);
        assert.equal(calls().length, before);
        assert.equal((await scene()).event_id, current.event_id);
        time('2026-12-27T13:33:00+08:00');
        const other = await turn('改试深蓝色再拍', move({ operation: 'try_on', item: '深蓝色风衣' }), cam({ mode: 'mirror' }));
        assert.equal(images(other).length, 1);
        assert.match(calls().at(-1).prompt, /深蓝色风衣/);
        assert.doesNotMatch(calls().at(-1).prompt, /橘色风衣/);
        if (mode === 'duo') await checkPurchase({ turn, time, scene });
        time('2026-12-27T13:34:00+08:00');
        await turn('还给店员，走到外面', move({ operation: 'leave_shop' }));
        const outside = await scene();
        assert.doesNotMatch(outside.appearance, /风衣/);
        const mirror = await turn('在外面镜拍', cam({ mode: 'mirror' }));
        await failure(mirror, /镜子/);
        assert.equal(calls().length, before + 1);
        const old = await turn('之前试橘色的样子', cam({ mode: 'mirror', intent: 'history', historyQuery: '试穿橘色风衣' }));
        assert.equal(images(old).length, 1);
        assert.match(calls().at(-1).prompt, /橘色风衣/);
        assert.equal((await scene()).event_id, outside.event_id);
        const ambiguous = await turn('那次风衣', cam({ intent: 'history', historyQuery: '试穿风衣' }));
        await failure(ambiguous, /不止一次/);
        assert.equal(calls().length, before + 2);
        if (mode === 'linked') await checkAtHome({ turn, time, scene, calls, images, failure });
      } else {
        const missing = await turn('现在的样子', cam({ mode: 'direct' }));
        assert.equal(images(missing).length, 0);
        const unsupported = await turn('换成不支持的比例', cam({ setting: '公园', aspectRatio: '1:1' }));
        assert.equal(images(unsupported).length, 0);
        assert.equal(calls().length, 1);
      }
      const previous = calls().length;
      fs.writeFileSync(path.join(dir, 'broken'), '');
      const failed = await turn('图片服务不可用', cam(linked ? { mode: 'direct' } : { setting: '公园' }));
      assert.equal(calls().length, previous + 1);
      await failure(failed, /生成未能完成/);
      assert.equal(images(failed).length, 0);
      const transcript = await history(MAIN);
      assert.equal(transcript.flatMap(images).length, previous);
      if (mode === 'linked') {
        fs.unlinkSync(path.join(dir, 'broken'));
        await checkDeliveryFailures({ workspace, calls, turn, images, failure, invoke });
      }
      const proof = { mode, images: previous, caption, originalBytes: png.length, identicalMediaId: true,
        execCalls: mock.requests.flatMap(req => req.toolCalls).filter(name => name === 'exec').length };
      assert.equal(proof.execCalls, 0);
      console.log(JSON.stringify(proof));
      return proof;
    },
  });
}
