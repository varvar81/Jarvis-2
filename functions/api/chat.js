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

export function isConfigured(env) {
  return Boolean(env.OPENAI_API_KEY && env.JARVIS_ACCESS_CODE);
}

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
    return json({ error: 'Добавьте OPENAI_API_KEY и JARVIS_ACCESS_CODE в Cloudflare' }, 503);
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
  const { messages, accessCode } = body;
  if (!await sameCode(accessCode, env.JARVIS_ACCESS_CODE)) {
    return json({ error: 'Неверный код доступа' }, 401);
  }
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES ||
      messages.at(-1)?.role !== 'user' ||
      messages.some(m => !m || !['user', 'assistant'].includes(m.role) ||
        typeof m.content !== 'string' || !m.content.trim() || m.content.length > MAX_MESSAGE_LENGTH)) {
    return json({ error: 'Некорректные сообщения' }, 400);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.OPENAI_API_KEY,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: env.OPENAI_MODEL || 'gpt-4.1-mini',
        messages: [
          { role: 'system', content: 'Ты JARVIS, персональный ИИ-помощник. Отвечай кратко и точно на языке пользователя. Не утверждай, что управляешь устройством или имеешь доступ к интернет-поиску без инструментов.' },
          ...messages.map(({ role, content }) => ({ role, content })),
        ],
        max_completion_tokens: 1000,
      }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const error = response.status === 401
        ? 'OpenAI: проверьте API-ключ'
        : response.status === 429
          ? 'OpenAI: проверьте баланс и лимиты'
          : 'Ошибка OpenAI API (' + response.status + ')';
      return json({ error }, 502);
    }
    const data = await response.json();
    const answer = data.choices?.[0]?.message;
    const text = answer?.content || answer?.refusal;
    if (typeof text !== 'string' || !text.trim()) {
      return json({ error: 'OpenAI вернул пустой ответ. Повторите запрос.' }, 502);
    }
    return json({ text });
  } catch {
    return controller.signal.aborted
      ? json({ error: 'OpenAI не ответил вовремя. Повторите запрос.' }, 504)
      : json({ error: 'Не удалось связаться с OpenAI' }, 502);
  } finally {
    clearTimeout(timeout);
  }
}

export function onRequest({ request, env }) {
  return handleChat(request, env);
}
