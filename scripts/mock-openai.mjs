import http from 'node:http';

function modelText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => typeof part === 'string' ? part : part?.text || '').join('\n');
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

export async function startMockOpenAiServer(auxiliary) {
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
      const available = body.tools?.map(t => t.function?.name ?? t.name) ?? [];
      const messages = body.messages || [];
      const systemText = messages.filter(m => m.role === 'system').map(m => modelText(m.content)).join('\n');
      const responses = messages.filter(m => m.role === 'tool').map(m => modelText(m.content));
      // OpenClaw can append a separate system-prompt delta as a user-role
      // envelope after a workspace change. Keep only the actual turn input.
      const lastUser = messages.filter(m => m.role === 'user').map(m => modelText(m.content))
        .findLast(t => !(t.startsWith('OpenClaw runtime context:\nSystem prompt update.') &&
          t.trimEnd().endsWith('End OpenClaw runtime context.'))) ?? '';
      const response = { content: 'Test turn complete.', request: { systemText, lastUser, available, responses, toolCalls: [] } };
      if (!available.length && systemText.startsWith('Generate a concise session title')) {
        response.request.kind = 'title';
        response.content = 'Isolated test';
      } else if (available.length === 2 && available.includes('read') && available.includes('write')) {
        response.request.kind = 'maintenance';
        response.content = 'NO_REPLY';
      } else if (!available.length) {
        response.request.kind = 'auxiliary';
        response.content = await auxiliary?.(body) ?? 'No extra model requests expected.';
      } else {
        response.request.kind = 'main';
        const step = actions.shift();
        const action = typeof step === 'function' ? step(responses, messages) : step;
        if (action) {
          const { name, args } = action;
          response.content = '';
          response.toolCalls = [{ id: 'call_' + requests.length, type: 'function',
            function: { name, arguments: JSON.stringify(args) } }];
          response.request.toolCalls = [name];
        }
      }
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
