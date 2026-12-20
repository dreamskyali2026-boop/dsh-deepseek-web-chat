/**
 * Host half of the DeepSeek Web Chat bundle.
 *
 * The Client half owns the embedded browser window. This half owns the one
 * piece of Harness data the window cannot read: the exact text of a finalized
 * assistant message, addressed by Session id and message id. The Client asks
 * over an authenticated `connection.fetch` route; the answer is derived from
 * `sessionQuery` and shaped here, so the browser never folds the session log.
 */

/** Authenticated route the Client half posts to. */
const ROUTE_PATH = '/api/deepseek-web-chat.message';
/** Longest message body accepted from the Client. */
const MAX_REQUEST_BYTES = 4096;
/** Longest excerpt returned to the DeepSeek composer. */
const MAX_TEXT_CHARS = 12000;
/** Longest identifier accepted from the Client. */
const MAX_ID_CHARS = 200;
/** Upper bound on one observation, so a stuck session cannot pin the route. */
const QUERY_TIMEOUT_MS = 8000;

/* ------------------------------------------------------------------ */
/* API chat mode (V2.5): the panel may talk to DeepSeek's official API */
/* through this Host half, so the browser never holds the API key.     */
/* ------------------------------------------------------------------ */

/** Authenticated routes the Client half uses for the API chat mode. */
const CHAT_ROUTE_PATH = '/api/deepseek-web-chat.chat';
const FILE_ROUTE_PATH = '/api/deepseek-web-chat.file';
const MODELS_ROUTE_PATH = '/api/deepseek-web-chat.models';
const KEY_ROUTE_PATH = '/api/deepseek-web-chat.key';
const PROVIDERS_ROUTE_PATH = '/api/deepseek-web-chat.providers';
const INFO_ROUTE_PATH = '/api/deepseek-web-chat.info';
const TITLE_ROUTE_PATH = '/api/deepseek-web-chat.title';
/** Host half version; compared with the Client half so a stale Host is detectable. */
const HOST_VERSION = '3.21.0';
/** Reasoning levels accepted by DeepSeek Messages and mapped for custom protocols. */
const REASONING_EFFORT_IDS = Object.freeze(['off', 'low', 'high', 'max']);
/** One auxiliary title call is bounded well below the chat stream, and failure keeps the old title. */
const TITLE_TIMEOUT_MS = 40000;
/** Longest title accepted from the model. */
const MAX_TITLE_CHARS = 80;
/** Longest user text kept for one message in a title input. */
const MAX_TITLE_MESSAGE_CHARS = 2000;
/** Total title input budget, mirroring DSH's experimental provider (4 KiB). */
const MAX_TITLE_INPUT_CHARS = 4000;
/** Largest title request accepted from the Client half (UTF-8 JSON). */
const MAX_TITLE_BODY_BYTES = 65536;
/** Human messages accepted in one title input. */
const MAX_TITLE_MESSAGES = 16;
/** Output cap for one title generation; reasoning models can spend tokens thinking before the one-line title. */
const TITLE_MAX_TOKENS = 512;
/** Base instruction: one plain-text line naming the conversation. */
const TITLE_SYSTEM_PROMPT = [
  'Create a concise title for an AI chat conversation from the supplied human messages.',
  'Return only the title on one line, in plain text of natural language, with no quotes, prefix, explanation, Markdown, XML, or terminal control codes. No code is allowed.',
  'Use the language of the messages.',
  'Aim for about 5 words in non-CJK languages or 10 CJK characters.',
  'If the messages give little to name, still return a short best-effort title, such as Greeting, instead of explaining.',
  'Answer directly; do not reason about the title beyond what is needed.',
].join('\n');
/** Extra rules that keep an adequate generated title stable across turns. */
const TITLE_STABILITY_PROMPT = [
  'An existing title is supplied as currentTitle. If it still accurately describes the main topic or task, return it exactly unchanged.',
  'Follow-up questions, additional details within the same topic, acknowledgements such as "thanks", and requests to continue do not by themselves justify a title change.',
  'Do not reword, polish, shorten, or replace synonyms in an adequate title. Keeping its exact wording takes priority over the target length.',
  'Change the title only when the messages materially change or expand the main topic or task so that the existing title is no longer accurate.',
].join('\n');
/** Official API origin and the Anthropic-compatible Messages endpoint. */
const DEEPSEEK_API_ORIGIN = 'https://api.deepseek.com';
const DEEPSEEK_MESSAGES_URL = DEEPSEEK_API_ORIGIN + '/anthropic/v1/messages';
const DEEPSEEK_MODELS_URL = DEEPSEEK_API_ORIGIN + '/models';
/** Anthropic-compatible Files API used for image attachments. */
const DEEPSEEK_FILES_URL = DEEPSEEK_API_ORIGIN + '/anthropic/v1/files';
/** Required by the compatible Files API and by any `image.source.type = file` reference. */
const FILES_BETA = 'files-api-2025-04-14';
/** Credential reference shared with the Harness DeepSeek card. */
const API_KEY_REF = 'DEEPSEEK_API_KEY';
/** Plugin-owned key record; when present it overrides the shared reference. */
const PLUGIN_KEY_RECORD = 'dsh-deepseek-web-chat/api-key';
/** Record holding the user-defined provider list. */
const PROVIDERS_RECORD = 'dsh-deepseek-web-chat/providers';
/** Bounds for one provider list. */
const MAX_PROVIDERS = 20;
const MAX_PROVIDER_NAME_CHARS = 40;
const MAX_PROVIDER_MODELS = 20;
/** The official demo's one-line identity prompt; keeping it short is what makes API chat fast. */
const API_SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。';
/** Largest chat request accepted from the Client half (images travel as base64). */
const MAX_CHAT_BODY_BYTES = 32 * 1024 * 1024;
/** Largest total text carried by one chat request. */
const MAX_CHAT_CHARS = 400000;
/** Image formats the official API accepts; the declared media type must match. */
const IMAGE_MEDIA_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const IMAGE_MEDIA_SET = new Set(IMAGE_MEDIA_TYPES);
/** Files API ids look like `file-api-xxxxxxxxxxxxxxxx`. */
const FILE_ID_PATTERN = /^file-api-[A-Za-z0-9_-]{4,100}$/;
/** Per-image base64 budget, well under the API's 32 MiB inline limit. */
const MAX_IMAGE_BASE64_CHARS = 9 * 1024 * 1024;
/** Bounds for one chat request that carries images. */
const MAX_CHAT_IMAGES = 64;
const MAX_CHAT_IMAGE_CHARS = 24 * 1024 * 1024;
/** Largest raw image accepted by the upload route. */
const MAX_UPLOAD_BYTES = 24 * 1024 * 1024;
/** Longest file name forwarded to the Files API. */
const MAX_UPLOAD_NAME_CHARS = 120;
/** Bound for the optional date/context system note on custom providers. */
const MAX_SYSTEM_CHARS = 2000;
/** Largest message count in one chat request. */
const MAX_CHAT_MESSAGES = 200;
/** Longest model id accepted from the Client half. */
const MAX_MODEL_CHARS = 80;
/** Longest custom service base URL accepted from the Client half. */
const MAX_CUSTOM_BASE_URL_CHARS = 500;

/** Hard dependency: without the browser carrier there is no route to answer. */
export const inject = ['connection'];

/**
 * Register the package's authenticated message route.
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: ROUTE_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => handleMessageRequest(ctx, request),
      }),
    'deepseek-web-chat: assistant message route',
  );
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: CHAT_ROUTE_PATH,
        methods: ['POST'],
        requestBody: 'streaming',
        fetch: (request) => handleChatRequest(ctx, request),
      }),
    'deepseek-web-chat: api chat route',
  );
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: FILE_ROUTE_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => handleFileUploadRequest(ctx, request),
      }),
    'deepseek-web-chat: api file upload route',
  );
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: MODELS_ROUTE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: (request) => handleModelsRequest(ctx, request),
      }),
    'deepseek-web-chat: api models route',
  );
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: KEY_ROUTE_PATH,
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: (request) => handleKeyRequest(ctx, request),
      }),
    'deepseek-web-chat: api key route',
  );
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: PROVIDERS_ROUTE_PATH,
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: (request) => handleProvidersRequest(ctx, request),
      }),
    'deepseek-web-chat: api providers route',
  );
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: INFO_ROUTE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: () => handleInfoRequest(),
      }),
    'deepseek-web-chat: info route',
  );
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: TITLE_ROUTE_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => handleTitleRequest(ctx, request),
      }),
    'deepseek-web-chat: api title route',
  );
}

/**
 * Answer one review read.
 * @param ctx - Host plugin context; `sessionQuery` is looked up lazily so a
 * profile without the query service keeps the plugin loaded.
 * @param request - buffered POST request carrying `{ sessionId, messageId }`.
 * @returns a JSON response; failures carry a stable `error` code.
 */
