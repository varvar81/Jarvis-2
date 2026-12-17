import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker.js';
import { onRequest as pagesChat } from '../functions/api/chat.js';
import { onRequest as pagesHealth } from '../functions/api/health.js';

const env = {
  OPENAI_API_KEY: 'test-api-key',
  JARVIS_ACCESS_CODE: 'test-access-code',
  ASSETS: { fetch: async request => new Response(new URL(request.url).pathname) },
};
const request = (path, method = 'GET', body) =>
  new Request('https://example.test' + path, { method, body });
const chat = body => request('/api/chat', 'POST', JSON.stringify(body));
const messages = [{ role: 'user', content: 'Привет' }];
const payload = { messages, accessCode: env.JARVIS_ACCESS_CODE };

test('static assets reach binding; API never falls back to HTML', async () => {
  assert.equal(await (await worker.fetch(request('/'), env)).text(), '/');
  assert.equal(await (await worker.fetch(request('/app.js'), env)).text(), '/app.js');
  for (const path of ['/api', '/api/not-found']) {
    const response = await worker.fetch(request(path), env);
    assert.equal(response.status, 404);
    assert.equal(typeof (await response.json()).error, 'string');
  }
});

test('health is non-cacheable, reports configuration without exposing secrets', async () => {
  const response = await worker.fetch(request('/api/health'), env);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { version: '2.1.1', configured: true });
  assert.deepEqual(await (await worker.fetch(request('/api/health'), {})).json(),
    { version: '2.1.1', configured: false });
  assert.equal(await (await worker.fetch(request('/api/health', 'HEAD'), env)).text(), '');
  assert.equal((await worker.fetch(request('/api/health', 'POST'), env)).status, 405);
  assert.equal((await pagesHealth({ request: request('/api/health'), env })).status, 200);
});

test('invalid methods, unconfigured secrets and malformed input fail safely', async () => {
  const response = await worker.fetch(request('/api/chat'), env);
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('Allow'), 'POST');
  assert.equal((await worker.fetch(chat(payload), {})).status, 503);
  assert.equal((await worker.fetch(request('/api/chat', 'POST', '{'), env)).status, 400);
  assert.equal((await worker.fetch(chat(null), env)).status, 400);
  assert.equal((await worker.fetch(chat({ ...payload, accessCode: 'wrong' }), env)).status, 401);
  assert.equal((await worker.fetch(chat({ ...payload, messages: [] }), env)).status, 400);
  assert.equal((await worker.fetch(chat({ ...payload, messages: [{ role: 'system', content: 'test' }] }), env)).status, 400);
  assert.equal((await worker.fetch(chat({ ...payload, messages: [{ role: 'user', content: ' ' }] }), env)).status, 400);
  assert.equal((await worker.fetch(chat({ ...payload, messages: [{ role: 'user', content: 'x'.repeat(12_001) }] }), env)).status, 400);
});

test('body limit applies to UTF-8 requests without Content-Length', async () => {
  const response = await worker.fetch(chat({ ...payload, extra: 'я'.repeat(30_000) }), env);
  assert.equal(response.status, 413);
});

test('valid chat forwards sanitized messages and returns answer', async t => {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(init.headers.Authorization, 'Bearer test-api-key');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'custom-model');
    assert.equal(body.messages[0].role, 'system');
    assert.deepEqual(body.messages.slice(1), messages);
    assert.equal(body.accessCode, undefined);
    return Response.json({ choices: [{ message: { content: 'Здравствуйте!' } }] });
  });
  const response = await worker.fetch(chat({ ...payload, messages: [{ ...messages[0], extra: 'ignored' }] }),
    { ...env, OPENAI_MODEL: 'custom-model' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: 'Здравствуйте!' });
  const pagesResponse = await pagesChat({ request: chat(payload), env: { ...env, OPENAI_MODEL: 'custom-model' } });
  assert.equal(pagesResponse.status, 200);
});

test('wrong access code does not call OpenAI', async t => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw Error('should not call'); });
  assert.equal((await worker.fetch(chat({ ...payload, accessCode: 'wrong' }), env)).status, 401);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('upstream errors, invalid JSON and empty answers return controlled responses', async t => {
  let upstream = () => new Response('private upstream error', { status: 429 });
  t.mock.method(globalThis, 'fetch', async () => upstream());
  let response = await worker.fetch(chat(payload), env);
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /баланс/);
  upstream = () => new Response('not JSON');
  assert.equal((await worker.fetch(chat(payload), env)).status, 502);
  upstream = () => Response.json({ choices: [] });
  assert.equal((await worker.fetch(chat(payload), env)).status, 502);
  upstream = () => { throw Error('network down'); };
  assert.equal((await worker.fetch(chat(payload), env)).status, 502);
});
