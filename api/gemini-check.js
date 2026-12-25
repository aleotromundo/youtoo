// Diagnóstico temporal: https://youtoofly.vercel.app/api/gemini-check
// No devuelve la clave. Dice si existe, si Google la acepta y si Gemini responde.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const keyName = process.env.GEMINI_API_KEY ? 'GEMINI_API_KEY' : (process.env.GEMINI_PI_KEY ? 'GEMINI_PI_KEY' : null);
  const apiKey = String((process.env.GEMINI_API_KEY || process.env.GEMINI_PI_KEY) || '').trim();
  const out = {
    claveEncontrada: !!apiKey,
    nombreVariable: keyName,
    largoClave: apiKey.length,
    empiezaComoGoogle: apiKey.startsWith('AIza'),
    tieneEspacios: /\s/.test(apiKey),
    googleModelsStatus: null,
    modelosDisponibles: 0,
    modeloElegido: null,
    geminiGenerateStatus: null,
    respuestaGemini: null,
    errorGoogle: null,
    veredicto: null
  };
  if (!apiKey) { out.veredicto = 'FALTA LA CLAVE en Vercel Production (redeployar después de cargarla)'; return res.status(200).json(out); }
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`, { signal: AbortSignal.timeout(20000) });
    out.googleModelsStatus = r.status;
    const data = await r.json().catch(() => null);
    if (!r.ok) {
      out.errorGoogle = String(data?.error?.message || '').slice(0, 300);
      out.veredicto = 'GOOGLE RECHAZA LA CLAVE (inválida, revocada o pegada mal)';
      return res.status(200).json(out);
    }
    const models = (data.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && !/embedding|tts|image|audio/i.test(m.name || ''));
    out.modelosDisponibles = models.length;
    const chosen = process.env.GEMINI_MODEL || (models.find(m => /flash/i.test(m.name)) || models[0] || {}).name || '';
    out.modeloElegido = String(chosen).replace(/^models\//, '');
    if (!out.modeloElegido) { out.veredicto = 'LA CLAVE ANDA PERO NO HAY MODELO DE TEXTO DISPONIBLE'; return res.status(200).json(out); }
    const g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(out.modeloElegido)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Respondé solo: OK' }] }], generationConfig: { maxOutputTokens: 20, temperature: 0 } }),
      signal: AbortSignal.timeout(25000)
    });
    out.geminiGenerateStatus = g.status;
    const gd = await g.json().catch(() => null);
    if (!g.ok) {
      out.errorGoogle = String(gd?.error?.message || '').slice(0, 300);
      out.veredicto = 'LA CLAVE ES VÁLIDA PERO GEMINI FALLA AL RESPONDER (cuota, modelo o región)';
      return res.status(200).json(out);
    }
    out.respuestaGemini = (gd?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim().slice(0, 100);
    out.veredicto = 'GEMINI FUNCIONA BIEN: el problema no es la API';
    return res.status(200).json(out);
  } catch (e) {
    out.errorGoogle = String(e?.message || e).slice(0, 300);
    out.veredicto = 'ERROR DE RED/TIMEOUT al contactar Google';
    return res.status(200).json(out);
  }
}
