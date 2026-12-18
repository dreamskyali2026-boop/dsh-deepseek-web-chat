import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { apply, assistantText, findAssistantMessage, __test } from '../index.js';

const {
  ROUTE_PATH,
  MAX_TEXT_CHARS,
  handleMessageRequest,
  CHAT_ROUTE_PATH,
  FILE_ROUTE_PATH,
  MODELS_ROUTE_PATH,
  KEY_ROUTE_PATH,
  API_SYSTEM_PROMPT,
  normalizeChatPayload,
  buildUpstreamBody,
  normalizeApiKeyValue,
  normalizeCustomBaseUrl,
  customMessagesUrl,
  buildUpstreamRequest,
  toOpenAiMessages,
  toResponsesInput,
  payloadHasFileImages,
  normalizeImageBlock,
  handleFileUploadRequest,
  sniffImageMime,
  uploadFileName,
  MAX_UPLOAD_BYTES,
  MAX_IMAGE_BASE64_CHARS,
  MAX_SYSTEM_CHARS,
  openAiToAnthropicStream,
  responsesToAnthropicStream,
  mapOpenAiStop,
  handleChatRequest,
  handleModelsRequest,
  handleKeyRequest,
  handleProvidersRequest,
  handleInfoRequest,
  TITLE_ROUTE_PATH,
  handleTitleRequest,
  normalizeTitlePayload,
  buildTitleRequest,
  parseTitleResponse,
  normalizeTitleText,
  TITLE_SYSTEM_PROMPT,
  TITLE_STABILITY_PROMPT,
  HOST_VERSION,
} = __test;

function createHost(sessionQuery) {
  const routes = [];
  const effects = [];
  const ctx = {
    connection: {
      fetch: {
        register(route) {
          routes.push(route);
          return async () => {};
        },
      },
    },
    effect(callback, label) {
      effects.push(label);
      return callback();
    },
    get(name) {
      return name === 'sessionQuery' ? sessionQuery : undefined;
    },
  };
  apply(ctx);
  return { ctx, routes, effects };
}