async function handleMessageRequest(ctx, request) {
  const body = await readJsonBody(request);
  if (body === null) return failure(400, 'invalid-request');
  const { sessionId, messageId } = body;
  if (!isId(sessionId) || !isId(messageId)) return failure(400, 'invalid-request');

  const query = ctx.get('sessionQuery');
  if (query === undefined || query === null || typeof query.observeSession !== 'function') {
    return failure(503, 'unsupported');
  }

  const signal = querySignal(request.signal);
  let events;
  try {
    events = await readEvents(query, sessionId, signal);
  } catch (error) {
    if (isAbort(error)) return failure(504, 'timeout');
    const code = errorCode(error);
    if (code.endsWith('NOT_FOUND') || code === 'ENOENT') return failure(404, 'session-not-found');
    return failure(503, 'query-failed');
  }

  if (!Array.isArray(events)) return failure(503, 'query-failed');
  const found = findAssistantMessage(events, messageId);
  if (found === null) return failure(404, 'message-not-found');
  const text = assistantText(found.message);
  if (text === '') return failure(404, 'message-empty');

  const truncated = text.length > MAX_TEXT_CHARS;
  const excerpt = truncated ? text.slice(0, MAX_TEXT_CHARS) : text;
  const source = found.message.source !== null && typeof found.message.source === 'object' ? found.message.source : {};
  const payload = {
    ok: true,
    messageId,
    text: excerpt,
    truncated,
    chars: text.length,
    time: Number.isFinite(found.event.time) ? found.event.time : null,
    title: (await readTitle(query, sessionId, signal)).replace(/\s+/g, ' '),
    model: typeof source.model === 'string' ? source.model.slice(0, 120) : '',
    provider: typeof source.provider === 'string' ? source.provider.slice(0, 120) : '',
  };
  return Response.json(payload, { headers: { 'cache-control': 'no-store' } });
}

/**
 * Parse the request body as one small JSON object.
 * @param request - buffered request.
 * @returns the parsed object, or null when the body is missing, too large or malformed.
 */
async function readJsonBody(request) {
  try {
    const declared = Number(request.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) return null;
    const raw = await request.text();
    if (raw.length === 0 || raw.length > MAX_REQUEST_BYTES) return null;
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch (error) {
    return null;
  }
}

/**
 * @param value - candidate Session or message id from the Client.
 * @returns whether it is a bounded, control-free identifier.
 */
function isId(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_ID_CHARS &&
    !/[\s\u0000-\u001f\u007f]/.test(value)
  );
}

/**
 * Combine the caller's cancellation with the route's own timeout.
 * @param callerSignal - the request's abort signal.
 * @returns one signal, or undefined when neither facility exists.
 */
function querySignal(callerSignal) {
  try {
    const timeout = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(QUERY_TIMEOUT_MS) : undefined;
    if (callerSignal === undefined || callerSignal === null) return timeout;
    if (timeout === undefined) return callerSignal;
    return typeof AbortSignal.any === 'function' ? AbortSignal.any([callerSignal, timeout]) : timeout;
  } catch (error) {
    return undefined;
  }
}

/** @returns whether the failure was a cancellation rather than a query failure. */
function isAbort(error) {
  return error !== null && typeof error === 'object' && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

/** @returns the stable error code carried by a query failure, if any. */
function errorCode(error) {
  return error !== null && typeof error === 'object' && typeof error.code === 'string' ? error.code : '';
}

/**
 * Release an observation lease without trusting one particular disposal shape.
 * @param observation - the lease returned by `observeSession`.
 */
function disposeObservation(observation) {
  if (observation === null || typeof observation !== 'object') return;
  try {
    if (typeof observation[Symbol.dispose] === 'function') {
      observation[Symbol.dispose]();
      return;
    }
  } catch (error) {
    /* Best effort: a leaked lease still reports its own failure at the source. */
  }
  try {
    if (typeof observation.dispose === 'function') observation.dispose();
  } catch (error) {
    /* Best effort. */
  }
}

/**
 * Read one session's raw events, falling back to a persisted snapshot when the
 * live observation is unavailable (an archived or idle session).
 * @param query - the sessionQuery service.
 * @param sessionId - target Session.
 * @param signal - combined cancellation.
 * @returns the raw event array, or a non-array value when the source had none.
 */
async function readEvents(query, sessionId, signal) {
  try {
    const observation = await query.observeSession(sessionId, {
      projectionMode: 'none',
      ...(signal === undefined ? {} : { signal }),
    });
    try {
      return observation !== null && typeof observation === 'object' ? observation.events : undefined;
    } finally {
      disposeObservation(observation);
    }
  } catch (error) {
    if (typeof query.readSession !== 'function') throw error;
    const snapshot = await query.readSession(sessionId);
    return snapshot !== null && typeof snapshot === 'object' ? snapshot.events : undefined;
  }
}

/**
 * Find the newest assistant message event with this id.
 * @param events - raw log events from one observation.
 * @param messageId - durable message id surfaced by the Chat row.
 * @returns the event and its message, or null.
 */
export function findAssistantMessage(events, messageId) {
  if (!Array.isArray(events)) return null;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event === null || typeof event !== 'object' || event.type !== 'assistant/message') continue;
    const message = event.data !== null && typeof event.data === 'object' ? event.data.message : undefined;
    if (message !== null && typeof message === 'object' && message.id === messageId) return { event, message };
  }
  return null;
}

/**
 * Flatten only the visible text blocks of one assistant message. Reasoning and
 * tool-call blocks stay out of the review prompt.
 * @param message - assistant message with content blocks.
 * @returns the joined visible text, trimmed per block.
 */
export function assistantText(message) {
  const content = message !== null && typeof message === 'object' && Array.isArray(message.content) ? message.content : [];
  const parts = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string') continue;
    const text = block.text.trim();
    if (text !== '') parts.push(text);
  }
  return parts.join('\n\n');
}

/**
 * Fold the session title, tolerating a query service without the optional read.
 * @returns the title, or an empty string.
 */
async function readTitle(query, sessionId, signal) {
  if (typeof query.readTitle !== 'function') return '';
  try {
    const snapshot = await query.readTitle(sessionId, signal);
    return snapshot !== null && typeof snapshot === 'object' && typeof snapshot.title === 'string'
      ? snapshot.title.slice(0, 200)
      : '';
  } catch (error) {
    return '';
  }
}

/**
 * Build one JSON failure response.
 * @param status - HTTP status the Client maps onto a user-facing code.
 * @param error - stable machine code.
 * @param message - optional short upstream detail.
 */
function failure(status, error, message) {
  const payload = { ok: false, error };
  if (typeof message === 'string' && message !== '') payload.message = message;
  return Response.json(payload, { status, headers: { 'cache-control': 'no-store' } });
}

/* ------------------------- API chat mode (V2.5) ------------------------- */

/**
 * Resolve the shared DeepSeek API key through the credentials service.
 * @param ctx - Host plugin context.
 * @returns `{ value }`, `{ missing: true }` or `{ unsupported: true }`.
 */
async function resolveApiKey(ctx, options) {
  const custom = options === true || (options !== null && typeof options === 'object' && options.custom === true);
  const credentials = ctx.get('credentials');
  if (credentials === undefined || credentials === null) return { unsupported: true };
  // A custom endpoint must never receive the shared DeepSeek key.
  if (custom) {
    const pluginKey = await readPluginKey(credentials);
    return pluginKey === '' ? { missing: true, custom: true } : { value: pluginKey, source: 'plugin' };
  }
  // The Harness credential is the canonical official key; a plugin key is only
  // used when the Harness has none, or as the retry key after an upstream 401.
  let sharedKey = '';
  if (typeof credentials.resolve === 'function') {
    try {
      const hit = await credentials.resolve(API_KEY_REF);
      sharedKey = hit !== null && typeof hit === 'object' && typeof hit.value === 'string' ? hit.value.trim() : '';
    } catch (error) {
      sharedKey = '';
    }
  }
  const pluginKey = await readPluginKey(credentials);
  if (sharedKey !== '') {
    return pluginKey !== '' && pluginKey !== sharedKey
      ? { value: sharedKey, source: 'shared', alternate: pluginKey }
      : { value: sharedKey, source: 'shared' };
  }
  if (pluginKey !== '') return { value: pluginKey, source: 'plugin' };
  return typeof credentials.resolve === 'function' ? { missing: true } : { unsupported: true };
}

/**
 * Read the plugin-owned key record.
 * @param credentials - the credentials service.
 * @returns the stored key, or an empty string.
 */
async function readPluginKey(credentials) {
  if (credentials === null || credentials === undefined || typeof credentials.readRecord !== 'function') return '';
  try {
    const record = await credentials.readRecord(PLUGIN_KEY_RECORD);
    if (record !== null && typeof record === 'object' && record.kind === 'api-key' && typeof record.key === 'string') {
      return record.key.trim();
    }
  } catch (error) {
    /* A record the service cannot read behaves like a missing one. */
  }
  return '';
}

/**
 * @param value - candidate key from the settings form.
 * @returns the trimmed key, or an empty string when it is not a plausible token.
 */
function normalizeApiKeyValue(value) {
  if (typeof value !== 'string') return '';
  const key = value.trim();
  if (key.length < 8 || key.length > 200) return '';
  if (/[\s\u0000-\u001f\u007f]/.test(key)) return '';
  return key;
}

/**
 * @param id - provider id.
 * @returns the credential record key holding that provider's API key.
 */
function providerKeyRecord(id) {
  return 'dsh-deepseek-web-chat/provider-' + id;
}

/**
 * @param raw - one stored provider row.
 * @returns a validated provider, or null.
 */
