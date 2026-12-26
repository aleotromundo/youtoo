let cachedGeminiModelsPromise = null;

function rankGeminiModel(model) {
  const id = String(model?.baseModelId || model?.name || '').toLowerCase();
  const methods = Array.isArray(model?.supportedGenerationMethods) ? model.supportedGenerationMethods : [];
  if (!methods.includes('generateContent') || /embedding|aqa|tts|image|audio|robotics|computer-use/.test(id)) return -1;
  let score = /flash/.test(id) ? 100 : 0;
  if (/gemini/.test(id)) score += 20;
  if (/pro/.test(id)) score += 10;
  if (/experimental|exp/.test(id)) score -= 100; // preview Flash verificado OK, no penalizar
  score += Number(id.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] || 0);
  return score;
}

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
async function chooseGeminiModel(apiKey) {
  const configured = String(process.env.GEMINI_MODEL || '').trim().replace(/^models\//, '');
  if (configured) return configured;
  // Verificado en vivo el 2026-12-25: gemini-flash-latest da 429 (cuota);
  // gemini-3.5-flash-lite responde 200. Preview solo si el default falla.
  return DEFAULT_GEMINI_MODEL;
  if (!cachedGeminiModelsPromise) {
    cachedGeminiModelsPromise = fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`)
      .then(async response => {
        if (!response.ok) throw new Error('No se pudo consultar el modelo de traducción');
        const data = await response.json();
        const selected = (data.models || []).map(model => ({ model, score: rankGeminiModel(model) }))
          .filter(item => item.score >= 0)
          .sort((a, b) => b.score - a.score)[0]?.model;
        const model = String(selected?.baseModelId || selected?.name || '').replace(/^models\//, '');
        if (!model) throw new Error('No hay un modelo de texto disponible para traducir');
        return model;
      })
      .catch(error => { cachedGeminiModelsPromise = null; throw error; });
  }
  return cachedGeminiModelsPromise;
}

async function translateWithGemini(text) {
  const apiKey = String((process.env.GEMINI_API_KEY || process.env.GEMINI_PI_KEY) || '').trim();
  const model = await chooseGeminiModel(apiKey);
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: 'Translate the supplied song lyrics into natural Spanish. Preserve every line, stanza, repetition, punctuation, bracketed vocal cue, and order. Do not summarize, censor, add explanations, or include the source text. Return only the Spanish translation, preserving line breaks.' }] },
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { maxOutputTokens: 8000, temperature: 0.15 }
    }),
    signal: AbortSignal.timeout(25000)
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message || 'El proveedor de IA no pudo traducir la letra');
  const translatedText = (data?.candidates?.[0]?.content?.parts || []).map(part => part?.text || '').join('').trim();
  if (!translatedText) throw new Error('El proveedor de IA no devolvió una traducción');
  return translatedText;
}

async function translateWithOpenAICompatible(text) {
  const apiKey = String((process.env.DJ_AI_API_KEY || process.env.OPENAI_API_KEY) || '').trim();
  const baseUrl = String((process.env.DJ_AI_API_URL || process.env.OPENAI_API_BASE) || '').replace(/\/$/, '');
  const model = String((process.env.DJ_AI_MODEL || process.env.OPENAI_MODEL) || '').trim();
  if (!apiKey || !baseUrl || !model) throw new Error('No hay un proveedor de traducción configurado');
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      temperature: 0.15,
      max_completion_tokens: 8000,
      messages: [
        { role: 'system', content: 'Translate the supplied song lyrics into natural Spanish. Preserve every line, stanza, repetition, punctuation, bracketed vocal cue, and order. Do not summarize, censor, add explanations, or include the source text. Return only the Spanish translation, preserving line breaks.' },
        { role: 'user', content: text }
      ]
    }),
    signal: AbortSignal.timeout(25000)
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message || 'El proveedor de IA no pudo traducir la letra');
  const translatedText = String(data?.choices?.[0]?.message?.content || '').trim();
  if (!translatedText) throw new Error('El proveedor de IA no devolvió una traducción');
  return translatedText;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: { message: 'Método no permitido' } });
  }
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) return res.status(400).json({ error: { message: 'No se recibió una letra para traducir' } });
  if (text.length > 16000) return res.status(413).json({ error: { message: 'La letra supera el máximo admitido para traducir' } });
  if (req.body?.targetLanguage !== 'es') return res.status(400).json({ error: { message: 'Solo se admite traducción al español' } });

  const geminiKey = String((process.env.GEMINI_API_KEY || process.env.GEMINI_PI_KEY) || '').trim();
  const hasFallback = !!(String((process.env.DJ_AI_API_KEY || process.env.OPENAI_API_KEY) || '').trim()
    && String((process.env.DJ_AI_API_URL || process.env.OPENAI_API_BASE) || '').trim()
    && String((process.env.DJ_AI_MODEL || process.env.OPENAI_MODEL) || '').trim());
  if (!geminiKey && !hasFallback) {
    return res.status(503).json({ error: { message: 'La traducción no está configurada en el servidor: falta la clave de Gemini en Vercel (Production)' } });
  }
  try {
    let translatedText = null;
    if (geminiKey) {
      try { translatedText = await translateWithGemini(text); }
      catch (geminiError) {
        console.error('[lyrics-translation] Gemini falló, probando proveedor alternativo:', geminiError?.message || geminiError);
        if (!hasFallback) throw geminiError;
      }
    }
    if (!translatedText) translatedText = await translateWithOpenAICompatible(text);
    return res.status(200).json({ translatedText, language: 'es' });
  } catch (error) {
    console.error('[lyrics-translation] translation request failed:', error?.message || error);
    const unavailable = /No hay un proveedor de traducción configurado/.test(error?.message || '');
    return res.status(unavailable ? 503 : 502).json({ error: { message: unavailable ? 'La traducción no está configurada en el servidor' : 'No se pudo traducir la letra ahora' } });
  }
}