function post(payload) {
  return new Request('http://127.0.0.1:3080' + ROUTE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

function assistantMessage(id, content, source = { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }) {
  return {
    type: 'assistant/message',
    seq: 7,
    time: 1761973200000,
    data: { turn: 1, step: 1, message: { id, content, source }, stream: [] },
  };
}

function queryFor(events, extras = {}) {
  return {
    observeSession: async () => ({
      header: { id: 'session-1' },
      events,
      [Symbol.dispose]() {},
    }),
    readTitle: async () => ({ title: '需求讨论', eventSeq: 3, updatedAt: 1, messageSeqs: [], source: { kind: 'user' } }),
    ...extras,
  };
}

test('host apply registers the authenticated routes once', () => {
  const { routes, effects } = createHost(undefined);
  assert.equal(routes.length, 8);
  assert.deepEqual(
    routes.map((route) => route.path),
    [
      '/api/deepseek-web-chat.message',
      CHAT_ROUTE_PATH,
      FILE_ROUTE_PATH,
      MODELS_ROUTE_PATH,
      KEY_ROUTE_PATH,
      __test.PROVIDERS_ROUTE_PATH,
      __test.INFO_ROUTE_PATH,
      TITLE_ROUTE_PATH,
    ],
  );
  assert.deepEqual(routes[0].methods, ['POST']);
  assert.equal(routes[0].requestBody, 'buffered');
  assert.equal(routes[1].requestBody, 'streaming');
  assert.deepEqual(routes[2].methods, ['POST']);
  assert.equal(routes[2].requestBody, 'buffered');
  assert.deepEqual(routes[3].methods, ['GET']);
  assert.deepEqual(routes[4].methods, ['GET', 'POST']);
  assert.deepEqual(routes[7].methods, ['POST']);
  assert.equal(routes[7].requestBody, 'buffered');
  for (const route of routes) assert.equal(typeof route.fetch, 'function');
  assert.deepEqual(effects, [
    'deepseek-web-chat: assistant message route',
    'deepseek-web-chat: api chat route',
    'deepseek-web-chat: api file upload route',
    'deepseek-web-chat: api models route',
    'deepseek-web-chat: api key route',
    'deepseek-web-chat: api providers route',
    'deepseek-web-chat: info route',
    'deepseek-web-chat: api title route',
  ]);
});

test('host route returns only visible text blocks of the addressed message', async () => {
  const events = [
    assistantMessage('m1', [
      { type: 'reasoning', text: '内部推理不应出现' },
      { type: 'text', text: '结论：可以。' },
      { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{}' },
      { type: 'text', text: '验证步骤见下。' },
    ]),
  ];
  const { routes } = createHost(queryFor(events));
  const response = await routes[0].fetch(post({ sessionId: 'session-1', messageId: 'm1' }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.text, '结论：可以。\n\n验证步骤见下。');
  assert.equal(body.truncated, false);
  assert.equal(body.chars, body.text.length);
  assert.equal(body.title, '需求讨论');
  assert.equal(body.model, 'deepseek-chat');
  assert.equal(body.provider, 'deepseek');
  assert.equal(body.time, 1761973200000);
});

test('host route truncates long replies and reports the full length', async () => {
  const long = 'x'.repeat(MAX_TEXT_CHARS + 50);
  const { routes } = createHost(queryFor([assistantMessage('m1', [{ type: 'text', text: long }])]));
  const body = await (await routes[0].fetch(post({ sessionId: 's', messageId: 'm1' }))).json();
  assert.equal(body.truncated, true);
  assert.equal(body.chars, long.length);
  assert.equal(body.text.length, MAX_TEXT_CHARS);
});

test('host route answers stable codes for missing and empty messages', async () => {
  const { routes } = createHost(queryFor([assistantMessage('m1', [{ type: 'text', text: 'hi' }])]));
  const missing = await routes[0].fetch(post({ sessionId: 's', messageId: 'other' }));
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'message-not-found');

  const { routes: emptyRoutes } = createHost(
    queryFor([assistantMessage('m2', [{ type: 'tool-call', id: 'c', name: 'read', arguments: '{}' }])]),
  );
  const emptyResponse = await emptyRoutes[0].fetch(post({ sessionId: 's', messageId: 'm2' }));
  assert.equal(emptyResponse.status, 404);
  assert.equal((await emptyResponse.json()).error, 'message-empty');
});

test('host route maps a missing session and a query failure to distinct statuses', async () => {
  const missingSession = {
    observeSession: async () => {
      const error = new Error('no such session');
      error.code = 'SESSION_QUERY_SESSION_NOT_FOUND';
      throw error;
    },
  };
  const { routes } = createHost(missingSession);
  const notFound = await routes[0].fetch(post({ sessionId: 's', messageId: 'm' }));
  assert.equal(notFound.status, 404);
  assert.equal((await notFound.json()).error, 'session-not-found');

  const broken = {
    observeSession: async () => {
      throw new Error('disk on fire');
    },
  };
  const { routes: brokenRoutes } = createHost(broken);
  const failed = await brokenRoutes[0].fetch(post({ sessionId: 's', messageId: 'm' }));
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).error, 'query-failed');
});

test('host route falls back to a persisted snapshot when the live observation fails', async () => {
  const events = [assistantMessage('m1', [{ type: 'text', text: 'archived reply' }])];
  const query = {
    observeSession: async () => {
      throw new Error('not live');
    },
    readSession: async () => ({ session: { id: 's' }, events }),
  };
  const { routes } = createHost(query);
  const response = await routes[0].fetch(post({ sessionId: 's', messageId: 'm1' }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).text, 'archived reply');
});

test('host route stays loaded without sessionQuery and rejects malformed requests', async () => {
  const { routes } = createHost(undefined);
  const unsupported = await routes[0].fetch(post({ sessionId: 's', messageId: 'm' }));
  assert.equal(unsupported.status, 503);
  assert.equal((await unsupported.json()).error, 'unsupported');

  for (const payload of ['not json', '[]', '{}', { sessionId: 'has space', messageId: 'm' }, { sessionId: 's' }]) {
    const response = await routes[0].fetch(post(payload));
    assert.equal(response.status, 400, 'rejects ' + String(typeof payload === 'string' ? payload : JSON.stringify(payload)));
    assert.equal((await response.json()).error, 'invalid-request');
  }
});

test('host route disposes the observation after reading', async () => {
  let disposed = 0;
  const events = [assistantMessage('m1', [{ type: 'text', text: 'ok' }])];
  const query = {
    observeSession: async () => ({
      header: { id: 's' },
      events,
      [Symbol.dispose]() {
        disposed += 1;
      },
    }),
  };
  const { routes } = createHost(query);
  await routes[0].fetch(post({ sessionId: 's', messageId: 'm1' }));
  assert.equal(disposed, 1);
});

test('findAssistantMessage prefers the newest duplicate and assistantText skips non-text blocks', () => {
  const events = [
    assistantMessage('m1', [{ type: 'text', text: 'old' }]),
    { type: 'user/message', seq: 8, time: 1, data: {} },
    assistantMessage('m1', [{ type: 'text', text: 'new' }]),
  ];
  const found = findAssistantMessage(events, 'm1');
  assert.equal(assistantText(found.message), 'new');
  assert.equal(findAssistantMessage([], 'm1'), null);

  assert.equal(
    assistantText({
      content: [
        { type: 'text', text: '  a  ' },
        { type: 'reasoning', text: 'r' },
        { type: 'text', text: '' },
        { type: 'text', text: 'b' },
      ],
    }),
    'a\n\nb',
  );
});

test('handleMessageRequest reads the request body defensively', async () => {
  const response = await handleMessageRequest(
    { get: () => undefined },
    new Request('http://127.0.0.1:3080' + ROUTE_PATH, { method: 'POST', body: '' }),
  );
  assert.equal(response.status, 400);
});

/* ------------------------- API chat mode (V2.5) ------------------------- */

function chatCtx(credentials) {
  return {
    get(name) {
      return name === 'credentials' ? credentials : undefined;
    },
  };
}

function chatPost(payload) {
  return new Request('http://127.0.0.1:3080' + CHAT_ROUTE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

function validChatPayload(extra = {}) {
  return {
    model: 'deepseek-flash',
    thinking: false,
    search: true,
    title: true,
    messages: [
      { role: 'latest_reminder', content: '2026-12-06,星期日,Web,中文' },
      { role: 'user', content: '你好' },
      { role: 'assistant', content: [{ type: 'text', text: '你好！' }] },
      { role: 'user', content: '再说一次' },
    ],
    ...extra,
  };
}

test('chat payload accepts text history and drops unknown fields', () => {
  const payload = normalizeChatPayload(validChatPayload({ system: 'ignored', safety_check: { level: 'low' } }));
  assert.equal(payload.model, 'deepseek-flash');
  assert.equal(payload.thinking, false);
  assert.equal(payload.search, true);
  assert.equal(payload.title, true);
  assert.equal(payload.messages.length, 4);
  assert.equal(payload.maxTokens, null);
});

test('chat payload rejects malformed envelopes before any network I/O', () => {
  assert.equal(normalizeChatPayload(null), null);
  assert.equal(normalizeChatPayload('x'), null);
  assert.equal(normalizeChatPayload([]), null);
  assert.equal(normalizeChatPayload(validChatPayload({ model: 'bad model!' })), null);
  assert.equal(normalizeChatPayload(validChatPayload({ messages: [] })), null);
  assert.equal(
    normalizeChatPayload(validChatPayload({ messages: [{ role: 'system', content: 'x' }] })),
    null,
  );
  assert.equal(
    normalizeChatPayload(
      validChatPayload({ messages: [{ role: 'user', content: [{ type: 'image', source: {} }] }] }),
    ),
    null,
  );
  assert.equal(
    normalizeChatPayload(
      validChatPayload({ messages: [{ role: 'user', content: 'x'.repeat(__test.MAX_CHAT_CHARS + 1) }] }),
    ),
    null,
  );
});

test('upstream body fixes the system prompt, safety level and tools', () => {
  const body = buildUpstreamBody(normalizeChatPayload(validChatPayload()));
  assert.equal(body.model, 'deepseek-flash');
  assert.equal(body.system, API_SYSTEM_PROMPT);
  assert.deepEqual(body.thinking, { type: 'disabled' });
  assert.deepEqual(body.safety_check, { level: 'high' });
  assert.deepEqual(body.tools, [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
    { type: 'deepseek_web_search', name: 'deepseek_web_search' },
  ]);
  assert.deepEqual(body.title, { enabled: true });
  assert.equal(body.stream, true);
  assert.equal('max_tokens' in body, false);

  const lean = buildUpstreamBody(normalizeChatPayload(validChatPayload({ search: false, title: false })));
  assert.deepEqual(lean.tools, [{ type: 'deepseek_read_url', name: 'deepseek_read_url' }]);
  assert.equal('title' in lean, false);
});

test('chat route answers key-missing and unsupported without calling upstream', async () => {
  const missing = await handleChatRequest(chatCtx({ resolve: async () => undefined }), chatPost(validChatPayload()));
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).error, 'key-missing');

  const unsupported = await handleChatRequest(chatCtx(undefined), chatPost(validChatPayload()));
  assert.equal(unsupported.status, 503);
  assert.equal((await unsupported.json()).error, 'unsupported');
});

test('chat route proxies the stream and forwards the shared key', async () => {
  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response('event: message_start\ndata: {"type":"message_start"}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  try {
    const response = await handleChatRequest(
      chatCtx({ resolve: async () => ({ value: 'sk-test', source: 'store' }) }),
      chatPost(validChatPayload()),
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    assert.equal(await response.text(), 'event: message_start\ndata: {"type":"message_start"}\n\n');
    assert.equal(captured.url, 'https://api.deepseek.com/anthropic/v1/messages');
    assert.equal(captured.init.headers['x-api-key'], 'sk-test');
    assert.equal(captured.init.redirect, 'error');
    const body = JSON.parse(captured.init.body);
    assert.equal(body.system, API_SYSTEM_PROMPT);
    assert.equal(body.stream, true);
    assert.deepEqual(body.title, { enabled: true });
  } finally {
    globalThis.fetch = original;
  }
});

test('chat route maps an upstream rejection onto a stable code', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { message: 'insufficient balance' } }), {
      status: 402,
      headers: { 'content-type': 'application/json' },
    });
  try {
    const response = await handleChatRequest(
      chatCtx({ resolve: async () => ({ value: 'sk-test' }) }),
      chatPost(validChatPayload()),
    );
    assert.equal(response.status, 402);
    const body = await response.json();
    assert.equal(body.error, 'quota');
    assert.equal(body.message, 'insufficient balance');
  } finally {
    globalThis.fetch = original;
  }
});

/* --------------------------- image attachments --------------------------- */

/** A valid 1x1 PNG, the smallest accepted inline image. */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');

function imageMessage(text, images) {
  return { role: 'user', content: [{ type: 'text', text }, ...images] };
}

test('chat payload accepts Files API and inline image blocks on user turns', () => {
  const payload = normalizeChatPayload(
    validChatPayload({
      messages: [
        { role: 'latest_reminder', content: '2026-12-06,星期日,Web,中文' },
        imageMessage('这两张图有什么不同？', [
          { type: 'image', source: { type: 'file', file_id: 'file-api-AbC123xy' } },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } },
        ]),
      ],
    }),
  );
  assert.notEqual(payload, null);
  assert.deepEqual(payload.messages[1].content, [
    { type: 'text', text: '这两张图有什么不同？' },
    { type: 'image', source: { type: 'file', file_id: 'file-api-AbC123xy' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } },
  ]);
  assert.equal(payloadHasFileImages(payload), true);
  assert.equal(payloadHasFileImages(normalizeChatPayload(validChatPayload())), false);
});