function sanitizeProviderRow(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' && /^p-[a-z0-9-]{3,36}$/.test(raw.id) ? raw.id : null;
  if (id === null) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, MAX_PROVIDER_NAME_CHARS) : '';
  if (name === '') return null;
  const baseUrl = normalizeCustomBaseUrl(raw.baseUrl);
  if (baseUrl === null) return null;
  const protocol =
    raw.protocol === 'anthropic' ? 'anthropic' : raw.protocol === 'openai-responses' ? 'openai-responses' : 'openai';
  return { id, name, baseUrl, protocol, models: normalizeProviderModels(raw.models) };
}

/**
 * @param value - array or comma/newline separated model ids.
 * @returns validated model ids.
 */
function normalizeProviderModels(value) {
  const parts = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\n]/) : [];
  const models = [];
  for (const part of parts) {
    const id = typeof part === 'string' ? part.trim() : '';
    if (id === '' || id.length > MAX_MODEL_CHARS) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(id)) continue;
    if (!models.includes(id)) models.push(id);
    if (models.length >= MAX_PROVIDER_MODELS) break;
  }
  return models;
}

/**
 * Read the stored provider list.
 * @param ctx - Host plugin context.
 * @returns validated providers in stored order.
 */
async function readProviderList(ctx) {
  const credentials = ctx.get('credentials');
  if (credentials === undefined || credentials === null || typeof credentials.readRecord !== 'function') return [];
  try {
    const record = await credentials.readRecord(PROVIDERS_RECORD);
    const payload = record !== null && typeof record === 'object' && record.kind === 'grant' ? record.payload : null;
    const rows = payload !== null && typeof payload === 'object' && Array.isArray(payload.providers) ? payload.providers : [];
    const list = [];
    for (const row of rows) {
      const provider = sanitizeProviderRow(row);
      if (provider !== null) list.push(provider);
      if (list.length >= MAX_PROVIDERS) break;
    }
    return list;
  } catch (error) {
    return [];
  }
}

/**
 * @param ctx - Host plugin context.
 * @param id - provider id.
 * @returns the provider, or null.
 */
async function readProviderById(ctx, id) {
  const list = await readProviderList(ctx);
  return list.find((provider) => provider.id === id) ?? null;
}

/**
 * @param ctx - Host plugin context.
 * @param id - provider id.
 * @returns the provider's own key, or an empty string.
 */
async function readProviderKey(ctx, id) {
  const credentials = ctx.get('credentials');
  if (credentials === undefined || credentials === null || typeof credentials.readRecord !== 'function') return '';
  try {
    const record = await credentials.readRecord(providerKeyRecord(id));
    return record !== null && typeof record === 'object' && record.kind === 'api-key' && typeof record.key === 'string'
      ? record.key.trim()
      : '';
  } catch (error) {
    return '';
  }
}

/**
 * Persist the provider list, keeping other records untouched.
 * @param credentials - the credentials service.
 * @param list - validated providers.
 */
async function writeProviderList(credentials, list) {
  await credentials.modifyRecord(PROVIDERS_RECORD, async () => ({
    kind: 'grant',
    payload: { version: 1, providers: list },
  }));
}

/**
 * Report the Host half version. The Client half compares it with its own
 * version, so a Host that was not restarted after an upgrade is visible.
 * @returns `{ ok, version }`.
 */
function handleInfoRequest() {
  return Response.json({ ok: true, version: HOST_VERSION }, { headers: { 'cache-control': 'no-store' } });
}

/**
 * List or edit the user-defined providers. Keys are accepted on write and
 * never returned.
 * @param ctx - Host plugin context.
 * @param request - GET or POST request from the Client half.
 * @returns `{ ok, providers }` or a small JSON failure.
 */
async function handleProvidersRequest(ctx, request) {
  const credentials = ctx.get('credentials');
  if (
    credentials === undefined ||
    credentials === null ||
    typeof credentials.readRecord !== 'function' ||
    typeof credentials.modifyRecord !== 'function' ||
    typeof credentials.deleteRecord !== 'function'
  ) {
    return failure(503, 'unsupported');
  }
  if (request.method === 'POST') {
    const body = await readJsonBody(request);
    if (body === null) return failure(400, 'invalid-request');
    const action = typeof body.action === 'string' ? body.action : 'save';
    let list = await readProviderList(ctx);
    if (action === 'delete') {
      const id = typeof body.id === 'string' ? body.id : '';
      if (!list.some((provider) => provider.id === id)) return failure(400, 'unknown-provider');
      list = list.filter((provider) => provider.id !== id);
      try {
        await writeProviderList(credentials, list);
        await credentials.deleteRecord(providerKeyRecord(id));
      } catch (error) {
        return failure(503, 'unsupported');
      }
    } else if (action === 'save') {
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, MAX_PROVIDER_NAME_CHARS) : '';
      if (name === '') return failure(400, 'invalid-provider');
      const baseUrl = normalizeCustomBaseUrl(body.baseUrl);
      if (baseUrl === null) return failure(400, 'invalid-provider');
      const protocol =
        body.protocol === 'anthropic' ? 'anthropic' : body.protocol === 'openai-responses' ? 'openai-responses' : 'openai';
      const models = normalizeProviderModels(body.models);
      const requestedId = typeof body.id === 'string' && body.id !== '' ? body.id : '';
      let id = requestedId;
      if (id === '') {
        id = 'p-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      } else if (!/^p-[a-z0-9-]{3,36}$/.test(id)) {
        return failure(400, 'invalid-provider');
      }
      const row = { id, name, baseUrl, protocol, models };
      const index = list.findIndex((provider) => provider.id === id);
      if (index === -1) {
        if (list.length >= MAX_PROVIDERS) return failure(400, 'provider-limit');
        list = [...list, row];
      } else {
        list = list.map((provider) => (provider.id === id ? row : provider));
      }
      let key = null;
      if (typeof body.key === 'string' && body.key.trim() !== '') {
        key = normalizeApiKeyValue(body.key);
        if (key === '') return failure(400, 'invalid-key');
      } else if (body.usePluginKey === true) {
        const pluginKey = await readPluginKey(credentials);
        if (pluginKey !== '') key = pluginKey;
      }
      try {
        await writeProviderList(credentials, list);
        if (key !== null) {
          await credentials.modifyRecord(providerKeyRecord(id), async () => ({ kind: 'api-key', key }));
        } else if (body.clearKey === true) {
          await credentials.deleteRecord(providerKeyRecord(id));
        }
      } catch (error) {
        return failure(503, 'unsupported');
      }
    } else {
      return failure(400, 'invalid-request');
    }
  }
  const list = await readProviderList(ctx);
  const providers = [];
  for (const provider of list) {
    providers.push({
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      protocol: provider.protocol,
      models: provider.models,
      keyConfigured: (await readProviderKey(ctx, provider.id)) !== '',
    });
  }
  return Response.json({ ok: true, providers }, { headers: { 'cache-control': 'no-store' } });
}

/**
 * Proxy one streamed Messages request to the official API.
 * The browser owns the conversation state; this half owns the key and the wire.
 * @param ctx - Host plugin context.
 * @param request - streaming POST request from the Client half.
 * @returns an SSE Response, or a small JSON failure.
 */
async function handleChatRequest(ctx, request) {
  if (typeof globalThis.fetch !== 'function') return failure(503, 'unsupported');
  const raw = await readChatBody(request);
  if (raw === null) return failure(400, 'invalid-request');
  const payload = normalizeChatPayload(raw);
  if (payload === null) return failure(400, 'invalid-request');

  let provider = null;
  let keyValue = '';
  let alternateKey = '';
  if (payload.providerId === 'official') {
    const key = await resolveApiKey(ctx);
    if (key.unsupported === true) return failure(503, 'unsupported');
    if (key.missing === true) return failure(401, 'key-missing');
    keyValue = key.value;
    alternateKey = typeof key.alternate === 'string' ? key.alternate : '';
  } else if (payload.providerId === '__legacy') {
    provider = { id: 'legacy', baseUrl: payload.baseUrl, protocol: payload.protocol };
    const key = await resolveApiKey(ctx, { custom: true });
    if (key.unsupported === true) return failure(503, 'unsupported');
    if (key.missing === true) return failure(401, 'key-missing', 'custom endpoint requires the plugin API key');
    keyValue = key.value;
  } else {
    provider = await readProviderById(ctx, payload.providerId);
    if (provider === null) return failure(400, 'unknown-provider');
    keyValue = await readProviderKey(ctx, provider.id);
    if (keyValue === '') return failure(401, 'key-missing', 'provider requires its own API key');
  }

  const spec = buildUpstreamRequest(payload, provider);
  const headers = { 'content-type': 'application/json', accept: 'text/event-stream' };
  if (spec.protocol === 'openai' || spec.protocol === 'openai-responses') {
    headers.authorization = 'Bearer ' + keyValue;
  } else {
    headers['x-api-key'] = keyValue;
    headers['anthropic-version'] = '2023-06-01';
    // Required as soon as a message references a file uploaded through Files API.
    if (payloadHasFileImages(payload)) headers['anthropic-beta'] = FILES_BETA;
  }

  let upstream;
  try {
    upstream = await globalThis.fetch(spec.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(spec.body),
      redirect: 'error',
      signal: request.signal,
    });
    if (upstream.status === 401 && alternateKey !== '' && alternateKey !== keyValue) {
      // The Harness key may be stale while the plugin key still works: retry
      // once with the alternate, then keep whatever the second attempt says.
      const retryHeaders = { ...headers };
      if (spec.protocol === 'openai' || spec.protocol === 'openai-responses') {
        retryHeaders.authorization = 'Bearer ' + alternateKey;
      } else {
        retryHeaders['x-api-key'] = alternateKey;
      }
      await upstream.body?.cancel().catch(() => {});
      upstream = await globalThis.fetch(spec.url, {
        method: 'POST',
        headers: retryHeaders,
        body: JSON.stringify(spec.body),
        redirect: 'error',
        signal: request.signal,
      });
      keyValue = alternateKey;
    }
  } catch (error) {
    if (request.signal.aborted) return failure(499, 'aborted');
    return failure(502, 'network');
  }

  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    return upstreamFailure(upstream.status, text);
  }
  const contentType = upstream.headers.get('content-type') ?? '';
  if (upstream.body === null || upstream.body === undefined || !contentType.includes('text/event-stream')) {
    return failure(502, 'protocol');
  }
  const stream =
    spec.protocol === 'openai'
      ? openAiToAnthropicStream(upstream.body)
      : spec.protocol === 'openai-responses'
        ? responsesToAnthropicStream(upstream.body)
        : upstream.body;
  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    },
  });
}

