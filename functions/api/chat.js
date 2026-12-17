// Shared handler for Cloudflare Workers and Pages Functions.
const MAX_BODY_BYTES = 50_000;
const MAX_MESSAGES = 16;
const MAX_MESSAGE_LENGTH = 12_000;

export function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', ...headers },
  });
}

export function configuredProviders(env) {
  return {
    openai: Boolean(env.OPENAI_API_KEY && env.JARVIS_ACCESS_CODE),
    claude: Boolean(env.ANTHROPIC_API_KEY && env.JARVIS_ACCESS_CODE),
  };
}

export function isConfigured(env) {
  const { openai, claude } = configuredProviders(env);
  return openai || claude;
}

const SYSTEM_PROMPT = 'Ты JARVIS, персональный ИИ-помощник. Отвечай кратко и точно на языке пользователя. Не утверждай, что управляешь устройством или имеешь доступ к интернет-поиску без инструментов.';

async function readBody(request) {
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) {
    throw new RangeError('body');
  }
  if (!request.body) throw new SyntaxError('body');
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let raw = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        // Do not buffer an arbitrarily large request, even without Content-Length.
        reader.cancel().catch(() => {});
        throw new RangeError('body');
      }
      raw += decoder.decode(value, { stream: true });
    }
    return JSON.parse(raw + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

async function sameCode(provided, expected) {
  if (typeof provided !== 'string') return false;
  // Compare fixed-size hashes instead of stopping at the first mismatched character.
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([provided, expected].map(async value =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
  ));
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

export async function handleChat(request, env) {
  if (request.method !== 'POST') {
    return json({ error: 'Используйте POST' }, 405, { Allow: 'POST' });
  }
  if (!isConfigured(env)) {
    return json({ error: 'Добавьте JARVIS_ACCESS_CODE и ключ OPENAI_API_KEY или ANTHROPIC_API_KEY в Cloudflare' }, 503);
  }
  let body;
  try {
    body = await readBody(request);
  } catch (error) {
    return error instanceof RangeError
      ? json({ error: 'Запрос слишком большой' }, 413)
      : json({ error: 'Некорректный запрос' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ error: 'Некорректный запрос' }, 400);
  }

  // Keep the existing accessCode field compatible with already installed clients.
  const { messages, accessCode, provider = 'openai' } = body;
  if (!await sameCode(accessCode, env.JARVIS_ACCESS_CODE)) {
    return json({ error: 'Неверный код доступа' }, 401);
  }
  if (provider !== 'openai' && provider !== 'claude') {
    return json({ error: 'Неизвестная модель ИИ' }, 400);
  }
  if (!configuredProviders(env)[provider]) {
    return json({ error: provider === 'claude'
      ? 'Claude не подключён. Добавьте ANTHROPIC_API_KEY в Cloudflare.'
      : 'GPT не подключён. Добавьте OPENAI_API_KEY в Cloudflare.' }, 503);
  }
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES ||
      messages.at(-1)?.role !== 'user' ||
      messages.some(m => !m || !['user', 'assistant'].includes(m.role) ||
        typeof m.content !== 'string' || !m.content.trim() || m.content.length > MAX_MESSAGE_LENGTH)) {
    return json({ error: 'Некорректные сообщения' }, 400);
  }

  const claude = provider === 'claude';
  const name = claude ? 'Claude' : 'OpenAI';
  const cleanMessages = messages.map(({ role, content }) => ({ role, content }));
  // The context window can start with an assistant message after truncation.
  // Claude conversations start with a user message.
  if (claude && cleanMessages[0].role === 'assistant') cleanMessages.shift();

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(claude
      ? 'https://api.anthropic.com/v1/messages'
      : 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: claude ? {
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2026-10-21',
        'Content-Type': 'application/json',
      } : {
        Authorization: 'Bearer ' + env.OPENAI_API_KEY,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify(claude ? {
        model: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
        system: SYSTEM_PROMPT,
        messages: cleanMessages,
        max_tokens: 1000,
      } : {
        model: env.OPENAI_MODEL || 'gpt-4.1-mini',
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...cleanMessages],
        max_completion_tokens: 1000,
      }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const error = response.status === 401 || response.status === 403
        ? name + ': проверьте API-ключ и права доступа'
        : response.status === 429 || response.status === 402
          ? name + ': проверьте баланс и лимиты'
          : 'Ошибка ' + name + ' API (' + response.status + ')';
      return json({ error }, 502);
    }
    const data = await response.json();
    const answer = data.choices?.[0]?.message;
    const text = claude
      ? (Array.isArray(data.content) ? data.content
        .filter(block => block?.type === 'text' && typeof block.text === 'string')
        .map(block => block.text).join('\n') : '')
      : answer?.content || answer?.refusal;
    if (typeof text !== 'string' || !text.trim()) {
      return json({ error: name + ' вернул пустой ответ. Повторите запрос.' }, 502);
    }
    return json({ text });
  } catch {
    return controller.signal.aborted
      ? json({ error: name + ' не ответил вовремя. Повторите запрос.' }, 504)
      : json({ error: 'Не удалось связаться с ' + name }, 502);
  } finally {
    clearTimeout(timeout);
  }
}

export function onRequest({ request, env }) {
  return handleChat(request, env);
}