test('chat payload rejects malformed or unsupported image blocks', () => {
  const cases = [
    { type: 'image', source: { type: 'file', file_id: 'not-a-file-id' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: PNG_BASE64 } },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'not base64!' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    { type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } },
  ];
  for (const image of cases) {
    assert.equal(
      normalizeChatPayload(
        validChatPayload({ messages: [imageMessage('x', [image])] }),
      ),
      null,
      JSON.stringify(image),
    );
  }
  // Images are only valid on user turns; the API rejects them on assistant turns.
  assert.equal(
    normalizeChatPayload(
      validChatPayload({
        messages: [
          { role: 'user', content: 'x' },
          { role: 'assistant', content: [{ type: 'image', source: { type: 'file', file_id: 'file-api-AbC123xy' } }] },
        ],
      }),
    ),
    null,
  );
  // A custom endpoint has no Files API, so file references must be inline.
  assert.equal(
    normalizeChatPayload(
      customChat({ messages: [imageMessage('x', [{ type: 'image', source: { type: 'file', file_id: 'file-api-AbC123xy' } }])] }),
    ),
    null,
  );
  assert.equal(
    normalizeChatPayload(
      validChatPayload({
        messages: [
          imageMessage('x', [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(MAX_IMAGE_BASE64_CHARS + 4) } },
          ]),
        ],
      }),
    ),
    null,
  );
  assert.equal(normalizeImageBlock({ type: 'image', source: { type: 'file', file_id: 'file-api-AbC123xy' } }).source.type, 'file');
});

test('official upstream body keeps image blocks and file references set the beta header', async () => {
  const payload = normalizeChatPayload(
    validChatPayload({
      messages: [
        imageMessage('看图', [
          { type: 'image', source: { type: 'file', file_id: 'file-api-AbC123xy' } },
        ]),
        { role: 'assistant', content: [{ type: 'text', text: '看到了' }] },
        imageMessage('再看这张', [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } },
        ]),
      ],
    }),
  );
  const body = buildUpstreamBody(payload);
  assert.equal(body.messages[0].content[1].source.type, 'file');
  assert.equal(body.messages[2].content[1].source.type, 'base64');

  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response('event: message_stop\ndata: {"type":"message_stop"}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  try {
    await handleChatRequest(chatCtx({ resolve: async () => ({ value: 'sk-test' }) }), chatPost(payload));
    assert.equal(captured.init.headers['anthropic-beta'], 'files-api-2025-04-14');
    assert.equal(captured.init.headers['x-api-key'], 'sk-test');
  } finally {
    globalThis.fetch = original;
  }

  const textOnly = await (async () => {
    const originalFetch = globalThis.fetch;
    let seen = null;
    globalThis.fetch = async (url, init) => {
      seen = init;
      return new Response('event: message_stop\ndata: {"type":"message_stop"}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };
    try {
      await handleChatRequest(chatCtx({ resolve: async () => ({ value: 'sk-test' }) }), chatPost(validChatPayload()));
      return seen;
    } finally {
      globalThis.fetch = originalFetch;
    }
  })();
  assert.equal('anthropic-beta' in textOnly.headers, false);
});

test('custom image blocks map to each protocol and keep text-only shapes', () => {
  const messages = [
    { role: 'user', content: 'text only' },
    { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
    imageMessage('看图', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } }]),
  ];
  assert.deepEqual(toOpenAiMessages(messages), [
    { role: 'user', content: 'text only' },
    { role: 'assistant', content: 'answer' },
    {
      role: 'user',
      content: [
        { type: 'text', text: '看图' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,' + PNG_BASE64 } },
      ],
    },
  ]);
  assert.deepEqual(toResponsesInput(messages).slice(2), [
    {
      role: 'user',
      content: [
        { type: 'input_text', text: '看图' },
        { type: 'input_image', image_url: 'data:image/png;base64,' + PNG_BASE64 },
      ],
    },
  ]);

  const openai = buildUpstreamRequest(
    normalizeChatPayload(customChat({ messages: [messages[2]] })),
  );
  assert.equal(openai.protocol, 'openai');
  assert.equal(openai.body.messages[0].content[1].type, 'image_url');
  const anthropic = buildUpstreamRequest(
    normalizeChatPayload(customChat({ protocol: 'anthropic', messages: [messages[2]] })),
  );
  assert.equal(anthropic.body.messages[0].content[1].source.type, 'base64');
  const responses = buildUpstreamRequest(
    normalizeChatPayload(customChat({ protocol: 'openai-responses', messages: [messages[2]] })),
  );
  assert.equal(responses.body.input[0].content[1].type, 'input_image');
});

test('upload route sniffs the format, posts multipart and returns the file id', async () => {
  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return Response.json({
      id: 'file-api-Upload1234',
      type: 'file',
      size_bytes: PNG_BYTES.byteLength,
      created_at: '2026-12-08T00:00:00+00:00',
      filename: 'screenshot.png',
      mime_type: 'image/png',
    });
  };
  try {
    const response = await handleFileUploadRequest(
      chatCtx({ resolve: async () => ({ value: 'sk-test' }) }),
      new Request('http://127.0.0.1:3080' + FILE_ROUTE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'image/png', 'x-file-name': encodeURIComponent('截图 1.png') },
        body: PNG_BYTES,
      }),
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.id, 'file-api-Upload1234');
    assert.equal(body.name, '截图 1.png');
    assert.equal(captured.url, 'https://api.deepseek.com/anthropic/v1/files');
    assert.equal(captured.init.headers['x-api-key'], 'sk-test');
    assert.equal(captured.init.headers['anthropic-beta'], 'files-api-2025-04-14');
    assert.equal(captured.init.redirect, 'error');
    assert.ok(captured.init.body instanceof FormData);
    const part = captured.init.body.get('file');
    assert.equal(part.name, '截图 1.png');
    assert.equal(part.type, 'image/png');
    assert.equal((await part.arrayBuffer()).byteLength, PNG_BYTES.byteLength);
    assert.equal(captured.init.body.has('purpose'), false);
  } finally {
    globalThis.fetch = original;
  }
});

test('upload route rejects unsupported or empty images before calling upstream', async () => {
  const original = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    return Response.json({ id: 'file-api-Upload1234' });
  };
  try {
    const unsupported = await handleFileUploadRequest(
      chatCtx({ resolve: async () => ({ value: 'sk-test' }) }),
      new Request('http://127.0.0.1:3080' + FILE_ROUTE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: Buffer.from('<svg></svg>'),
      }),
    );
    assert.equal(unsupported.status, 400);
    assert.equal((await unsupported.json()).error, 'unsupported-image');

    const empty = await handleFileUploadRequest(
      chatCtx({ resolve: async () => ({ value: 'sk-test' }) }),
      new Request('http://127.0.0.1:3080' + FILE_ROUTE_PATH, { method: 'POST', body: '' }),
    );
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).error, 'invalid-request');

    const missingKey = await handleFileUploadRequest(
      chatCtx({ resolve: async () => undefined }),
      new Request('http://127.0.0.1:3080' + FILE_ROUTE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: PNG_BYTES,
      }),
    );
    assert.equal(missingKey.status, 401);
    assert.equal((await missingKey.json()).error, 'key-missing');
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('upload route retries once with the plugin key and maps failures', async () => {
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push(init.headers['x-api-key']);
    if (seen.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'invalid key' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }
    return Response.json({ id: 'file-api-Retry1234', type: 'file' });
  };
  try {
    const response = await handleFileUploadRequest(
      chatCtx(keyStore({ [__test.PLUGIN_KEY_RECORD]: { kind: 'api-key', key: 'sk-plugin' } })),
      new Request('http://127.0.0.1:3080' + FILE_ROUTE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'image/png', 'x-file-name': 'a.png' },
        body: PNG_BYTES,
      }),
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).id, 'file-api-Retry1234');
    assert.deepEqual(seen, ['sk-shared-key', 'sk-plugin']);
  } finally {
    globalThis.fetch = original;
  }

  const failing = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { message: 'too many uploads' } }), {
      status: 429,
      headers: { 'content-type': 'application/json' },
    });
  try {
    const response = await handleFileUploadRequest(
      chatCtx({ resolve: async () => ({ value: 'sk-test' }) }),
      new Request('http://127.0.0.1:3080' + FILE_ROUTE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: PNG_BYTES,
      }),
    );
    assert.equal(response.status, 429);
    const body = await response.json();
    assert.equal(body.error, 'rate-limited');
    assert.equal(body.message, 'too many uploads');
  } finally {
    globalThis.fetch = failing;
  }
});