/**
 * Upload one image to the official Files API so a chat message can reference it
 * by id. The browser sends the raw bytes and only this process sees the key.
 * @param ctx - Host plugin context.
 * @param request - buffered POST request whose body is the image.
 * @returns `{ ok, id, name, size }` or a small JSON failure.
 */
async function handleFileUploadRequest(ctx, request) {
  if (typeof globalThis.fetch !== 'function') return failure(503, 'unsupported');
  if (typeof FormData !== 'function' || typeof Blob !== 'function') return failure(503, 'unsupported');
  const upload = await readUploadBytes(request);
  if (upload.tooLarge === true) return failure(413, 'too-large');
  if (upload.bytes === null) return failure(400, 'invalid-request');
  const bytes = upload.bytes;
  const mime = sniffImageMime(bytes);
  if (mime === '') return failure(400, 'unsupported-image');
  const name = uploadFileName(request, mime);

  const key = await resolveApiKey(ctx);
  if (key.unsupported === true) return failure(503, 'unsupported');
  if (key.missing === true) return failure(401, 'key-missing');

  // A fresh form per attempt: a FormData body cannot be sent twice.
  const post = (keyValue) => {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mime }), name);
    return globalThis.fetch(DEEPSEEK_FILES_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'x-api-key': keyValue,
        'anthropic-beta': FILES_BETA,
      },
      body: form,
      redirect: 'error',
      signal: request.signal,
    });
  };

  let upstream;
  try {
    upstream = await post(key.value);
    const alternate = typeof key.alternate === 'string' ? key.alternate : '';
    if (upstream.status === 401 && alternate !== '' && alternate !== key.value) {
      await upstream.body?.cancel().catch(() => {});
      upstream = await post(alternate);
    }
  } catch (error) {
    if (request.signal.aborted) return failure(499, 'aborted');
    return failure(502, 'network');
  }
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    return upstreamFailure(upstream.status, text);
  }
  let data = null;
  try {
    data = await upstream.json();
  } catch (error) {
    return failure(502, 'protocol');
  }
  const id = data !== null && typeof data === 'object' && typeof data.id === 'string' ? data.id : '';
  if (!FILE_ID_PATTERN.test(id)) return failure(502, 'protocol');
  return Response.json(
    { ok: true, id, name, size: bytes.byteLength },
    { headers: { 'cache-control': 'no-store' } },
  );
}

/**
 * Read the raw image sent to the upload route.
 * @param request - buffered request.
 * @returns `{ bytes, tooLarge }`; `bytes` is null when the body is empty or unreadable.
 */
async function readUploadBytes(request) {
  try {
    const declared = Number(request.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) return { tooLarge: true, bytes: null };
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > MAX_UPLOAD_BYTES) return { tooLarge: true, bytes: null };
    if (buffer.byteLength === 0) return { tooLarge: false, bytes: null };
    return { tooLarge: false, bytes: new Uint8Array(buffer) };
  } catch (error) {
    return { tooLarge: false, bytes: null };
  }
}

/**
 * Keep the browser-supplied display name, but force a safe extension.
 * @param request - upload request carrying `x-file-name`.
 * @param mime - sniffed media type.
 * @returns a bounded file name.
 */
function uploadFileName(request, mime) {
  let raw = '';
  try {
    raw = decodeURIComponent(String(request.headers.get('x-file-name') || ''));
  } catch (error) {
    raw = '';
  }
  const name = raw
    .replace(/[\u0000-\u001f\u007f/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_UPLOAD_NAME_CHARS);
  // Force the extension the bytes actually are; the browser-supplied one may lie.
  const ext = mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length);
  const base = name.replace(/\.[A-Za-z0-9]{1,8}$/u, '').replace(/[. ]+$/u, '').trim();
  return (base === '' ? 'image' : base) + '.' + ext;
}

/**
 * Detect an accepted image format from its magic bytes, ignoring file names.
 * @param bytes - uploaded image bytes.
 * @returns the media type, or an empty string when unsupported.
 */
function sniffImageMime(bytes) {
  if (bytes === null || bytes === undefined || bytes.length < 4) return '';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 6) {
    const head = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  if (bytes.length >= 12) {
    const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp';
  }
  return '';
}

/**
 * List the models the configured key can use, and double as the key check.
 * @param ctx - Host plugin context.
 * @param request - GET request from the Client half.
 * @returns `{ ok, models }` or a small JSON failure.
 */
async function handleModelsRequest(ctx, request) {
  if (typeof globalThis.fetch !== 'function') return failure(503, 'unsupported');
  const key = await resolveApiKey(ctx);
  if (key.unsupported === true) return failure(503, 'unsupported');
  if (key.missing === true) return Response.json(
    { ok: false, error: 'key-missing', models: [] },
    { status: 401, headers: { 'cache-control': 'no-store' } },
  );

  let upstream;
  try {
    upstream = await globalThis.fetch(DEEPSEEK_MODELS_URL, {
      method: 'GET',
      headers: { accept: 'application/json', authorization: 'Bearer ' + key.value },
      redirect: 'error',
      signal: request.signal,
    });
  } catch (error) {
    if (request.signal.aborted) return failure(499, 'aborted');
    return failure(502, 'network');
  }
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    return upstreamFailure(upstream.status, text);
  }
  let listing;
  try {
    listing = await upstream.json();
  } catch (error) {
    return failure(502, 'protocol');
  }
  const rows = listing !== null && typeof listing === 'object' && Array.isArray(listing.data) ? listing.data : [];
  const models = [];
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || typeof row.id !== 'string') continue;
    const id = row.id.slice(0, MAX_MODEL_CHARS);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) continue;
    const effort = row.effort !== null && typeof row.effort === 'object' ? row.effort : {};
    models.push({
      id,
      name: typeof row.name === 'string' && row.name !== '' ? row.name.slice(0, 80) : id,
      contextWindow: Number.isFinite(row.context_window) ? row.context_window : null,
      maxOutputTokens: Number.isFinite(row.max_output_tokens) ? row.max_output_tokens : null,
      efforts: Array.isArray(effort.supported_levels)
        ? effort.supported_levels.filter((level) => typeof level === 'string').slice(0, 8)
        : [],
      defaultEffort: typeof effort.default_level === 'string' ? effort.default_level : null,
    });
  }
  return Response.json({ ok: true, models, cachedAt: Date.now() }, { headers: { 'cache-control': 'no-store' } });
}

/**
 * Report whether the shared DeepSeek key is configured, never its value.
 * @param ctx - Host plugin context.
 * @returns `{ ok, supported, configured, source }`.
 */
async function handleKeyRequest(ctx, request) {
  const credentials = ctx.get('credentials');
  if (credentials === undefined || credentials === null) {
    return Response.json(
      { ok: true, supported: false, configured: false, source: null, pluginConfigured: false, sharedConfigured: false },
      { headers: { 'cache-control': 'no-store' } },
    );
  }
  if (request !== undefined && request !== null && request.method === 'POST') {
    const body = await readJsonBody(request);
    if (body === null) return failure(400, 'invalid-request');
    if (typeof credentials.modifyRecord !== 'function' || typeof credentials.deleteRecord !== 'function') {
      return failure(503, 'unsupported');
    }
    try {
      if (body.clear === true) {
        await credentials.deleteRecord(PLUGIN_KEY_RECORD);
      } else {
        const key = normalizeApiKeyValue(body.key);
        if (key === '') return failure(400, 'invalid-key');
        await credentials.modifyRecord(PLUGIN_KEY_RECORD, async () => ({ kind: 'api-key', key }));
      }
    } catch (error) {
      return failure(503, 'unsupported');
    }
  }
  const state = await describeKeyState(credentials);
  return Response.json({ ok: true, ...state }, { headers: { 'cache-control': 'no-store' } });
}

/**
 * Describe the two key sources without exposing either value.
 * @param credentials - the credentials service.
 * @returns supported / configured / source / per-source flags.
 */
