export async function onRequestPost({request,env}){
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
if(!env.OPENAI_API_KEY||!env.JARVIS_ACCESS_CODE)return reply({error:'Добавьте OPENAI_API_KEY и JARVIS_ACCESS_CODE в Cloudflare'},503);
let body;try{if(Number(request.headers.get('Content-Length'))>50000)return reply({error:'Запрос слишком большой'},413);const raw=await request.text();if(raw.length>50000)return reply({error:'Запрос слишком большой'},413);body=JSON.parse(raw)}catch{return reply({error:'Некорректный запрос'},400)}
if(!body||typeof body!=='object')return reply({error:'Некорректный запрос'},400);
const {messages,accessCode}=body;
if(typeof accessCode!=='string'||accessCode!==env.JARVIS_ACCESS_CODE)return reply({error:'Неверный код доступа'},401);
if(!Array.isArray(messages)||!messages.length||messages.length>16||messages.some(m=>!m||!['user','assistant'].includes(m.role)||typeof m.content!=='string'||m.content.length>12000))return reply({error:'Некорректные сообщения'},400);
try{const r=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+env.OPENAI_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({model:env.OPENAI_MODEL||'gpt-4.1-mini',messages:[{role:'system',content:'Ты JARVIS, персональный ИИ-помощник. Отвечай кратко и точно на языке пользователя. Не утверждай, что управляешь устройством или имеешь доступ к интернет-поиску без инструментов.'},...messages],max_completion_tokens:1000})});
if(!r.ok)return reply({error:r.status===401?'OpenAI: проверьте API-ключ':r.status===429?'OpenAI: проверьте баланс и лимиты':'Ошибка OpenAI API ('+r.status+')'},502);
const data=await r.json();return reply({text:data.choices?.[0]?.message?.content||'Нет ответа'})}catch{return reply({error:'Не удалось связаться с OpenAI'},502)}}