test('image sniffing ignores names and upload names stay safe', () => {
  assert.equal(sniffImageMime(PNG_BYTES), 'image/png');
  assert.equal(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImageMime(Buffer.from('GIF89a....', 'ascii')), 'image/gif');
  assert.equal(sniffImageMime(Buffer.from('RIFF1234WEBPVP8 ', 'ascii')), 'image/webp');
  assert.equal(sniffImageMime(Buffer.from('not an image', 'ascii')), '');
  assert.equal(sniffImageMime(Buffer.alloc(0)), '');

  const nameFor = (raw) =>
    uploadFileName({ headers: { get: () => raw } }, 'image/png');
  assert.equal(nameFor(encodeURIComponent('截图 1.png')), '截图 1.png');
  assert.equal(nameFor(encodeURIComponent('../../evil.exe')), '.. .. evil.png');
  assert.equal(nameFor(''), 'image.png');
  assert.equal(nameFor(encodeURIComponent('scan-2026')), 'scan-2026.png');
  assert.equal(MAX_UPLOAD_BYTES, 24 * 1024 * 1024);
});


test('models route maps the official listing and never returns the key', async () => {
  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return Response.json({
      object: 'list',
      data: [
        {
          id: 'deepseek-flash',
          name: 'DeepSeek-V4.1-Flash',
          context_window: 1048576,
          max_output_tokens: 393216,
          effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
        },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ],
    });
  };
  try {
    const response = await handleModelsRequest(
      chatCtx({ resolve: async () => ({ value: 'sk-test' }) }),
      new Request('http://127.0.0.1:3080' + MODELS_ROUTE_PATH),
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.models.length, 2);
    assert.deepEqual(body.models[0], {
      id: 'deepseek-flash',
      name: 'DeepSeek-V4.1-Flash',
      contextWindow: 1048576,
      maxOutputTokens: 393216,
      efforts: ['low', 'high', 'max'],
      defaultEffort: 'high',
    });
    assert.equal(captured.url, 'https://api.deepseek.com/models');
    assert.equal(captured.init.headers.authorization, 'Bearer sk-test');
    assert.equal(JSON.stringify(body).includes('sk-test'), false);
  } finally {
    globalThis.fetch = original;
  }
});

test('key route reports configuration without exposing the value', async () => {
  const configured = await handleKeyRequest(
    chatCtx({ describe: async () => ({ configured: true, source: 'store', writable: true, masked: 'sk-…abcd' }) }),
  );
  const configuredBody = await configured.json();
  assert.equal(configuredBody.configured, true);
  assert.equal(configuredBody.source, 'shared');
  assert.equal(configuredBody.sharedConfigured, true);
  assert.equal(configuredBody.pluginConfigured, false);
  assert.equal(JSON.stringify(configuredBody).includes('sk-'), false);

  const absent = await handleKeyRequest(chatCtx(undefined));
  assert.equal((await absent.json()).supported, false);
});

/* ---------------------- plugin-owned key override ---------------------- */

function keyStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    resolve: async () => ({ value: 'sk-shared-key', source: 'store' }),
    describe: async () => ({ configured: true, source: 'store', writable: true }),
    readRecord: async (key) => map.get(key),
    describeRecord: async (key) => ({ configured: map.has(key), writable: true }),
    modifyRecord: async (key, mutate) => {
      const next = await mutate(map.get(key));
      if (next !== undefined) map.set(key, next);
      return next;
    },
    deleteRecord: async (key) => {
      map.delete(key);
    },
  };
}

function keyPost(payload) {
  return new Request('http://127.0.0.1:3080' + KEY_ROUTE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

test('key route stores, reports and clears a plugin-owned key', async () => {
  const credentials = keyStore();
  const ctx = chatCtx(credentials);
  const before = await (await handleKeyRequest(ctx, new Request('http://127.0.0.1:3080' + KEY_ROUTE_PATH))).json();
  assert.equal(before.source, 'shared');
  assert.equal(before.pluginConfigured, false);

  const saved = await (await handleKeyRequest(ctx, keyPost({ key: 'sk-plugin-123456' }))).json();
  assert.equal(saved.source, 'shared');
  assert.equal(saved.pluginConfigured, true);
  assert.equal(saved.sharedConfigured, true);
  assert.equal(saved.configured, true);
  assert.deepEqual(credentials.map.get('dsh-deepseek-web-chat/api-key'), {
    kind: 'api-key',
    key: 'sk-plugin-123456',
  });
  assert.equal(JSON.stringify(saved).includes('sk-plugin'), false);

  const cleared = await (await handleKeyRequest(ctx, keyPost({ clear: true }))).json();
  assert.equal(cleared.source, 'shared');
  assert.equal(credentials.map.has('dsh-deepseek-web-chat/api-key'), false);
});

test('official chat uses the Harness key and falls back to the plugin key', async () => {
  const credentials = keyStore({ 'dsh-deepseek-web-chat/api-key': { kind: 'api-key', key: 'sk-plugin-key' } });
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push(init.headers['x-api-key'] || init.headers.authorization);
    return new Response('data: {"type":"message_stop"}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  try {
    const response = await handleChatRequest(chatCtx(credentials), chatPost(validChatPayload()));
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ['sk-shared-key']);

    const pluginOnly = keyStore({ 'dsh-deepseek-web-chat/api-key': { kind: 'api-key', key: 'sk-plugin-key' } });
    pluginOnly.resolve = async () => {
      throw new Error('missing');
    };
    await handleChatRequest(chatCtx(pluginOnly), chatPost(validChatPayload()));
    assert.deepEqual(seen, ['sk-shared-key', 'sk-plugin-key']);
  } finally {
    globalThis.fetch = original;
  }
});

test('official chat retries a rejected Harness key with the plugin key', async () => {
  const credentials = keyStore({ 'dsh-deepseek-web-chat/api-key': { kind: 'api-key', key: 'sk-plugin-key' } });
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const key = init.headers['x-api-key'];
    seen.push(key);
    if (key === 'sk-shared-key') {
      return Response.json({ error: { message: 'invalid api key' } }, { status: 401 });
    }
    return new Response('data: {"type":"message_stop"}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  try {
    const response = await handleChatRequest(chatCtx(credentials), chatPost(validChatPayload()));
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ['sk-shared-key', 'sk-plugin-key']);
  } finally {
    globalThis.fetch = original;
  }
});

test('key route rejects malformed keys and a service without records', async () => {
  const credentials = keyStore();
  const ctx = chatCtx(credentials);
  for (const key of ['short', 'has space', 'x'.repeat(201), null]) {
    const response = await handleKeyRequest(ctx, keyPost({ key }));
    assert.equal(response.status, 400, 'rejects ' + String(key));
    assert.equal((await response.json()).error, 'invalid-key');
  }
  assert.equal(normalizeApiKeyValue('  sk-abc12345  '), 'sk-abc12345');
  assert.equal(normalizeApiKeyValue('bad key'), '');
  assert.equal(normalizeApiKeyValue(42), '');

  const limited = { describe: async () => ({ configured: true }) };
  const unsupported = await handleKeyRequest(chatCtx(limited), keyPost({ key: 'sk-12345678' }));
  assert.equal(unsupported.status, 503);
  assert.equal((await unsupported.json()).error, 'unsupported');
});

/* ------------------------- custom endpoint ------------------------- */