async function describeKeyState(credentials) {
  let pluginConfigured = false;
  let sharedConfigured = false;
  try {
    if (typeof credentials.describeRecord === 'function') {
      const info = await credentials.describeRecord(PLUGIN_KEY_RECORD);
      pluginConfigured = info !== null && typeof info === 'object' && info.configured === true;
    }
  } catch (error) {
    /* Treat an unreadable record as absent. */
  }
  try {
    if (typeof credentials.describe === 'function') {
      const info = await credentials.describe(API_KEY_REF);
      sharedConfigured = info !== null && typeof info === 'object' && info.configured === true;
    }
  } catch (error) {
    /* Treat an unreadable reference as absent. */
  }
  return {
    supported: true,
    configured: pluginConfigured || sharedConfigured,
    source: sharedConfigured ? 'shared' : pluginConfigured ? 'plugin' : null,
    pluginConfigured,
    sharedConfigured,
  };
}

/**
 * Read and bound one chat request body.
 * @param request - streaming POST request.
 * @returns the parsed object, or null when missing, oversized or malformed.
 */
async function readChatBody(request) {
  try {
    const declared = Number(request.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_CHAT_BODY_BYTES) return null;
    const raw = await request.text();
    if (raw.length === 0 || raw.length > MAX_CHAT_BODY_BYTES) return null;
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch (error) {
    return null;
  }
}

/**
 * Validate the Client half's chat envelope before any network I/O.
 * @param raw - parsed request body.
 * @returns the normalized payload, or null when invalid.
 */
function normalizeChatPayload(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const system = (() => {
    if (typeof raw.system !== 'string') return '';
    const value = raw.system.trim();
    if (value === '' || value.length > MAX_SYSTEM_CHARS) return '';
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return '';
    return value;
  })();
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (model === '' || model.length > MAX_MODEL_CHARS || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) return null;
  const legacy = typeof raw.providerId !== 'string' && raw.endpoint === 'custom';
  const providerId =
    typeof raw.providerId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(raw.providerId)
      ? raw.providerId
      : legacy
        ? '__legacy'
        : 'official';
  let baseUrl = null;
  let protocol = null;
  if (providerId === '__legacy') {
    baseUrl = normalizeCustomBaseUrl(raw.baseUrl);
    if (baseUrl === null) return null;
    protocol =
      raw.protocol === 'anthropic' ? 'anthropic' : raw.protocol === 'openai-responses' ? 'openai-responses' : 'openai';
  }
  if (!Array.isArray(raw.messages) || raw.messages.length === 0 || raw.messages.length > MAX_CHAT_MESSAGES) return null;
  const messages = [];
  let chars = 0;
  let images = 0;
  let imageChars = 0;
  let fileImages = 0;
  for (const item of raw.messages) {
    const message = normalizeChatMessage(item);
    if (message === null) return null;
    chars += contentTextLength(message.content);
    if (chars > MAX_CHAT_CHARS) return null;
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block.type !== 'image') continue;
        images += 1;
        if (images > MAX_CHAT_IMAGES) return null;
        if (block.source.type === 'file') fileImages += 1;
        else {
          imageChars += block.source.data.length;
          if (imageChars > MAX_CHAT_IMAGE_CHARS) return null;
        }
      }
    }
    messages.push(message);
  }
  // A custom endpoint has no Files API, so a `file` reference would be invalid.
  if (providerId !== 'official' && fileImages > 0) return null;
  const maxTokens = Number.isFinite(raw.maxTokens) ? Math.round(raw.maxTokens) : null;
  // V3.17: explicit reasoningEffort wins; an older client's boolean maps on to high.
  const reasoningEffort =
    typeof raw.reasoningEffort === 'string' && REASONING_EFFORT_IDS.includes(raw.reasoningEffort)
      ? raw.reasoningEffort
      : raw.thinking === true
        ? 'high'
        : 'off';
  return {
    providerId,
    baseUrl,
    protocol,
    system,
    model,
    messages,
    thinking: reasoningEffort !== 'off',
    reasoningEffort,
    search: raw.search === true,
    title: providerId === 'official' && raw.title === true,
    maxTokens: maxTokens !== null && maxTokens >= 256 && maxTokens <= 64000 ? maxTokens : null,
  };
}

/**
 * Validate and normalize one user-supplied service base URL.
 * @param value - candidate URL.
 * @returns the origin plus path without a trailing slash, or null.
 */
function normalizeCustomBaseUrl(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (raw.length < 8 || raw.length > MAX_CUSTOM_BASE_URL_CHARS) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return null;
  let url;
  try {
    url = new URL(raw);
  } catch (error) {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.search !== '' || url.hash !== '') return null;
  if (url.hostname === '') return null;
  return (url.origin + url.pathname).replace(/\/+$/, '');
}

/**
 * @param baseUrl - normalized custom base URL.
 * @param protocol - 'openai' or 'anthropic'.
 * @returns the exact messages endpoint.
 */
function customMessagesUrl(baseUrl, protocol) {
  if (protocol === 'openai-responses') {
    if (/\/responses$/i.test(baseUrl)) return baseUrl;
    if (/\/v1$/i.test(baseUrl)) return baseUrl + '/responses';
    return baseUrl + '/v1/responses';
  }
  if (protocol === 'anthropic') {
    if (/\/messages$/i.test(baseUrl)) return baseUrl;
    if (/\/v1$/i.test(baseUrl)) return baseUrl + '/messages';
    return baseUrl + '/v1/messages';
  }
  if (/\/chat\/completions$/i.test(baseUrl)) return baseUrl;
  if (/\/v1$/i.test(baseUrl)) return baseUrl + '/chat/completions';
  return baseUrl + '/v1/chat/completions';
}

/**
 * Validate one message from the Client half: text plus, for user messages,
 * image blocks (Files API reference or inline base64).
 * @param raw - candidate message.
 * @returns the normalized message, or null.
 */
function normalizeChatMessage(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const role = raw.role;
  if (role === 'latest_reminder') {
    if (typeof raw.content !== 'string') return null;
    const text = raw.content.trim();
    if (text === '' || text.length > 2000) return null;
    return { role, content: text };
  }
  if (role === 'assistant') {
    const blocks = normalizeContentBlocks(raw.content, false);
    return blocks === null ? null : { role, content: blocks };
  }
  if (role === 'user') {
    if (typeof raw.content === 'string') {
      if (raw.content.length > MAX_CHAT_CHARS) return null;
      return { role, content: raw.content };
    }
    const blocks = normalizeContentBlocks(raw.content, true);
    return blocks === null ? null : { role, content: blocks };
  }
  return null;
}

/**
 * @param content - candidate content block array.
 * @param allowImages - whether image blocks are accepted (user turns only).
 * @returns the blocks without empty text entries, or null when unsupported.
 */
function normalizeContentBlocks(content, allowImages) {
  if (!Array.isArray(content) || content.length === 0 || content.length > 100) return null;
  const blocks = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object' || Array.isArray(block)) return null;
    if (block.type === 'text' && typeof block.text === 'string') {
      if (block.text !== '') blocks.push({ type: 'text', text: block.text });
      continue;
    }
    if (allowImages === true && block.type === 'image') {
      const image = normalizeImageBlock(block);
      if (image === null) return null;
      blocks.push(image);
      continue;
    }
    return null;
  }
  return blocks.length === 0 ? null : blocks;
}

/**
 * Validate one Anthropic-shaped image block. The Client half always sends this
 * shape; the Host converts it for OpenAI-style protocols.
 * @param block - `{ type: 'image', source }`.
 * @returns the normalized block, or null.
 */
function normalizeImageBlock(block) {
  const source = block.source;
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return null;
  if (source.type === 'file') {
    if (typeof source.file_id !== 'string' || !FILE_ID_PATTERN.test(source.file_id)) return null;
    return { type: 'image', source: { type: 'file', file_id: source.file_id } };
  }
  if (source.type === 'base64') {
    if (!IMAGE_MEDIA_SET.has(source.media_type)) return null;
    if (typeof source.data !== 'string') return null;
    const data = source.data.replace(/\s+/g, '');
    if (data.length < 24 || data.length > MAX_IMAGE_BASE64_CHARS) return null;
    if (data.length % 4 !== 0) return null;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
    return { type: 'image', source: { type: 'base64', media_type: source.media_type, data } };
  }
  return null;
}

/**
 * @param content - string or content block array.
 * @returns total visible text character count (images cost no text budget).
 */
function contentTextLength(content) {
  if (typeof content === 'string') return content.length;
  let total = 0;
  for (const block of content) {
    if (block.type === 'text') total += block.text.length;
  }
  return total;
}

/**
 * @param payload - normalized chat envelope (older shapes only carry thinking).
 * @returns the canonical reasoning level for upstream request building.
 */
function reasoningEffortOf(payload) {
  if (payload !== null && typeof payload === 'object') {
    if (typeof payload.reasoningEffort === 'string' && REASONING_EFFORT_IDS.includes(payload.reasoningEffort)) {
      return payload.reasoningEffort;
    }
    if (payload.thinking === true) return 'high';
  }
  return 'off';
}

/**
 * Build the exact upstream request. The Client half never chooses the system
 * prompt, the safety level, or the stream flag.
 * @param payload - normalized chat envelope.
 * @returns the Messages request body.
 */
