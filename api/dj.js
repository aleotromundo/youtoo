function clean(value, max = 240) {
  return String(value || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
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

async function cloudReply(message, context) {
  const apiKey = process.env.DJ_AI_API_KEY || process.env.OPENAI_API_KEY;
  const baseUrl = String(process.env.DJ_AI_API_URL || process.env.OPENAI_API_BASE || 'https://api.openai.com/v1').replace(/\/$/, '');
  if (!apiKey) return null;
  const model = process.env.DJ_AI_MODEL || 'gpt-6-luna';
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      max_completion_tokens: 220,
      reasoning: { effort: 'low' },
      messages: [
        { role: 'system', content: 'Sos YouToo DJ, un DJ breve, cálido y claro. Respondé en español rioplatense. No inventes canciones ni afirmes que ejecutaste acciones. La interfaz controla la cola con acciones validadas aparte. Respondé en una o dos frases.' },
        { role: 'user', content: JSON.stringify({ message: clean(message), context: context || {} }) }
      ]
    })
  });
  if (!response.ok) return null;
  const data = await response.json();
  return clean(data?.choices?.[0]?.message?.content, 420) || null;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ message: 'Método no permitido' });
  const message = clean(req.body?.message);
  if (!message) return res.status(400).json({ message: 'Escribí qué querés escuchar.' });
  const context = req.body?.context && typeof req.body.context === 'object' ? req.body.context : {};
  let messageText = null;
  try { messageText = await cloudReply(message, context); } catch (_) {}
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ message: messageText || localReply(message, context), mode: messageText ? 'cloud' : 'local' });
}