function customChat(extra = {}) {
  return validChatPayload({
    endpoint: 'custom',
    baseUrl: 'https://relay.example/v1',
    protocol: 'openai',
    model: 'relay-model',
    thinking: true,
    search: true,
    title: true,
    ...extra,
  });
}

async function readSseFrames(body) {
  const text = await new Response(body).text();
  return text
    .split('\n\n')
    .filter((block) => block.trim() !== '')
    .map((block) => {
      const lines = block.split('\n');
      const event = lines.find((line) => line.startsWith('event:'))?.slice(6).trim();
      const data = lines.find((line) => line.startsWith('data:'))?.slice(5).trim();
      return { event, data: JSON.parse(data) };
    });
}

test('custom base URLs are normalized and unsafe forms are rejected', () => {
  assert.equal(normalizeCustomBaseUrl(' https://relay.example/v1/ '), 'https://relay.example/v1');
  assert.equal(normalizeCustomBaseUrl('http://localhost:8080/v1'), 'http://localhost:8080/v1');
  assert.equal(normalizeCustomBaseUrl('https://relay.example'), 'https://relay.example');
  assert.equal(normalizeCustomBaseUrl('ftp://relay.example/v1'), null);
  assert.equal(normalizeCustomBaseUrl('https://user:pass@relay.example/v1'), null);
  assert.equal(normalizeCustomBaseUrl('https://relay.example/v1?x=1'), null);
  assert.equal(normalizeCustomBaseUrl('https://relay.example/v1#x'), null);
  assert.equal(normalizeCustomBaseUrl('not a url'), null);
  assert.equal(normalizeCustomBaseUrl('https://'), null);
  assert.equal(normalizeCustomBaseUrl(null), null);
});

test('custom messages URLs follow the selected protocol', () => {
  assert.equal(customMessagesUrl('https://relay.example/v1', 'openai'), 'https://relay.example/v1/chat/completions');
  assert.equal(customMessagesUrl('https://relay.example', 'openai'), 'https://relay.example/v1/chat/completions');
  assert.equal(
    customMessagesUrl('https://relay.example/chat/completions', 'openai'),
    'https://relay.example/chat/completions',
  );
  assert.equal(customMessagesUrl('https://relay.example', 'anthropic'), 'https://relay.example/v1/messages');
  assert.equal(customMessagesUrl('https://relay.example/v1', 'anthropic'), 'https://relay.example/v1/messages');
  assert.equal(
    customMessagesUrl('https://relay.example/anthropic/v1', 'anthropic'),
    'https://relay.example/anthropic/v1/messages',
  );
  assert.equal(customMessagesUrl('https://relay.example/messages', 'anthropic'), 'https://relay.example/messages');
});

test('custom payloads require a URL and keep thinking/search but not the title extension', () => {
  const payload = normalizeChatPayload(customChat());
  assert.equal(payload.providerId, '__legacy');
  assert.equal(payload.baseUrl, 'https://relay.example/v1');
  assert.equal(payload.protocol, 'openai');
  assert.equal(payload.thinking, true);
  assert.equal(payload.search, true);
  assert.equal(payload.title, false);
  assert.equal(normalizeChatPayload(customChat({ baseUrl: 'ftp://x.example' })), null);
  assert.equal(normalizeChatPayload(customChat({ protocol: 'anthropic' })).protocol, 'anthropic');
});

test('custom requests drop reminders and DeepSeek-only fields', () => {
  const openai = buildUpstreamRequest(normalizeChatPayload(customChat({ thinking: false, search: false })));
  assert.equal(openai.url, 'https://relay.example/v1/chat/completions');
  assert.equal(openai.protocol, 'openai');
  assert.deepEqual(openai.body, {
    model: 'relay-model',
    messages: [
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '你好！' },
      { role: 'user', content: '再说一次' },
    ],
    stream: true,
    reasoning_effort: 'none',
  });

  const anthropic = buildUpstreamRequest(
    normalizeChatPayload(
      customChat({ protocol: 'anthropic', baseUrl: 'https://relay.example', thinking: false, search: false }),
    ),
  );
  assert.equal(anthropic.url, 'https://relay.example/v1/messages');
  assert.equal('system' in anthropic.body, false);
  assert.equal('safety_check' in anthropic.body, false);
  assert.equal('tools' in anthropic.body, false);
  assert.equal('title' in anthropic.body, false);
  assert.deepEqual(anthropic.body.thinking, { type: 'disabled' });
  assert.equal(anthropic.body.messages.length, 3);
  assert.equal(anthropic.body.max_tokens, 8192);
});

test('custom thinking and search map to each protocol fields', () => {
  const openai = buildUpstreamRequest(normalizeChatPayload(customChat({ thinking: true, search: true })));
  assert.equal(openai.body.reasoning_effort, 'high');
  assert.deepEqual(openai.body.web_search_options, {});

  const responses = buildUpstreamRequest(
    normalizeChatPayload(customChat({ protocol: 'openai-responses', thinking: true, search: true })),
  );
  assert.deepEqual(responses.body.reasoning, { effort: 'high' });
  assert.deepEqual(responses.body.tools, [{ type: 'web_search' }]);

  const anthropic = buildUpstreamRequest(
    normalizeChatPayload(customChat({ protocol: 'anthropic', thinking: true, search: true })),
  );
  assert.deepEqual(anthropic.body.thinking, { type: 'enabled', budget_tokens: 2048 });
  assert.deepEqual(anthropic.body.output_config, { effort: 'high' });
  assert.deepEqual(anthropic.body.tools, [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }]);
});

test('reasoningEffort accepts low/high/max and off, and migrates the thinking flag', () => {
  const max = normalizeChatPayload(validChatPayload({ thinking: false, reasoningEffort: 'max' }));
  assert.equal(max.thinking, true);
  assert.equal(max.reasoningEffort, 'max');
  const off = normalizeChatPayload(validChatPayload({ thinking: true, reasoningEffort: 'off' }));
  assert.equal(off.thinking, false);
  assert.equal(off.reasoningEffort, 'off');
  assert.equal(normalizeChatPayload(validChatPayload({ thinking: true })).reasoningEffort, 'high');
  assert.equal(normalizeChatPayload(validChatPayload({ thinking: false })).reasoningEffort, 'off');
  assert.equal(normalizeChatPayload(validChatPayload({ reasoningEffort: 'medium' })).reasoningEffort, 'off');
  assert.equal(normalizeChatPayload(validChatPayload({ thinking: true, reasoningEffort: 'bogus' })).reasoningEffort, 'high');
  const legacyBody = buildUpstreamBody(normalizeChatPayload(validChatPayload({ thinking: true })));
  assert.deepEqual(legacyBody.output_config, { effort: 'high' });
});

test('official output_config.effort is sent only while thinking is enabled', () => {
  for (const effort of ['low', 'high', 'max']) {
    const body = buildUpstreamBody(normalizeChatPayload(validChatPayload({ reasoningEffort: effort })));
    assert.deepEqual(body.thinking, { type: 'enabled' });
    assert.deepEqual(body.output_config, { effort });
  }
  const off = buildUpstreamBody(normalizeChatPayload(validChatPayload({ reasoningEffort: 'off' })));
  assert.deepEqual(off.thinking, { type: 'disabled' });
  assert.equal('output_config' in off, false);
});

test('custom protocols forward the selected reasoning level', () => {
  const openai = buildUpstreamRequest(
    normalizeChatPayload(customChat({ protocol: 'openai', thinking: false, reasoningEffort: 'max', search: false })),
  );
  assert.equal(openai.body.reasoning_effort, 'max');

  const responses = buildUpstreamRequest(
    normalizeChatPayload(customChat({ protocol: 'openai-responses', thinking: false, reasoningEffort: 'low', search: false })),
  );
  assert.deepEqual(responses.body.reasoning, { effort: 'low' });

  const anthropic = buildUpstreamRequest(
    normalizeChatPayload(customChat({ protocol: 'anthropic', thinking: false, reasoningEffort: 'max', search: false })),
  );
  assert.deepEqual(anthropic.body.thinking, { type: 'enabled', budget_tokens: 2048 });
  assert.deepEqual(anthropic.body.output_config, { effort: 'max' });
});