function buildUpstreamBody(payload) {
  const tools = [{ type: 'deepseek_read_url', name: 'deepseek_read_url' }];
  if (payload.search === true) tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' });
  const effort = reasoningEffortOf(payload);
  const thinking = effort !== 'off';
  const body = {
    model: payload.model,
    system: API_SYSTEM_PROMPT,
    messages: payload.messages,
    thinking: { type: thinking ? 'enabled' : 'disabled' },
    safety_check: { level: 'high' },
    tools,
    stream: true,
  };
  if (thinking) body.output_config = { effort };
  if (payload.title === true) body.title = { enabled: true };
  if (payload.maxTokens !== null) body.max_tokens = payload.maxTokens;
  return body;
}

/**
 * Build the exact upstream request for the selected endpoint.
 * @param payload - normalized chat envelope.
 * @returns `{ url, protocol, body }`.
 */
function buildUpstreamRequest(payload, provider) {
  const resolved =
    provider !== null && provider !== undefined
      ? provider
      : payload.providerId === '__legacy'
        ? { baseUrl: payload.baseUrl, protocol: payload.protocol }
        : null;
  const custom = resolved !== null;
  if (custom) {
    const protocol = resolved.protocol;
    const baseUrl = resolved.baseUrl;
    const messages = payload.messages.filter((message) => message.role !== 'latest_reminder');
    const effort = reasoningEffortOf(payload);
    const wireEffort = effort === 'off' ? 'none' : effort;
    let body;
    if (protocol === 'openai') {
      body = { model: payload.model, messages: toOpenAiMessages(messages), stream: true };
      if (payload.system !== '') body.messages = [{ role: 'system', content: payload.system }, ...body.messages];
      // Always state the intent: relays such as token.cvte.com reason by
      // default, so omitting the field leaves thinking on when the switch is off.
      body.reasoning_effort = wireEffort;
      if (payload.search === true) body.web_search_options = {};
      if (payload.maxTokens !== null) body.max_tokens = payload.maxTokens;
    } else if (protocol === 'openai-responses') {
      body = { model: payload.model, input: toResponsesInput(messages), stream: true };
      if (payload.system !== '') body.instructions = payload.system;
      body.reasoning = { effort: wireEffort };
      if (payload.search === true) body.tools = [{ type: 'web_search' }];
      if (payload.maxTokens !== null) body.max_output_tokens = payload.maxTokens;
    } else {
      body = { model: payload.model, messages, stream: true, max_tokens: 8192 };
      if (payload.system !== '') body.system = payload.system;
      body.thinking =
        effort === 'off' ? { type: 'disabled' } : { type: 'enabled', budget_tokens: 2048 };
      if (effort !== 'off') body.output_config = { effort };
      if (payload.search === true) body.tools = [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }];
      if (payload.maxTokens !== null) body.max_tokens = payload.maxTokens;
    }
    return { url: customMessagesUrl(baseUrl, protocol), protocol, body };
  }
  return { url: DEEPSEEK_MESSAGES_URL, protocol: 'anthropic', body: buildUpstreamBody(payload) };
}

/**
 * @param block - normalized image block with a base64 source.
 * @returns a `data:` URL for OpenAI-style protocols.
 */
function imageDataUrl(block) {
  return 'data:' + block.source.media_type + ';base64,' + block.source.data;
}

/**
 * @param messages - normalized messages without reminders.
 * @returns Chat Completions message objects; images become `image_url` blocks.
 */
function toOpenAiMessages(messages) {
  return messages.map((message) => {
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    if (typeof message.content === 'string') return { role, content: message.content };
    const hasImage = message.content.some((block) => block.type === 'image');
    if (!hasImage) return { role, content: message.content.map((block) => block.text).join('') };
    return {
      role,
      content: message.content.map((block) =>
        block.type === 'text'
          ? { type: 'text', text: block.text }
          : { type: 'image_url', image_url: { url: imageDataUrl(block) } },
      ),
    };
  });
}

/**
 * @param messages - normalized messages without reminders.
 * @returns Responses API input items; images become `input_image` blocks.
 */
function toResponsesInput(messages) {
  return messages.map((message) => {
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    if (typeof message.content === 'string') return { role, content: message.content };
    const hasImage = message.content.some((block) => block.type === 'image');
    if (!hasImage) return { role, content: message.content.map((block) => block.text).join('') };
    return {
      role,
      content: message.content.map((block) =>
        block.type === 'text'
          ? { type: 'input_text', text: block.text }
          : { type: 'input_image', image_url: imageDataUrl(block) },
      ),
    };
  });
}

/**
 * @param payload - normalized chat envelope.
 * @returns whether any message references a Files API image.
 */
function payloadHasFileImages(payload) {
  return payload.messages.some(
    (message) =>
      Array.isArray(message.content) &&
      message.content.some((block) => block.type === 'image' && block.source.type === 'file'),
  );
}

/** @returns the Anthropic stop reason for one OpenAI finish reason. */
function mapOpenAiStop(reason) {
  if (reason === 'length') return 'max_tokens';
  if (reason === 'tool_calls' || reason === 'function_call') return 'tool_use';
  if (reason === 'content_filter') return 'refusal';
  return 'end_turn';
}

/** @returns Anthropic-shaped usage from one OpenAI usage object. */
function mapOpenAiUsage(usage) {
  return {
    input_tokens: Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens : 0,
    output_tokens: Number.isFinite(usage.completion_tokens) ? usage.completion_tokens : 0,
  };
}

/**
 * Rewrite one OpenAI-compatible SSE stream into the Anthropic event shape the
 * Client half already understands, so custom endpoints need no second parser.
 * @param upstreamBody - OpenAI SSE body.
 * @returns a fresh SSE stream.
 */
function openAiToAnthropicStream(upstreamBody) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return new ReadableStream({
    async start(controller) {
      const send = (event, payload) => {
        controller.enqueue(encoder.encode('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n'));
      };
      let index = 0;
      let textIndex = -1;
      let thinkIndex = -1;
      let started = false;
      let finished = false;
      let failed = false;
      let stopReason = 'end_turn';
      let usage = null;
      const start = () => {
        if (started) return;
        started = true;
        send('message_start', { type: 'message_start', message: { usage: {} } });
      };
      const openBlock = (kind) => {
        start();
        const blockIndex = index++;
        send('content_block_start', {
          type: 'content_block_start',
          index: blockIndex,
          content_block: kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' },
        });
        return blockIndex;
      };
      const ensureText = () => {
        if (textIndex === -1) textIndex = openBlock('text');
        return textIndex;
      };
      const ensureThink = () => {
        if (thinkIndex === -1) thinkIndex = openBlock('thinking');
        return thinkIndex;
      };
      const closeBlocks = () => {
        if (thinkIndex !== -1) send('content_block_stop', { type: 'content_block_stop', index: thinkIndex });
        if (textIndex !== -1) send('content_block_stop', { type: 'content_block_stop', index: textIndex });
        thinkIndex = -1;
        textIndex = -1;
      };
      const handle = (data) => {
        if (data === '[DONE]') {
          finished = true;
          return;
        }
        let chunk;
        try {
          chunk = JSON.parse(data);
        } catch (error) {
          return;
        }
        if (chunk === null || typeof chunk !== 'object') return;
        if (chunk.error !== null && typeof chunk.error === 'object') {
          const message = typeof chunk.error.message === 'string' ? chunk.error.message : 'upstream error';
          send('error', { type: 'error', error: { message: message.slice(0, 300) } });
          failed = true;
          return;
        }
        if (chunk.usage !== null && typeof chunk.usage === 'object') usage = chunk.usage;
        const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
        if (choice === null || choice === undefined) return;
        const delta = choice.delta !== null && typeof choice.delta === 'object' ? choice.delta : {};
        const reasoning =
          typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : typeof delta.reasoning === 'string'
              ? delta.reasoning
              : '';
        if (reasoning !== '') {
          const thinkingIndex = ensureThink();
          send('content_block_delta', {
            type: 'content_block_delta',
            index: thinkingIndex,
            delta: { type: 'thinking_delta', thinking: reasoning },
          });
        }
        if (typeof delta.content === 'string' && delta.content !== '') {
          const blockIndex = ensureText();
          send('content_block_delta', {
            type: 'content_block_delta',
            index: blockIndex,
            delta: { type: 'text_delta', text: delta.content },
          });
        }
        if (typeof choice.finish_reason === 'string' && choice.finish_reason !== '') {
          stopReason = mapOpenAiStop(choice.finish_reason);
        }
      };
      try {
        const reader = upstreamBody.getReader();
        let buffer = '';
        outer: while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let newline;
          while ((newline = buffer.indexOf('\n')) >= 0) {
            let line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            if (line.endsWith('\r')) line = line.slice(0, -1);
            if (line === '' || !line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '') continue;
            handle(data);
            if (finished || failed) break outer;
          }
        }
        if (!failed) {
          start();
          closeBlocks();
          const payload = { type: 'message_delta', delta: { stop_reason: stopReason } };
          if (usage !== null) payload.usage = mapOpenAiUsage(usage);
          send('message_delta', payload);
          send('message_stop', { type: 'message_stop' });
        }
      } catch (error) {
        try {
          send('error', { type: 'error', error: { message: 'upstream stream failed' } });
        } catch (cause) {
          /* The client already closed the stream. */
        }
      } finally {
        try {
          controller.close();
        } catch (cause) {
          /* Already closed. */
        }
      }
    },
  });
}

