import { handleChat, json } from './functions/api/chat.js';
import { handleHealth } from './functions/api/health.js';

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/api/chat') return handleChat(request, env);
    if (path === '/api/health') return handleHealth(request, env);
    if (path === '/api' || path.startsWith('/api/')) {
      return json({ error: 'Маршрут API не найден' }, 404);
    }
    return env.ASSETS.fetch(request);
  },
};
