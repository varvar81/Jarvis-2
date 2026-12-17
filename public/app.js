const $ = id => document.getElementById(id);
let history = [];
let pending = null;
let recognition = null;
let sound = true;
let epoch = 0;
const synth = window.speechSynthesis;

function status(text, active = false) {
  $('status').textContent = text;
  $('orb').classList.toggle('active', active);
}

function add(role, text) {
  const div = document.createElement('div');
  div.className = 'msg ' + role;
  div.textContent = (role === 'user' ? 'Вы: ' : 'JARVIS: ') + text;
  $('chat').append(div);
  $('chat').scrollTop = $('chat').scrollHeight;
  return div;
}

function speak(text, turn) {
  if (!sound || !synth || !window.SpeechSynthesisUtterance) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'ru-RU';
  utterance.onstart = () => {
    if (turn === epoch) status('Говорю', true);
  };
  utterance.onend = utterance.onerror = () => {
    if (turn === epoch && !pending) status('Готов к работе');
  };
  synth.speak(utterance);
}

function makePayload(text, accessCode, provider) {
  const messages = [...history, { role: 'user', content: text }].slice(-16);
  // Keep recent context without exceeding the server's UTF-8 byte limit.
  const encoder = new TextEncoder();
  let body = JSON.stringify({ messages, accessCode, provider });
  while (messages.length > 1 && encoder.encode(body).byteLength > 50_000) {
    messages.shift();
    body = JSON.stringify({ messages, accessCode, provider });
  }
  if (encoder.encode(body).byteLength > 50_000) throw Error('Слишком длинный запрос');
  return { messages, body };
}

$('form').onsubmit = async event => {
  event.preventDefault();
  const input = $('prompt');
  const text = input.value.trim();
  const accessCode = $('pin').value;
  if (!text || pending) return;
  if (!accessCode) {
    status('Введите код доступа');
    $('pin').focus();
    return;
  }
  if (text.length > 12_000) {
    status('Слишком длинный запрос');
    return;
  }
  let payload;
  try {
    payload = makePayload(text, accessCode, $('provider').value === 'claude' ? 'claude' : 'openai');
  } catch (error) {
    status(error.message);
    return;
  }
  const turn = ++epoch;
  const controller = new AbortController();
  pending = controller;
  $('send').disabled = true;
  $('provider').disabled = true;
  recognition?.abort();
  recognition = null;
  synth?.cancel();
  input.value = '';
  const message = add('user', text);
  status('Обрабатываю запрос', true);
  const timeout = setTimeout(() => controller.abort(), 40_000);
  let answer;
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload.body,
      signal: controller.signal,
      cache: 'no-store',
    });
    let data;
    try {
      data = await response.json();
    } catch {
      throw Error('Сервер API не отвечает в формате JSON. Проверьте развёртывание Workers.');
    }
    if (!response.ok) throw Error(data.error || 'Ошибка сервера');
    if (typeof data.text !== 'string' || !data.text.trim()) throw Error('Получен пустой ответ');
    if (turn !== epoch) return;
    answer = data.text;
    history = [...payload.messages, { role: 'assistant', content: answer.slice(0, 12_000) }].slice(-16);
    add('assistant', answer);
    status('Готов к работе');
  } catch (error) {
    if (turn === epoch) {
      if (!input.value) {
        message.remove();
        input.value = text;
      } else {
        message.textContent = 'Вы (ответ не получен): ' + text;
      }
      status(controller.signal.aborted
        ? 'Время ожидания истекло. Повторите запрос.'
        : error instanceof TypeError
          ? 'Ошибка сети. Проверьте интернет и повторите запрос.'
          : error.message);
    }
  } finally {
    clearTimeout(timeout);
    if (pending === controller) {
      pending = null;
      $('send').disabled = false;
      $('provider').disabled = false;
    }
  }
  if (answer && turn === epoch) speak(answer, turn);
};

$('sound').onclick = () => {
  sound = !sound;
  $('sound').textContent = 'Звук: ' + (sound ? 'вкл' : 'выкл');
  $('sound').setAttribute('aria-pressed', String(sound));
  if (!sound) {
    synth?.cancel();
    if (!pending && $('status').textContent === 'Говорю') status('Готов к работе');
  }
};

$('clear').onclick = () => {
  epoch++;
  pending?.abort();
  pending = null;
  recognition?.abort();
  recognition = null;
  history = [];
  $('send').disabled = false;
  $('provider').disabled = false;
  $('prompt').value = '';
  $('chat').replaceChildren();
  synth?.cancel();
  status('Новый чат');
};

$('mic').onclick = () => {
  if (pending) return;
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    status('Используйте диктовку клавиатуры iPhone');
    $('prompt').focus();
    return;
  }
  if (recognition) {
    recognition.stop();
    return;
  }
  const turn = ++epoch;
  synth?.cancel();
  const rec = new Recognition();
  recognition = rec;
  rec.lang = 'ru-RU';
  rec.onstart = () => {
    if (turn === epoch) status('Слушаю', true);
  };
  rec.onresult = event => {
    if (turn !== epoch) return;
    $('prompt').value = event.results[0][0].transcript;
    status('Голос распознан');
  };
  rec.onerror = () => {
    if (turn === epoch) status('Используйте диктовку клавиатуры');
  };
  rec.onend = () => {
    if (recognition === rec) recognition = null;
    if (turn === epoch && $('status').textContent === 'Слушаю') status('Готов к работе');
  };
  try {
    rec.start();
  } catch {
    recognition = null;
    status('Микрофон недоступен');
  }
};

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
}