test('a custom endpoint is told explicitly to skip thinking when the switch is off', () => {
  // Gateways such as token.cvte.com reason by default, so "off" has to be a
  // value in the request body instead of an omitted field.
  const openai = buildUpstreamRequest(normalizeChatPayload(customChat({ protocol: 'openai', thinking: false })));
  assert.equal(openai.body.reasoning_effort, 'none');

  const responses = buildUpstreamRequest(
    normalizeChatPayload(customChat({ protocol: 'openai-responses', thinking: false })),
  );
  assert.deepEqual(responses.body.reasoning, { effort: 'none' });

  const anthropic = buildUpstreamRequest(
    normalizeChatPayload(customChat({ protocol: 'anthropic', thinking: false })),
  );
  assert.deepEqual(anthropic.body.thinking, { type: 'disabled' });
});

test('a custom endpoint never receives the shared DeepSeek key', async () => {
  const original = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const sharedOnly = keyStore();
    sharedOnly.readRecord = async () => undefined;
    const missing = await handleChatRequest(chatCtx(sharedOnly), chatPost(customChat()));
    assert.equal(missing.status, 401);
    assert.equal((await missing.json()).error, 'key-missing');
    assert.equal(called, 0);

    const withPlugin = keyStore({ 'dsh-deepseek-web-chat/api-key': { kind: 'api-key', key: 'sk-plugin' } });
    let captured = null;
    globalThis.fetch = async (url, init) => {
      captured = { url, init };
      return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const response = await handleChatRequest(chatCtx(withPlugin), chatPost(customChat()));
    assert.equal(response.status, 200);
    assert.equal(captured.url, 'https://relay.example/v1/chat/completions');
    assert.equal(captured.init.headers.authorization, 'Bearer sk-plugin');
    assert.equal('x-api-key' in captured.init.headers, false);
  } finally {
    globalThis.fetch = original;
  }
});

test('OpenAI SSE is rewritten into Anthropic events for the client', async () => {
  const encoder = new TextEncoder();
  const upstream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"先想"},"finish_reason":null}]}\n\n'));
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"答"},"finish_reason":null}]}\n\n'));
      controller.enqueue(
        encoder.encode(
          'data: {"choices":[{"delta":{"content":"案"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n',
        ),
      );
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  const frames = await readSseFrames(openAiToAnthropicStream(upstream));
  assert.deepEqual(
    frames.map((frame) => frame.data.type),
    [
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_start',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ],
  );
  assert.equal(frames[1].data.content_block.type, 'thinking');
  assert.equal(frames[2].data.delta.thinking, '先想');
  assert.equal(frames[4].data.delta.text, '答');
  assert.equal(frames[5].data.delta.text, '案');
  assert.equal(frames[8].data.delta.stop_reason, 'end_turn');
  assert.deepEqual(frames[8].data.usage, { input_tokens: 3, output_tokens: 2 });
  assert.equal(mapOpenAiStop('length'), 'max_tokens');
  assert.equal(mapOpenAiStop('content_filter'), 'refusal');
  assert.equal(mapOpenAiStop('stop'), 'end_turn');
});

/* ------------------------- Responses API protocol ------------------------- */

test('Responses API URLs and bodies use /responses and input', () => {
  assert.equal(customMessagesUrl('https://relay.example/v1', 'openai-responses'), 'https://relay.example/v1/responses');
  assert.equal(customMessagesUrl('https://relay.example', 'openai-responses'), 'https://relay.example/v1/responses');
  assert.equal(
    customMessagesUrl('https://relay.example/responses', 'openai-responses'),
    'https://relay.example/responses',
  );
  const payload = normalizeChatPayload(
    customChat({ protocol: 'openai-responses', baseUrl: 'https://relay.example/v1', model: 'gpt-5', thinking: false, search: false }),
  );
  assert.equal(payload.protocol, 'openai-responses');
  const spec = buildUpstreamRequest(payload);
  assert.equal(spec.url, 'https://relay.example/v1/responses');
  assert.equal(spec.protocol, 'openai-responses');
  assert.deepEqual(spec.body, {
    model: 'gpt-5',
    input: [
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '你好！' },
      { role: 'user', content: '再说一次' },
    ],
    stream: true,
    reasoning: { effort: 'none' },
  });
});

test('Responses API SSE is rewritten into Anthropic events', async () => {
  const encoder = new TextEncoder();
  const upstream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('event: response.created\ndata: {"type":"response.created","response":{}}\n\n'));
      controller.enqueue(
        encoder.encode(
          'event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"想"}\n\n',
        ),
      );
      controller.enqueue(
        encoder.encode(
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"你"}\n\n',
        ),
      );
      controller.enqueue(
        encoder.encode(
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"好"}\n\n',
        ),
      );
      controller.enqueue(
        encoder.encode(
          'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":4,"output_tokens":2}}}\n\n',
        ),
      );
      controller.close();
    },
  });
  const frames = await readSseFrames(responsesToAnthropicStream(upstream));
  assert.deepEqual(
    frames.map((frame) => frame.data.type),
    [
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_start',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ],
  );
  assert.equal(frames[1].data.content_block.type, 'thinking');
  assert.equal(frames[2].data.delta.thinking, '想');
  assert.equal(frames[4].data.delta.text, '你');
  assert.deepEqual(frames[8].data.usage, { input_tokens: 4, output_tokens: 2 });
  assert.equal(frames[8].data.delta.stop_reason, 'end_turn');
});

test('Responses API incomplete streams map to max_tokens and failures to errors', async () => {
  const encoder = new TextEncoder();
  const incomplete = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode('event: response.output_text.done\ndata: {"type":"response.output_text.done","text":"截断"}\n\n'),
      );
      controller.enqueue(
        encoder.encode(
          'event: response.incomplete\ndata: {"type":"response.incomplete","response":{"usage":{"input_tokens":1,"output_tokens":3},"incomplete_details":{"reason":"max_output_tokens"}}}\n\n',
        ),
      );
      controller.close();
    },
  });
  const frames = await readSseFrames(responsesToAnthropicStream(incomplete));
  const text = frames.find((frame) => frame.data.type === 'content_block_delta').data.delta.text;
  assert.equal(text, '截断');
  assert.equal(frames[frames.length - 2].data.delta.stop_reason, 'max_tokens');

  const failed = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode('event: response.failed\ndata: {"type":"response.failed","response":{"error":{"message":"boom"}}}\n\n'),
      );
      controller.close();
    },
  });
  const failedFrames = await readSseFrames(responsesToAnthropicStream(failed));
  assert.equal(failedFrames[0].event, 'error');
  assert.equal(failedFrames[0].data.error.message, 'boom');
});

test('Responses API requests use Bearer auth and the custom URL', async () => {
  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const credentials = keyStore({ 'dsh-deepseek-web-chat/api-key': { kind: 'api-key', key: 'sk-plugin' } });
    const response = await handleChatRequest(
      chatCtx(credentials),
      chatPost(customChat({ protocol: 'openai-responses', baseUrl: 'https://relay.example/v1', model: 'gpt-5' })),
    );
    assert.equal(response.status, 200);
    assert.equal(captured.url, 'https://relay.example/v1/responses');
    assert.equal(captured.init.headers.authorization, 'Bearer sk-plugin');
    assert.equal(JSON.parse(captured.init.body).input.length, 3);
  } finally {
    globalThis.fetch = original;
  }
});

/* ------------------------- provider registry ------------------------- */

function providerStore() {
  const records = new Map();
  const credentials = {
    records,
    readRecord: async (key) => records.get(key),
    describeRecord: async (key) => ({ configured: records.has(key), writable: true }),
    modifyRecord: async (key, mutate) => {
      const next = await mutate(records.get(key));
      if (next !== undefined) records.set(key, next);
      return next;
    },
    deleteRecord: async (key) => {
      records.delete(key);
    },
    resolve: async () => ({ value: 'sk-shared' }),
    describe: async () => ({ configured: true, source: 'store' }),
  };
  return credentials;
}

