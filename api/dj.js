let cachedGeminiModelsPromise = null;

function clean(value, max = 240) {
  return String(value || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function usableAiText(value) {
  const text = clean(value, 420);
  if (text.length < 20) return null;
  if (/[¿¡,:;([{\/]$/.test(text)) return null;
  return text;
}

function localReply(message, context) {
  const text = clean(message).toLowerCase();
  const current = context?.current;
  if (/energ|bailable|subir|arriba/.test(text)) return 'Puedo subir la energía. Elegí “Más energía” o pedime un género concreto y preparo una nueva radio.';
  if (/tranquil|relaj|calma|suave/.test(text)) return 'Vamos a bajar un cambio. Buscá una canción de referencia y la uso para armar una sesión más tranquila.';
  if (/letra|lyrics/.test(text)) return 'La letra se consulta desde el panel de letras de YouToo cuando la pista tiene una fuente verificada.';
  if (current) return `Estás escuchando “${clean(current.title, 100)}”${current.artist ? ` de ${clean(current.artist, 80)}` : ''}. Puedo buscar algo parecido, cambiar el clima o sumar pistas a la Playlist.`;
  return 'Soy el DJ de YouToo. Puedo ayudarte a elegir música y controlar la Playlist sin ejecutar enlaces ni comandos arbitrarios.';
}

function normalizeGeminiModel(value) {
  const model = String(value || '').trim();
  return model ? model.replace(/^models\//, '') : '';
}

function modelRank(model) {
  const id = String(model?.baseModelId || model?.name || '').toLowerCase();
  const methods = Array.isArray(model?.supportedGenerationMethods) ? model.supportedGenerationMethods : [];
  if (!methods.includes('generateContent')) return -1;
  if (/embedding|aqa|tts|image|audio|robotics|computer-use/.test(id)) return -1;
  let score = 0;
  if (/flash/.test(id)) score += 100;
  if (/gemini/.test(id)) score += 20;
  if (/pro/.test(id)) score += 10;
  if (/experimental|exp/.test(id)) score -= 100;
  const version = id.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] || '0';
  score += Number(version) || 0;
  return score;
}

async function chooseGeminiModels(apiKey) {
  const configured = normalizeGeminiModel(process.env.GEMINI_MODEL);
  if (configured) return [configured];
  return ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview'];
  if (!cachedGeminiModelsPromise) {
    cachedGeminiModelsPromise = fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`)
      .then(async response => {
        if (!response.ok) throw new Error('gemini_model_list_failed');
        const data = await response.json();
        const selected = (data.models || []).map(model => ({ model, score: modelRank(model) }))
          .filter(item => item.score >= 0)
          .sort((a, b) => b.score - a.score)
          .map(item => normalizeGeminiModel(item.model?.baseModelId || item.model?.name))
          .filter(Boolean)
          .filter((model, index, list) => list.indexOf(model) === index)
          .slice(0, 5);
        if (!selected.length) throw new Error('gemini_no_text_model');
        return selected;
      })
      .catch(error => { cachedGeminiModelsPromise = null; throw error; });
  }
  return cachedGeminiModelsPromise;
}

function djSystemPrompt() {
  return 'Sos el DJ de YouToo, un asistente musical en español rioplatense, cálido y breve (1 a 3 frases). Tenés contexto real de la sesión: canción actual, playlist, historial (con su total) y favoritos. Reglas de honestidad: basate en el total del historial que recibís; si hay pocas canciones, decilo con naturalidad (por ejemplo: "con estas pocas escuchas todavía no hay un patrón claro") y nunca afirmes "venís escuchando mucho X" ni inventes gustos habituales si el total es bajo. Podés recomendar a partir de la canción actual y del clima, marcando que es una sugerencia. No afirmes que ejecutaste acciones (play, pausa, agregar a la cola): eso lo controla la interfaz con comandos validados aparte, y si la persona quiere algo concreto, invitala a pedirlo en forma simple, por ejemplo: "Poné algo de Queen". No inventes letras ni datos falsos de la sesión.';
}
function djUserPayload(message, context) {
  const pick = list => (Array.isArray(list) ? list.slice(0, 30) : []).map(s => ({ title: clean(s?.title, 80), artist: clean(s?.artist, 60) })).filter(s => s.title);
  return JSON.stringify({
    message: clean(message),
    sesion: {
      sonandoAhora: context?.current ? { title: clean(context.current.title, 100), artist: clean(context.current.artist, 80) } : null,
      reproduciendo: typeof context?.playing === 'boolean' ? context.playing : null,
      playlist: pick(context?.queue),
      historialReciente: pick(context?.history),
      historialTotal: Number.isFinite(Number(context?.historyTotal)) ? Number(context.historyTotal) : (Array.isArray(context?.history) ? context.history.length : 0),
      favoritos: pick(context?.favorites),
      favoritosTotal: Number.isFinite(Number(context?.favoritesTotal)) ? Number(context.favoritesTotal) : (Array.isArray(context?.favorites) ? context.favorites.length : 0)
    },
    conversacionPrevia: (Array.isArray(context?.historyTurns) ? context.historyTurns.slice(-6) : []).map(m => ({ role: m.role === 'dj' ? 'DJ' : 'usuario', text: clean(m.text, 200) }))
  });
}
async function geminiReply(message, context) {
  const apiKey = String((process.env.GEMINI_API_KEY || process.env.GEMINI_PI_KEY) || '').trim();
  if (!apiKey) return null;
  const models = await chooseGeminiModels(apiKey);
  for (const model of models) {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: djSystemPrompt() }] },
        contents: [{ role: 'user', parts: [{ text: djUserPayload(message, context || {}) }] }],
        generationConfig: { maxOutputTokens: 420, temperature: 0.7 }
      })
    });
    if (!response.ok) continue;
    const data = await response.json();
    const text = usableAiText((data?.candidates?.[0]?.content?.parts || []).map(part => part?.text || '').join(' '));
    if (text) return text;
  }
  return null;
}

async function openAiReply(message, context) {
  const apiKey = process.env.DJ_AI_API_KEY || process.env.OPENAI_API_KEY;
  const baseUrl = String(process.env.DJ_AI_API_URL || process.env.OPENAI_API_BASE || '').replace(/\/$/, '');
  if (!apiKey || !baseUrl) return null;
  const model = process.env.DJ_AI_MODEL;
  if (!model) return null;
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, max_completion_tokens: 220, messages: [
      { role: 'system', content: djSystemPrompt() },
      { role: 'user', content: djUserPayload(message, context || {}) }
    ] })
  });
  if (!response.ok) return null;
  const data = await response.json();
  return usableAiText(data?.choices?.[0]?.message?.content);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ message: 'Método no permitido' });
  const message = clean(req.body?.message);
  if (!message) return res.status(400).json({ message: 'Escribí qué querés escuchar.' });
  const context = req.body?.context && typeof req.body.context === 'object' ? req.body.context : {};
  let messageText = null;
  let mode = 'local';
  try {
    if ((process.env.GEMINI_API_KEY || process.env.GEMINI_PI_KEY)) {
      messageText = await geminiReply(message, context);
      mode = 'gemini';
    } else {
      messageText = await openAiReply(message, context);
      mode = messageText ? 'cloud' : 'local';
    }
  } catch (_) {}
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ message: messageText || localReply(message, context), mode: messageText ? mode : 'local' });
}
