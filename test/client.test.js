import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
function client(fetch) {
  const elements = {};
  const make = () => ({
    value: '', textContent: '', children: [], disabled: false,
    classList: { toggle() {} },
    append(child) { this.children.push(child); child.parent = this; },
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
    replaceChildren() { this.children = []; },
    focus() {}, setAttribute() {},
  });
  const document = { getElementById: id => elements[id] ??= make(), createElement: make };
  vm.runInNewContext(source, { document, window: {}, navigator: {}, fetch,
    AbortController, TextEncoder, setTimeout, clearTimeout });
  elements.prompt ??= make();
  elements.pin ??= make();
  elements.pin.value = 'test-code';
  return { elements, submit(text) {
    elements.prompt.value = text;
    return elements.form.onsubmit({ preventDefault() {} });
  } };
}

test('a failed API request restores the prompt and permits retry', async () => {
  let calls = 0;
  const { elements, submit } = client(async (url, init) => {
    assert.equal(url, '/api/chat');
    assert.equal(JSON.parse(init.body).accessCode, 'test-code');
    return ++calls === 1
      ? Response.json({ error: 'Ошибка теста' }, { status: 502 })
      : Response.json({ text: 'Ответ' });
  });
  await submit('Привет');
  assert.equal(elements.prompt.value, 'Привет');
  assert.equal(elements.send.disabled, false);
  assert.equal(elements.chat.children.length, 0);
  await submit(elements.prompt.value);
  assert.equal(elements.chat.children.length, 2);
  assert.equal(elements.chat.children[1].textContent, 'JARVIS: Ответ');
});

test('new chat cancels a pending request and ignores its late result', async () => {
  let resolveOld;
  let oldSignal;
  let calls = 0;
  const { elements, submit } = client(async (_url, init) => {
    if (++calls === 1) {
      oldSignal = init.signal;
      return new Promise(resolve => { resolveOld = resolve; });
    }
    assert.equal(JSON.parse(init.body).messages.length, 1);
    return Response.json({ text: 'Новый ответ' });
  });
  const old = submit('Старый запрос');
  elements.clear.onclick();
  assert.equal(oldSignal.aborted, true);
  assert.equal(elements.send.disabled, false);
  await submit('Новый запрос');
  resolveOld(Response.json({ text: 'Старый ответ' }));
  await old;
  assert.deepEqual(elements.chat.children.map(child => child.textContent),
    ['Вы: Новый запрос', 'JARVIS: Новый ответ']);
});

test('selecting Claude sends provider and preserves conversation context', async () => {
  const requests = [];
  const { elements, submit } = client(async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return Response.json({ text: 'Ответ' });
  });
  await submit('Первый запрос');
  elements.provider.value = 'claude';
  await submit('Второй запрос');
  assert.equal(requests[0].provider, 'openai');
  assert.equal(requests[1].provider, 'claude');
  assert.deepEqual(requests[1].messages, [
    { role: 'user', content: 'Первый запрос' },
    { role: 'assistant', content: 'Ответ' },
    { role: 'user', content: 'Второй запрос' },
  ]);
  assert.equal(elements.provider.disabled, false);
});