/**
 * Rewrite one OpenAI Responses API SSE stream into the Anthropic event shape.
 * @param upstreamBody - Responses API SSE body.
 * @returns a fresh SSE stream.
 */
function responsesToAnthropicStream(upstreamBody) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return new ReadableStream({
    async start(controller) {
      const send = (event, payload) => {
        controller.enqueue(encoder.encode('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n'));
      };
      let index = 0;
      let textIndex = -1;
      let thinkIndex = -1;
      let started = false;
      let finished = false;
      let failed = false;
      let stopReason = 'end_turn';
      let usage = null;
      const start = () => {
        if (started) return;
        started = true;
        send('message_start', { type: 'message_start', message: { usage: {} } });
      };
      const openBlock = (kind) => {
        start();
        const blockIndex = index++;
        send('content_block_start', {
          type: 'content_block_start',
          index: blockIndex,
          content_block: kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' },
        });
        return blockIndex;
      };
      const ensureText = () => {
        if (textIndex === -1) textIndex = openBlock('text');
        return textIndex;
      };
      const ensureThink = () => {
        if (thinkIndex === -1) thinkIndex = openBlock('thinking');
        return thinkIndex;
      };
      const closeBlocks = () => {
        if (thinkIndex !== -1) send('content_block_stop', { type: 'content_block_stop', index: thinkIndex });
        if (textIndex !== -1) send('content_block_stop', { type: 'content_block_stop', index: textIndex });
        thinkIndex = -1;
        textIndex = -1;
      };
      const emitText = (text) => {
        if (typeof text !== 'string' || text === '') return;
        const blockIndex = ensureText();
        send('content_block_delta', {
          type: 'content_block_delta',
          index: blockIndex,
          delta: { type: 'text_delta', text },
        });
      };
      const emitThinking = (text) => {
        if (typeof text !== 'string' || text === '') return;
        const blockIndex = ensureThink();
        send('content_block_delta', {
          type: 'content_block_delta',
          index: blockIndex,
          delta: { type: 'thinking_delta', thinking: text },
        });
      };
      const fail = (message) => {
        send('error', { type: 'error', error: { message: String(message || 'upstream error').slice(0, 300) } });
        failed = true;
      };
      const handle = (eventName, data) => {
        if (data === '[DONE]') {
          finished = true;
          return;
        }
        let payload;
        try {
          payload = JSON.parse(data);
        } catch (error) {
          return;
        }
        if (payload === null || typeof payload !== 'object') return;
        const type = typeof payload.type === 'string' ? payload.type : eventName;
        if (type === 'error') {
          const message =
            typeof payload.message === 'string'
              ? payload.message
              : payload.error !== null && typeof payload.error === 'object' && typeof payload.error.message === 'string'
                ? payload.error.message
                : 'upstream error';
          fail(message);
          return;
        }
        if (type === 'response.failed') {
          const error = payload.response !== null && typeof payload.response === 'object' ? payload.response.error : null;
          fail(error !== null && typeof error === 'object' && typeof error.message === 'string' ? error.message : 'upstream error');
          return;
        }
        if (type === 'response.created' || type === 'response.in_progress') {
          start();
          return;
        }
        if (type === 'response.completed') {
          const response = payload.response !== null && typeof payload.response === 'object' ? payload.response : null;
          if (response !== null && response.usage !== null && typeof response.usage === 'object') usage = response.usage;
          finished = true;
          return;
        }
        if (type === 'response.incomplete') {
          const response = payload.response !== null && typeof payload.response === 'object' ? payload.response : null;
          if (response !== null && response.usage !== null && typeof response.usage === 'object') usage = response.usage;
          const details = response !== null && response.incomplete_details !== null && typeof response.incomplete_details === 'object' ? response.incomplete_details : null;
          stopReason = details !== null && details.reason === 'max_output_tokens' ? 'max_tokens' : 'end_turn';
          finished = true;
          return;
        }
        if (type === 'response.output_text.delta') {
          emitText(payload.delta);
          return;
        }
        if (type === 'response.output_text.done') {
          if (textIndex === -1) emitText(payload.text);
          return;
        }
        if (type === 'response.refusal.delta') {
          emitText(payload.delta);
          return;
        }
        if (
          type === 'response.reasoning_summary_text.delta' ||
          type === 'response.reasoning_text.delta' ||
          type === 'response.reasoning.delta'
        ) {
          emitThinking(payload.delta);
          return;
        }
        if (type === 'response.reasoning_summary_text.done' || type === 'response.reasoning_text.done') {
          if (thinkIndex === -1) emitThinking(payload.text);
        }
      };
      try {
        const reader = upstreamBody.getReader();
        let buffer = '';
        let eventName = '';
        outer: while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let newline;
          while ((newline = buffer.indexOf('\n')) >= 0) {
            let line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            if (line.endsWith('\r')) line = line.slice(0, -1);
            if (line === '') {
              eventName = '';
              continue;
            }
            if (line.startsWith(':')) continue;
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
              continue;
            }
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '') continue;
            handle(eventName, data);
            if (finished || failed) break outer;
          }
        }
        if (!failed) {
          start();
          closeBlocks();
          const payload = { type: 'message_delta', delta: { stop_reason: stopReason } };
          if (usage !== null) {
            payload.usage = {
              input_tokens: Number.isFinite(usage.input_tokens) ? usage.input_tokens : 0,
              output_tokens: Number.isFinite(usage.output_tokens) ? usage.output_tokens : 0,
            };
          }
          send('message_delta', payload);
          send('message_stop', { type: 'message_stop' });
        }
      } catch (error) {
        try {
          send('error', { type: 'error', error: { message: 'upstream stream failed' } });
        } catch (cause) {
          /* The client already closed the stream. */
        }
      } finally {
        try {
          controller.close();
        } catch (cause) {
          /* Already closed. */
        }
      }
    },
  });
}

/**
 * Map one upstream HTTP failure onto a stable Client-facing code.
 * @param status - upstream status.
 * @param text - upstream response text.
 * @returns a JSON Response.
 */
function upstreamFailure(status, text) {
  const message = sanitizeUpstreamMessage(text);
  if (status === 401 || status === 403) return failure(401, 'key-invalid', message);
  if (status === 402) return failure(402, 'quota', message);
  if (status === 413) return failure(413, 'too-large', message);
  if (status === 429) return failure(429, 'rate-limited', message);
  if (status >= 500) return failure(502, 'server-busy', message);
  return failure(502, 'upstream', message);
}

/**
 * Keep an upstream error readable without echoing a whole HTML page.
 * @param text - raw upstream body.
 * @returns a bounded single-line message.
 */
function sanitizeUpstreamMessage(text) {
  let message = typeof text === 'string' ? text : '';
  try {
    const parsed = JSON.parse(message);
    if (parsed !== null && typeof parsed === 'object' && parsed.error !== null && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
      message = parsed.error.message;
    }
  } catch (error) {
    /* A non-JSON body is already a message. */
  }
  return message
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

/**
 * Normalize one model-produced title: first non-empty line, no wrapper
 * emphasis, quotes or `title:` prefix, single line, bounded length.
 * @param value - raw model text.
 * @returns the title, or an empty string.
 */
function normalizeTitleText(value) {
  if (typeof value !== 'string') return '';
  const line =
    value
      .split(/\r?\n/u)
      .map((item) => item.trim())
      .find((item) => item.length > 0) ?? '';
  const emphasis = /^(?<marker>\*{1,3})(?<inner>\S(?:.*\S)?)\k<marker>$/u.exec(line)?.groups;
  let title =
    emphasis !== undefined && !emphasis.inner.includes(emphasis.marker) ? emphasis.inner : line;
  title = title.replace(/^(?:标题|title)\s*[:：]\s*/iu, '');
  title = title.replace(/^["'“”「」『』]+/u, '').replace(/["'“”「」『』]+$/u, '');
  return title
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, MAX_TITLE_CHARS);
}

/**
 * Validate the Client half's title envelope before any network I/O.
 * @param raw - parsed request body.
 * @returns the normalized payload, or null when invalid.
 */
function normalizeTitlePayload(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (model === '' || model.length > MAX_MODEL_CHARS || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) return null;
  const providerId =
    typeof raw.providerId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(raw.providerId) ? raw.providerId : null;
  if (providerId === null || providerId === '__legacy') return null;
  const currentTitle = normalizeTitleText(typeof raw.currentTitle === 'string' ? raw.currentTitle : '');
  if (!Array.isArray(raw.messages) || raw.messages.length === 0 || raw.messages.length > MAX_TITLE_MESSAGES) {
    return null;
  }
  const messages = [];
  let chars = 0;
  for (const item of raw.messages) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return null;
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    if (text === '' || text.length > MAX_TITLE_MESSAGE_CHARS) return null;
    chars += text.length;
    if (chars > MAX_TITLE_INPUT_CHARS) return null;
    messages.push({ turn: messages.length + 1, text });
  }
  return { providerId, model, currentTitle, messages };
}

/**
 * Build the exact non-streaming upstream request for one title revision.
 * @param payload - normalized title envelope.
 * @param provider - resolved custom provider, or null for the official API.
 * @returns `{ url, protocol, body }`.
 */
function buildTitleRequest(payload, provider) {
  const anchored = payload.currentTitle !== '';
  const system = anchored ? TITLE_SYSTEM_PROMPT + '\n' + TITLE_STABILITY_PROMPT : TITLE_SYSTEM_PROMPT;
  const frame = anchored
    ? 'Update the session title from this JSON object:\n' +
      JSON.stringify({ currentTitle: payload.currentTitle, messages: payload.messages })
    : 'Generate the session title from this JSON array of human messages:\n' + JSON.stringify(payload.messages);
  const resolved = provider !== null && provider !== undefined ? provider : null;
  if (resolved === null) {
    return {
      url: DEEPSEEK_MESSAGES_URL,
      protocol: 'anthropic',
      body: {
        model: payload.model,
        system,
        messages: [{ role: 'user', content: frame }],
        max_tokens: TITLE_MAX_TOKENS,
        stream: false,
      },
    };
  }
  if (resolved.protocol === 'openai') {
    return {
      url: customMessagesUrl(resolved.baseUrl, 'openai'),
      protocol: 'openai',
      body: {
        model: payload.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: frame },
        ],
        max_tokens: TITLE_MAX_TOKENS,
        stream: false,
      },
    };
  }
  if (resolved.protocol === 'openai-responses') {
    return {
      url: customMessagesUrl(resolved.baseUrl, 'openai-responses'),
      protocol: 'openai-responses',
      body: {
        model: payload.model,
        instructions: system,
        input: [{ role: 'user', content: frame }],
        max_output_tokens: TITLE_MAX_TOKENS,
        stream: false,
      },
    };
  }
  return {
    url: customMessagesUrl(resolved.baseUrl, 'anthropic'),
    protocol: 'anthropic',
    body: {
      model: payload.model,
      system,
      messages: [{ role: 'user', content: frame }],
      max_tokens: TITLE_MAX_TOKENS,
      stream: false,
    },
  };
}