function providersPost(payload) {
  return new Request('http://127.0.0.1:3080' + __test.PROVIDERS_ROUTE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

test('provider registry saves, lists and deletes providers without leaking keys', async () => {
  const credentials = providerStore();
  const ctx = chatCtx(credentials);
  const save = await handleProvidersRequest(
    ctx,
    providersPost({
      name: '我的中转',
      baseUrl: 'https://relay.example/v1',
      protocol: 'openai-responses',
      models: 'relay-a, relay-b',
      key: 'sk-provider-123456',
    }),
  );
  assert.equal(save.status, 200);
  const savedBody = await save.json();
  assert.equal(savedBody.providers.length, 1);
  assert.equal(savedBody.providers[0].name, '我的中转');
  assert.equal(savedBody.providers[0].baseUrl, 'https://relay.example/v1');
  assert.equal(savedBody.providers[0].protocol, 'openai-responses');
  assert.deepEqual(savedBody.providers[0].models, ['relay-a', 'relay-b']);
  assert.equal(savedBody.providers[0].keyConfigured, true);
  const id = savedBody.providers[0].id;
  assert.match(id, /^p-/);
  assert.equal(JSON.stringify(savedBody).includes('sk-provider'), false);

  const listed = await (await handleProvidersRequest(ctx, new Request('http://x' + __test.PROVIDERS_ROUTE_PATH))).json();
  assert.equal(listed.providers.length, 1);
  assert.deepEqual(credentials.records.get('dsh-deepseek-web-chat/provider-' + id), {
    kind: 'api-key',
    key: 'sk-provider-123456',
  });

  const update = await (
    await handleProvidersRequest(ctx, providersPost({ id, name: '改名', baseUrl: 'https://relay.example/v2', models: 'relay-c' }))
  ).json();
  assert.equal(update.providers[0].name, '改名');
  assert.deepEqual(update.providers[0].models, ['relay-c']);

  const removed = await (await handleProvidersRequest(ctx, providersPost({ action: 'delete', id }))).json();
  assert.equal(removed.providers.length, 0);
  assert.equal(credentials.records.has('dsh-deepseek-web-chat/provider-' + id), false);
});

test('provider registry rejects bad input and caps the list', async () => {
  const credentials = providerStore();
  const ctx = chatCtx(credentials);
  const bad = [
    { name: '', baseUrl: 'https://relay.example', protocol: 'openai' },
    { name: 'x', baseUrl: 'ftp://relay.example', protocol: 'openai' },
    { name: 'x', baseUrl: 'https://relay.example', protocol: 'openai', key: 'bad key' },
    { name: 'x', baseUrl: 'https://relay.example', protocol: 'openai', id: 'nope' },
  ];
  for (const payload of bad) {
    const response = await handleProvidersRequest(ctx, providersPost(payload));
    assert.equal(response.status, 400, JSON.stringify(payload));
  }
  for (let index = 0; index < 20; index += 1) {
    const response = await handleProvidersRequest(
      ctx,
      providersPost({ name: 'p' + index, baseUrl: 'https://relay.example', protocol: 'openai' }),
    );
    assert.equal(response.status, 200);
  }
  const overflow = await handleProvidersRequest(
    ctx,
    providersPost({ name: 'overflow', baseUrl: 'https://relay.example', protocol: 'openai' }),
  );
  assert.equal(overflow.status, 400);
  assert.equal((await overflow.json()).error, 'provider-limit');
});

test('chat uses a stored provider URL, protocol and its own key', async () => {
  const credentials = providerStore();
  const ctx = chatCtx(credentials);
  const saved = await (
    await handleProvidersRequest(
      ctx,
      providersPost({
        name: '我的中转',
        baseUrl: 'https://relay.example/v1',
        protocol: 'openai-responses',
        models: 'relay-a',
        key: 'sk-provider-123456',
      }),
    )
  ).json();
  const providerId = saved.providers[0].id;

  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const response = await handleChatRequest(
      ctx,
      chatPost(
        validChatPayload({
          providerId,
          model: 'relay-a',
          thinking: false,
          search: false,
        }),
      ),
    );
    assert.equal(response.status, 200);
    assert.equal(captured.url, 'https://relay.example/v1/responses');
    assert.equal(captured.init.headers.authorization, 'Bearer sk-provider-123456');
    const body = JSON.parse(captured.init.body);
    assert.equal(body.model, 'relay-a');
    assert.equal(Array.isArray(body.input), true);

    const unknown = await handleChatRequest(
      ctx,
      chatPost(validChatPayload({ providerId: 'p-unknown', model: 'relay-a' })),
    );
    assert.equal(unknown.status, 400);
    assert.equal((await unknown.json()).error, 'unknown-provider');
  } finally {
    globalThis.fetch = original;
  }
});

test('a custom provider request carries the client system note per protocol', () => {
  const base = {
    model: 'relay-model',
    messages: [{ role: 'user', content: 'hi' }],
    system: '当前日期：2026-12-07（星期日）',
  };
  const anthropic = buildUpstreamRequest({
    ...base,
    providerId: '__legacy',
    baseUrl: 'https://relay.example/v1',
    protocol: 'anthropic',
  });
  assert.equal(anthropic.body.system, '当前日期：2026-12-07（星期日）');

  const openai = buildUpstreamRequest({
    ...base,
    providerId: '__legacy',
    baseUrl: 'https://relay.example/v1',
    protocol: 'openai',
  });
  assert.deepEqual(openai.body.messages[0], { role: 'system', content: '当前日期：2026-12-07（星期日）' });

  const responses = buildUpstreamRequest({
    ...base,
    providerId: '__legacy',
    baseUrl: 'https://relay.example/v1',
    protocol: 'openai-responses',
  });
  assert.equal(responses.body.instructions, '当前日期：2026-12-07（星期日）');

  const official = buildUpstreamRequest({ ...base, providerId: 'official' }, null);
  assert.equal(JSON.stringify(official.body).includes('当前日期'), false);

  const payload = normalizeChatPayload({
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'hi' }],
    system: 'x'.repeat(MAX_SYSTEM_CHARS + 1),
  });
  assert.equal(payload.system, '');
  assert.equal(normalizeChatPayload({ model: 'deepseek-flash', messages: [{ role: 'user', content: 'hi' }], system: '  ok  ' }).system, 'ok');
});

test('info route reports the Host version and matches package.json', async () => {
  const response = handleInfoRequest();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.version, HOST_VERSION);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(HOST_VERSION, pkg.version);
});

test('host rejects an overlong system note', () => {
  const payload = normalizeChatPayload({
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'hi' }],
    system: '好'.repeat(2001),
  });
  assert.equal(payload.system, '');
});

/* ------------------------- follow-along titles ------------------------- */

