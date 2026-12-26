// Diagnóstico temporal: https://youtoofly.vercel.app/api/gemini-check
// No devuelve la clave. Lista modelos de texto y prueba los Flash candidatos.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const apiKey = String((process.env.GEMINI_API_KEY || process.env.GEMINI_PI_KEY) || '').trim();
  if (!apiKey) return res.status(200).json({ claveEncontrada: false, veredicto: 'FALTA LA CLAVE en Vercel Production' });
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`, { signal: AbortSignal.timeout(20000) });
    const data = await r.json().catch(() => null);
    if (!r.ok) return res.status(200).json({ claveEncontrada: true, googleModelsStatus: r.status, errorGoogle: String(data?.error?.message || '').slice(0, 300), veredicto: 'GOOGLE RECHAZA LA CLAVE' });
    const isText = m => (m.supportedGenerationMethods || []).includes('generateContent') && !/embedding|aqa|tts|image|audio|robotics|computer-use/.test(m.name || '');
    const names = [...new Set((data.models || []).filter(isText).map(m => String(m.baseModelId || m.name || '').replace(/^models\//, '')).filter(Boolean))];
    const score = n => /flash-lite/.test(n) ? 100 : /flash.*preview|preview.*flash/.test(n) ? 90 : /flash/.test(n) ? (/latest/.test(n) ? 60 : 80) : /pro/.test(n) ? 10 : 0;
    const candidates = names.filter(n => score(n) > 0).sort((a, b) => score(b) - score(a) || a.localeCompare(b)).slice(0, 6);
    const pruebas = [];
    for (const model of candidates) {
      try {
        const g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Respondé solo: OK' }] }], generationConfig: { maxOutputTokens: 20, temperature: 0 } }),
          signal: AbortSignal.timeout(25000)
        });
        const gd = await g.json().catch(() => null);
        pruebas.push({ modelo: model, status: g.status, ok: g.ok, respuesta: g.ok ? (gd?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim().slice(0, 60) : null, error: g.ok ? null : String(gd?.error?.message || '').slice(0, 220) });
      } catch (e) { pruebas.push({ modelo: model, status: null, ok: false, error: String(e?.message || e).slice(0, 160) }); }
    }
    const funcionan = pruebas.filter(p => p.ok).map(p => p.modelo);
    return res.status(200).json({ claveEncontrada: true, googleModelsStatus: 200, modelosTexto: names, candidatosProbados: candidates, pruebas, modelosQueFuncionan: funcionan, veredicto: funcionan.length ? 'MODELOS QUE FUNCIONAN: ' + funcionan.join(', ') : 'NINGÚN CANDIDATO RESPONDE (cuota agotada en todos)' });
  } catch (e) {
    return res.status(200).json({ claveEncontrada: true, errorGoogle: String(e?.message || e).slice(0, 300), veredicto: 'ERROR DE RED/TIMEOUT al contactar Google' });
  }
}