/**
 * Read one title out of a non-streaming response of the selected protocol.
 * @param protocol - 'anthropic', 'openai' or 'openai-responses'.
 * @param data - parsed JSON body.
 * @returns the normalized title, or an empty string.
 */
function parseTitleResponse(protocol, data) {
  if (data === null || typeof data !== 'object') return '';
  if (protocol === 'openai') {
    const choice = Array.isArray(data.choices) ? data.choices[0] : null;
    if (choice === null || typeof choice !== 'object') return '';
    const message = choice.message !== null && typeof choice.message === 'object' ? choice.message : null;
    if (message !== null) {
      if (typeof message.content === 'string') return normalizeTitleText(message.content);
      if (Array.isArray(message.content)) {
        const text = message.content
          .map((part) => (part !== null && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''))
          .join(' ');
        if (text.trim() !== '') return normalizeTitleText(text);
      }
    }
    return typeof choice.text === 'string' ? normalizeTitleText(choice.text) : '';
  }
  if (protocol === 'openai-responses') {
    if (typeof data.output_text === 'string' && data.output_text.trim() !== '') {
      return normalizeTitleText(data.output_text);
    }
    const output = Array.isArray(data.output) ? data.output : [];
    const parts = [];
    for (const item of output) {
      if (item === null || typeof item !== 'object' || !Array.isArray(item.content)) continue;
      for (const part of item.content) {
        if (part !== null && typeof part === 'object' && typeof part.text === 'string') parts.push(part.text);
      }
    }
    return normalizeTitleText(parts.join(' '));
  }
  const content = Array.isArray(data.content) ? data.content : [];
  const text = content
    .map((block) => (block !== null && typeof block === 'object' && typeof block.text === 'string' ? block.text : ''))
    .join(' ');
  return normalizeTitleText(text);
}

/**
 * Combine the request signal with the title deadline.
 * @param signal - request abort signal.
 * @returns a signal that aborts on either edge.
 */
function titleRequestSignal(signal) {
  if (typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') return signal;
  const deadline = AbortSignal.timeout(TITLE_TIMEOUT_MS);
  if (signal === undefined || signal === null) return deadline;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, deadline]);
  return deadline;
}

/**
 * Parse one title request body; it is larger than the review route because it
 * carries a bounded slice of the conversation as UTF-8.
 * @param request - buffered request.
 * @returns the parsed object, or null when the body is missing, too large or malformed.
 */
async function readTitleBody(request) {
  try {
    const declared = Number(request.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_TITLE_BODY_BYTES) return null;
    const text = await request.text();
    if (text.length === 0 || text.length > MAX_TITLE_BODY_BYTES) return null;
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch (error) {
    return null;
  }
}

/**
 * Generate one conversation title through the selected provider.
 * @param ctx - Host plugin context.
 * @param request - buffered POST request carrying the title envelope.
 * @returns `{ ok, title }` or a small JSON failure; the Client keeps the old title on failure.
 */
async function handleTitleRequest(ctx, request) {
  if (typeof globalThis.fetch !== 'function') return failure(503, 'unsupported');
  const raw = await readTitleBody(request);
  if (raw === null) return failure(400, 'invalid-request');
  const payload = normalizeTitlePayload(raw);
  if (payload === null) return failure(400, 'invalid-request');

  let provider = null;
  let keyValue = '';
  let alternateKey = '';
  if (payload.providerId === 'official') {
    const key = await resolveApiKey(ctx);
    if (key.unsupported === true) return failure(503, 'unsupported');
    if (key.missing === true) return failure(401, 'key-missing');
    keyValue = key.value;
    alternateKey = typeof key.alternate === 'string' ? key.alternate : '';
  } else {
    provider = await readProviderById(ctx, payload.providerId);
    if (provider === null) return failure(400, 'unknown-provider');
    keyValue = await readProviderKey(ctx, provider.id);
    if (keyValue === '') return failure(401, 'key-missing', 'provider requires its own API key');
  }

  const spec = buildTitleRequest(payload, provider);
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (spec.protocol === 'openai' || spec.protocol === 'openai-responses') {
    headers.authorization = 'Bearer ' + keyValue;
  } else {
    headers['x-api-key'] = keyValue;
    headers['anthropic-version'] = '2023-06-01';
  }
  const signal = titleRequestSignal(request.signal);

  let upstream;
  try {
    upstream = await globalThis.fetch(spec.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(spec.body),
      redirect: 'error',
      signal,
    });
    if (upstream.status === 401 && alternateKey !== '' && alternateKey !== keyValue) {
      const retryHeaders = { ...headers };
      if (spec.protocol === 'openai' || spec.protocol === 'openai-responses') {
        retryHeaders.authorization = 'Bearer ' + alternateKey;
      } else {
        retryHeaders['x-api-key'] = alternateKey;
      }
      await upstream.body?.cancel().catch(() => {});
      upstream = await globalThis.fetch(spec.url, {
        method: 'POST',
        headers: retryHeaders,
        body: JSON.stringify(spec.body),
        redirect: 'error',
        signal,
      });
    }
  } catch (error) {
    if (request.signal.aborted) return failure(499, 'aborted');
    return failure(502, 'network');
  }
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    return upstreamFailure(upstream.status, text);
  }
  let data = null;
  try {
    data = await upstream.json();
  } catch (error) {
    return failure(502, 'protocol');
  }
  const title = parseTitleResponse(spec.protocol, data);
  if (title === '') return failure(502, 'title-empty');
  return Response.json({ ok: true, title }, { headers: { 'cache-control': 'no-store' } });
}


export const __test = {
  ROUTE_PATH,
  MAX_TEXT_CHARS,
  handleMessageRequest,
  readJsonBody,
  isId,
  CHAT_ROUTE_PATH,
  FILE_ROUTE_PATH,
  MODELS_ROUTE_PATH,
  KEY_ROUTE_PATH,
  MAX_CHAT_CHARS,
  MAX_CHAT_BODY_BYTES,
  MAX_UPLOAD_BYTES,
  MAX_IMAGE_BASE64_CHARS,
  MAX_CHAT_IMAGES,
  API_SYSTEM_PROMPT,
  handleChatRequest,
  handleFileUploadRequest,
  sniffImageMime,
  uploadFileName,
  normalizeImageBlock,
  handleModelsRequest,
  handleKeyRequest,
  normalizeChatPayload,
  buildUpstreamBody,
  resolveApiKey,
  normalizeApiKeyValue,
  describeKeyState,
  normalizeProviderModels,
  MAX_SYSTEM_CHARS,
  sanitizeProviderRow,
  handleProvidersRequest,
  PROVIDERS_ROUTE_PATH,
  handleInfoRequest,
  INFO_ROUTE_PATH,
  TITLE_ROUTE_PATH,
  handleTitleRequest,
  normalizeTitlePayload,
  buildTitleRequest,
  parseTitleResponse,
  normalizeTitleText,
  TITLE_SYSTEM_PROMPT,
  TITLE_STABILITY_PROMPT,
  MAX_TITLE_CHARS,
  MAX_TITLE_INPUT_CHARS,
  HOST_VERSION,
  PLUGIN_KEY_RECORD,
  normalizeCustomBaseUrl,
  customMessagesUrl,
  buildUpstreamRequest,
  openAiToAnthropicStream,
  responsesToAnthropicStream,
  mapOpenAiStop,
  toOpenAiMessages,
  toResponsesInput,
  payloadHasFileImages,
};
