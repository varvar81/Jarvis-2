import { configuredProviders, isConfigured, json } from './chat.js';

export function handleHealth(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'Используйте GET' }, 405, { Allow: 'GET, HEAD' });
  }
  const response = json({ version: '2.1.2', configured: isConfigured(env), providers: configuredProviders(env) });
  return request.method === 'HEAD'
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}

export function onRequest({ request, env }) {
  return handleHealth(request, env);
}
