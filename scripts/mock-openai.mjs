import http from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';

function modelText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => typeof part === 'string' ? part : part?.text || '').join('\n');
}

async function reply(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const sys = messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => modelText(m.content)).join('\n');
  // The host may append a second user-role message with runtime updates after the real prompt.
  const turnStart = messages.findLastIndex(m => m.role === 'assistant') + 1;
  const userText = slice => slice.filter(m => m.role === 'user').map(m => modelText(m.content)).join('\n');
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const rawUserText = modelText(lastUser?.content);
  const cleanUserText = userText(messages.slice(turnStart)).replace(/\[TIMELINE_V3_CONTEXT\][\s\S]*?\[\/TIMELINE_V3_CONTEXT\]/g, '').trim();
  const isResolver = sys.includes('Timeline v3 unified temporal resolver');
  const isExtractor = sys.includes('background Timeline v3 lived-fact extractor');
  const isObservation = sys.includes('Determine just one ordinary activity');

  let content = '现在在家中书房看书。';
  let toolCalls = null;
  const early = { city: '京都', location: '街边', action: '已经到了京都街边', activity_mode: 'transition' };
  if (isObservation) {
    content = JSON.stringify({ request_type: 'now', action: 'generate_new_fact', generated_event: {
      location: '工作室窗边', action: '画版型草图', activity_mode: 'work_or_study', appearance: '浅灰针织衫和蓝色牛仔裤',
      location_props: ['草图', '铅笔'], estimated_duration_minutes: 20,
    } });
  } else if (isResolver) {
    content = JSON.stringify({ request_type: 'now', action: 'generate_new_fact', generated_event: early });
  } else if (isExtractor && rawUserText.includes('已经到了京都街边')) {
    content = JSON.stringify({ has_new_event: true, event: early });
  } else if (isExtractor) {
    await pause(500); // Verify non-blocking agent_end
    content = rawUserText.includes('阳台')
      ? JSON.stringify({
          has_new_event: true,
          event: {
            location: '家中阳台',
            city: '上海',
            action: '泡了一壶乌龙茶，吹了会儿风',
            activity_mode: 'leisure',
            appearance: '浅色针织家居服',
            emotion_primary: '惬意',
            lighting_hint: '暖橙色落日逆光',
            location_props: ['茶壶'],
            estimated_duration_minutes: 45,
          },
        })
      : JSON.stringify({ has_new_event: false });
  } else if (messages.at(-1)?.role === 'tool') {
    const last = messages.at(-1);
    const name = messages.findLast(m => m.tool_calls?.length)?.tool_calls?.at(-1)?.function?.name;
    // The host may ask for a final answer after a tool error. Preserve the actual failure.
    content = name === 'stella_selfie' ? modelText(last.content) : '好呀，我换件外套陪你去楼下公园散步。';
  } else if (cleanUserText.includes('模拟提前抵达')) {
    content = '已经到了京都街边。';
  } else if (cleanUserText.includes('陪我出去散步')) {
    content = '';
    toolCalls = [{
      id: `call_t_${Date.now()}`,
      type: 'function',
      function: {
        name: 'timeline_transition',
        arguments: JSON.stringify({
          location: '楼下公园',
          action: '陪用户散步',
          activityMode: 'exercise',
          appearance: '轻便外套和运动鞋',
          estimatedDurationMinutes: 30,
          mode: 'interrupt',
        }),
      },
    }];
  } else if (cleanUserText.includes('刚忙完去干嘛了')) {
    content = '刚去阳台泡了壶乌龙茶，吹了会儿风，整个人放松了不少。';
  }

  return {
    content, toolCalls,
    request: {
      kind: isObservation ? 'observation' : isExtractor ? 'extractor' : isResolver ? 'resolve' : 'main',
      systemText: sys,
      rawUserText,
      turnUserText: userText(messages.slice(turnStart)),
      priorUserText: userText(messages.slice(0, turnStart)),
      responseFormat: body.response_format ?? null,
      toolCalls: toolCalls?.map(t => t.function.name) ?? [],
    },
  };
}

function sendCompletion(res, body, { content, toolCalls }, id) {
  const common = { id, created: Math.floor(Date.now() / 1000), model: body.model || 'mock-main' };
  const message = toolCalls ? { role: 'assistant', content: null, tool_calls: toolCalls } : { role: 'assistant', content };
  const finish = toolCalls ? 'tool_calls' : 'stop';
  if (body.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    const chunk = (delta, reason) => {
      const choices = [{ index: 0, delta, finish_reason: reason }];
      res.write('data: ' + JSON.stringify({ ...common, object: 'chat.completion.chunk', choices }) + '\n\n');
    };
    if (toolCalls) message.tool_calls = toolCalls.map((call, index) => ({ index, ...call }));
    chunk(message, null);
    chunk({}, finish);
    res.end('data: [DONE]\n\n');
  } else {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      ...common, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }],
    }));
  }
}

export async function startMockOpenAiServer() {
  const requests = [];
  const actions = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.includes('/chat/completions')) {
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const response = await reply(body);
      const available = body.tools?.map(t => t.function?.name ?? t.name) ?? [];
      // Opening a Dashboard chat can ask for a title alongside the user turn.
      if (response.request.kind === 'main' && !available.length &&
          response.request.systemText.startsWith('Generate a concise session title') &&
          response.request.rawUserText.includes('"conversationLabelSource"')) {
        response.request.kind = 'title';
        response.content = '今日会话';
      }
      // During long WebChat runs the host can also run a memory-only turn.
      // It must not consume the next scripted action for the user's chat.
      if (response.request.kind === 'main' && available.length === 2 && available.includes('read') && available.includes('write')) {
        response.request.kind = 'maintenance';
        response.content = 'NO_REPLY';
        response.toolCalls = null;
      }
      if (response.request.kind === 'main' && actions.length) {
        const { name, args } = actions.shift();
        response.content = '';
        response.toolCalls = [{ id: 'call_' + requests.length, type: 'function',
          function: { name, arguments: JSON.stringify(args) } }];
        response.request.toolCalls = [name];
      }
      response.request.available = available;
      requests.push(response.request);
      sendCompletion(res, body, response, 'cmpl-' + requests.length);
    } catch {
      res.writeHead(400).end('Invalid mock request');
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    requests,
    actions,
    close: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}