function titlePost(payload) {
  return new Request('http://127.0.0.1:3080' + TITLE_ROUTE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

function validTitlePayload(extra = {}) {
  return {
    providerId: 'official',
    model: 'deepseek-flash',
    currentTitle: '',
    messages: [
      { turn: 1, text: '广州这几天天气怎么样？' },
      { turn: 2, text: '今天几号' },
    ],
    ...extra,
  };
}

function titleProviderStore(protocol = 'openai-responses', baseUrl = 'https://relay.example/v1') {
  return keyStore({
    'dsh-deepseek-web-chat/providers': {
      kind: 'grant',
      payload: {
        providers: [{ id: 'p-cvte', name: 'CVTE', baseUrl, protocol, models: ['deepseek-flash'] }],
      },
    },
    'dsh-deepseek-web-chat/provider-p-cvte': { kind: 'api-key', key: 'sk-provider-key' },
  });
}

test('title text keeps one plain line and drops wrappers', () => {
  assert.equal(normalizeTitleText('**广州天气**'), '广州天气');
  assert.equal(normalizeTitleText('标题：广州天气\n说明'), '广州天气');
  assert.equal(normalizeTitleText('“广州天气”'), '广州天气');
  assert.equal(normalizeTitleText('  \n\n'), '');
  assert.equal(normalizeTitleText('x'.repeat(200)).length, 80);
  assert.equal(normalizeTitleText(null), '');
  assert.equal(normalizeTitleText('第一行\n第二行'), '第一行');
});

test('title payload accepts the bounded envelope and rejects malformed input', () => {
  const payload = normalizeTitlePayload(validTitlePayload({ unknown: true }));
  assert.equal(payload.providerId, 'official');
  assert.equal(payload.model, 'deepseek-flash');
  assert.deepEqual(payload.messages.map((message) => message.turn), [1, 2]);
  assert.equal('unknown' in payload, false);

  assert.equal(normalizeTitlePayload(null), null);
  assert.equal(normalizeTitlePayload('x'), null);
  assert.equal(normalizeTitlePayload([]), null);
  assert.equal(normalizeTitlePayload(validTitlePayload({ model: 'bad model!' })), null);
  assert.equal(normalizeTitlePayload(validTitlePayload({ providerId: '__legacy' })), null);
  assert.equal(normalizeTitlePayload(validTitlePayload({ providerId: 'p-ok' })).providerId, 'p-ok');
  assert.equal(normalizeTitlePayload(validTitlePayload({ messages: [] })), null);
  assert.equal(normalizeTitlePayload(validTitlePayload({ messages: [{ turn: 1, text: '' }] })), null);
  assert.equal(normalizeTitlePayload(validTitlePayload({ messages: [{ turn: 1, text: 'x'.repeat(2001) }] })), null);
  assert.equal(
    normalizeTitlePayload(
      validTitlePayload({
        messages: Array.from({ length: 17 }, (_, index) => ({ turn: index + 1, text: '你好' })),
      }),
    ),
    null,
  );
});

test('title request frames the messages and anchors an existing title', () => {
  const fresh = buildTitleRequest(normalizeTitlePayload(validTitlePayload()), null);
  assert.equal(fresh.url, 'https://api.deepseek.com/anthropic/v1/messages');
  assert.equal(fresh.protocol, 'anthropic');
  assert.equal(fresh.body.system, TITLE_SYSTEM_PROMPT);
  assert.equal(fresh.body.stream, false);
  assert.equal(fresh.body.max_tokens, 512);
  assert.match(fresh.body.messages[0].content, /Generate the session title/);
  assert.match(fresh.body.messages[0].content, /广州这几天天气怎么样/);

  const anchored = buildTitleRequest(
    normalizeTitlePayload(validTitlePayload({ currentTitle: '广州天气' })),
    null,
  );
  assert.match(anchored.body.system, /currentTitle/);
  assert.equal(anchored.body.system, TITLE_SYSTEM_PROMPT + '\n' + TITLE_STABILITY_PROMPT);
  assert.match(anchored.body.messages[0].content, /"currentTitle":"广州天气"/);
});

test('title request maps each custom protocol to its own shape', () => {
  const payload = normalizeTitlePayload(validTitlePayload({ providerId: 'p-cvte', model: 'deepseek-flash' }));

  const openai = buildTitleRequest(payload, { baseUrl: 'https://relay.example/v1', protocol: 'openai' });
  assert.equal(openai.url, 'https://relay.example/v1/chat/completions');
  assert.deepEqual(openai.body.messages[0].role, 'system');
  assert.equal(openai.body.stream, false);
  assert.equal(openai.body.max_tokens, 512);

  const responses = buildTitleRequest(payload, { baseUrl: 'https://relay.example/v1', protocol: 'openai-responses' });
  assert.equal(responses.url, 'https://relay.example/v1/responses');
  assert.equal(responses.body.instructions, TITLE_SYSTEM_PROMPT);
  assert.equal(responses.body.max_output_tokens, 512);
  assert.deepEqual(responses.body.input[0].role, 'user');
  assert.equal(responses.body.stream, false);

  const anthropic = buildTitleRequest(payload, { baseUrl: 'https://relay.example', protocol: 'anthropic' });
  assert.equal(anthropic.url, 'https://relay.example/v1/messages');
  assert.equal(anthropic.body.system, TITLE_SYSTEM_PROMPT);
  assert.equal(anthropic.body.stream, false);
});

test('title responses parse all three protocol shapes', () => {
  assert.equal(parseTitleResponse('anthropic', { content: [{ type: 'text', text: '广州天气' }] }), '广州天气');
  assert.equal(parseTitleResponse('anthropic', { content: [] }), '');
  assert.equal(parseTitleResponse('openai', { choices: [{ message: { content: '广州天气' } }] }), '广州天气');
  assert.equal(
    parseTitleResponse('openai', { choices: [{ message: { content: [{ type: 'text', text: '广州天气' }] } }] }),
    '广州天气',
  );
  assert.equal(parseTitleResponse('openai', { choices: [{ text: '广州天气' }] }), '广州天气');
  assert.equal(parseTitleResponse('openai-responses', { output_text: '广州天气' }), '广州天气');
  assert.equal(
    parseTitleResponse('openai-responses', {
      output: [{ type: 'message', content: [{ type: 'output_text', text: '广州天气' }] }],
    }),
    '广州天气',
  );
  assert.equal(parseTitleResponse('anthropic', null), '');
});

test('title route calls the official API and returns one normalized title', async () => {
  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return Response.json({ content: [{ type: 'text', text: '**广州天气**' }] });
  };
  try {
    const response = await handleTitleRequest(
      chatCtx({ resolve: async () => ({ value: 'sk-test' }) }),
      titlePost(validTitlePayload({ currentTitle: '广州天气查询' })),
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.title, '广州天气');
    assert.equal(captured.url, 'https://api.deepseek.com/anthropic/v1/messages');
    assert.equal(captured.init.headers['x-api-key'], 'sk-test');
    assert.equal(captured.init.headers.authorization, undefined);
    const upstream = JSON.parse(captured.init.body);
    assert.equal(upstream.stream, false);
    assert.equal(upstream.max_tokens, 512);
    assert.equal(upstream.model, 'deepseek-flash');
  } finally {
    globalThis.fetch = original;
  }
});

test('title route uses the custom provider protocol and its own key', async () => {
  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return Response.json({ output_text: '广州天气' });
  };
  try {
    const response = await handleTitleRequest(
      chatCtx(titleProviderStore()),
      titlePost(validTitlePayload({ providerId: 'p-cvte', model: 'deepseek-flash' })),
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).title, '广州天气');
    assert.equal(captured.url, 'https://relay.example/v1/responses');
    assert.equal(captured.init.headers.authorization, 'Bearer sk-provider-key');
    assert.equal('x-api-key' in captured.init.headers, false);
  } finally {
    globalThis.fetch = original;
  }
});

test('title route reports stable failures and never leaks the key', async () => {
  const missing = await handleTitleRequest(chatCtx({ resolve: async () => undefined }), titlePost(validTitlePayload()));
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).error, 'key-missing');

  const unsupported = await handleTitleRequest(chatCtx(undefined), titlePost(validTitlePayload()));
  assert.equal(unsupported.status, 503);

  const malformed = await handleTitleRequest(chatCtx({ resolve: async () => ({ value: 'sk-test' }) }), titlePost('x'));
  assert.equal(malformed.status, 400);

  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"error":{"message":"model overloaded"}}', { status: 503 });
  try {
    const busy = await handleTitleRequest(
      chatCtx({ resolve: async () => ({ value: 'sk-test' }) }),
      titlePost(validTitlePayload()),
    );
    assert.equal(busy.status, 502);
    assert.equal((await busy.json()).error, 'server-busy');

    globalThis.fetch = async () => Response.json({ content: [] });
    const empty = await handleTitleRequest(
      chatCtx({ resolve: async () => ({ value: 'sk-test' }) }),
      titlePost(validTitlePayload()),
    );
    assert.equal(empty.status, 502);
    assert.equal((await empty.json()).error, 'title-empty');
  } finally {
    globalThis.fetch = original;
  }
});
