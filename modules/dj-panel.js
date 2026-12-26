/* YouToo DJ: panel conversacional y controlador seguro de la cola. */
(function initYouTooDj() {
    const state = { open: false, busy: false, messages: [], recognition: null, voiceListening: false };
    const quickPrompts = [
        ['fa-wand-magic-sparkles', 'Sorprendeme'],
        ['fa-bolt', 'Más energía'],
        ['fa-moon', 'Algo más tranquilo'],
        ['fa-rotate', 'Algo parecido'],
        ['fa-ban', 'No repetir artista']
    ];

    const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
    const currentSong = () => typeof currentQueueSong === 'function' ? currentQueueSong() : null;
    const visibleQueue = () => {
        try { return Array.isArray(queue) ? queue.filter(song => song && song._qid !== hiddenPlayingQid) : []; } catch (_) { return []; }
    };

    function getCandidates() {
        const pools = [];
        try { pools.push(...(Array.isArray(homeMusic) ? homeMusic : [])); } catch (_) {}
        try { pools.push(...(Array.isArray(homeMusicVideos) ? homeMusicVideos : [])); } catch (_) {}
        try { pools.push(...(Array.isArray(homeRecommended) ? homeRecommended : [])); } catch (_) {}
        const existing = new Set(visibleQueue().map(song => `${song.title || ''}|${song.artist || ''}`.toLowerCase()));
        const seen = new Set();
        return pools.filter(song => {
            if (!song?.url || !song?.title) return false;
            const key = `${song.title}|${song.artist || ''}`.toLowerCase();
            if (seen.has(key) || existing.has(key)) return false;
            seen.add(key);
            return true;
        }).slice(0, 5);
    }

    function renderShell() {
        if (document.getElementById('djPanel')?.dataset.ready === 'true') return;
        const playerControls = document.querySelector('#playerBar .controls');
        if (playerControls) {
            const button = document.createElement('button');
            // Indicador de actualización: verde en esta versión; próximas publicaciones rotan a amarillo, violeta y rojo.
            button.type = 'button'; button.id = 'djToggleBtn'; button.className = 'btn-control dj-toggle dj-release-green';
            button.title = 'Abrir YouToo DJ'; button.setAttribute('aria-label', 'Abrir YouToo DJ');
            button.setAttribute('aria-controls', 'djPanel'); button.setAttribute('aria-expanded', 'false');
            button.innerHTML = '<i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>';
            button.addEventListener('click', () => toggle(true));
            playerControls.insertBefore(button, playerControls.querySelector('#queueToggleBtn') || null);
        }
        const overlay = document.getElementById('djOverlay') || document.createElement('div');
        overlay.id = 'djOverlay'; overlay.className = 'dj-overlay'; overlay.addEventListener('click', () => toggle(false));
        const panel = document.getElementById('djPanel') || document.createElement('aside');
        panel.id = 'djPanel'; panel.className = 'dj-panel'; panel.setAttribute('aria-label', 'YouToo DJ'); panel.setAttribute('aria-hidden', 'true');
        panel.innerHTML = `
            <div class="dj-panel-header">
                <div><span class="dj-eyebrow"><i class="fas fa-sparkles"></i> YouToo DJ</span><strong>Tu sesión, en movimiento</strong></div>
                <button type="button" class="dj-close" aria-label="Cerrar YouToo DJ"><i class="fas fa-xmark"></i></button>
            </div>
            <div class="dj-now" id="djNow"><div class="dj-now-art"><i class="fas fa-music"></i></div><div><small>SONANDO AHORA</small><strong id="djNowTitle">Elegí una canción para empezar</strong><span id="djNowArtist">El DJ se adapta a tu sesión</span></div></div>
            <div class="dj-quick-actions" aria-label="Acciones rápidas"></div>
            <div class="dj-messages" id="djMessages" role="log" aria-live="polite"></div>
            <form class="dj-form" id="djForm"><input id="djInput" type="text" maxlength="240" autocomplete="off" placeholder="Pedime una canción o un clima..." aria-label="Mensaje para YouToo DJ"><button type="button" class="dj-voice-btn" id="djVoiceBtn" aria-label="Hablarle al DJ" title="Hablarle al DJ"><i class="fas fa-microphone"></i></button><button type="submit" aria-label="Enviar mensaje"><i class="fas fa-arrow-up"></i></button></form>
            <p class="dj-hint"><i class="fas fa-shield-halved"></i> El DJ solo usa canciones encontradas por YouToo y acciones permitidas. <span id="djVoiceStatus" class="dj-voice-status" aria-live="polite"></span></p>`;
        if (!overlay.parentNode) document.body.append(overlay);
        if (!panel.parentNode) document.body.append(panel);
        panel.dataset.ready = 'true';
        panel.querySelector('.dj-close').addEventListener('click', () => toggle(false));
        panel.querySelector('#djForm').addEventListener('submit', event => { event.preventDefault(); submit(panel.querySelector('#djInput').value); });
        setupVoiceInput(panel);
        const quick = panel.querySelector('.dj-quick-actions');
        quickPrompts.forEach(([icon, label]) => { const button = document.createElement('button'); button.type = 'button'; button.innerHTML = `<i class="fas ${icon}"></i>${label}`; button.addEventListener('click', () => submit(label)); quick.appendChild(button); });
        addMessage('dj', 'Hola. Soy el DJ de YouToo. Puedo elegir música, cambiar el clima y ordenar tu Playlist.');
        refreshCurrent();
    }

    function setupVoiceInput(panel) {
        const button = panel.querySelector('#djVoiceBtn');
        const input = panel.querySelector('#djInput');
        const status = panel.querySelector('#djVoiceStatus');
        const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!button || !input || !Recognition) {
            if (button) { button.disabled = true; button.title = 'El reconocimiento de voz no está disponible en este navegador'; }
            return;
        }
        const recognition = new Recognition();
        recognition.lang = 'es-AR';
        recognition.interimResults = true;
        recognition.continuous = false;
        recognition.maxAlternatives = 1;
        recognition.onstart = () => {
            state.voiceListening = true; button.classList.add('is-listening'); button.innerHTML = '<i class="fas fa-stop"></i>'; button.title = 'Dejar de escuchar';
            if (status) status.textContent = 'Escuchando…';
        };
        recognition.onresult = event => {
            const transcript = Array.from(event.results).map(result => result[0]?.transcript || '').join(' ').trim();
            input.value = transcript;
            const finalResult = Array.from(event.results).some(result => result.isFinal);
            if (finalResult && transcript) window.setTimeout(() => submit(transcript), 120);
        };
        recognition.onerror = event => {
            state.voiceListening = false; button.classList.remove('is-listening'); button.innerHTML = '<i class="fas fa-microphone"></i>'; button.title = 'Hablarle al DJ';
            if (status) status.textContent = event.error === 'not-allowed' ? 'Permiso de micrófono denegado' : 'No pude entender el audio';
        };
        recognition.onend = () => {
            state.voiceListening = false; button.classList.remove('is-listening'); button.innerHTML = '<i class="fas fa-microphone"></i>'; button.title = 'Hablarle al DJ';
            window.setTimeout(() => { if (status) status.textContent = ''; }, 1800);
        };
        button.addEventListener('click', () => {
            if (state.voiceListening) { recognition.stop(); return; }
            try { recognition.start(); } catch (_) {}
        });
        state.recognition = recognition;
    }

    function refreshCurrent() {
        const song = currentSong(); const title = document.getElementById('djNowTitle'); const artist = document.getElementById('djNowArtist'); const art = document.querySelector('.dj-now-art');
        if (!title || !artist) return;
        title.textContent = song?.title || 'Elegí una canción para empezar'; artist.textContent = song?.artist || 'El DJ se adapta a tu sesión';
        if (song?.img) { art.style.backgroundImage = `url("${String(song.img).replace(/"/g, '%22')}")`; art.innerHTML = ''; } else { art.style.backgroundImage = ''; art.innerHTML = '<i class="fas fa-music"></i>'; }
    }

    function addMessage(role, text) {
        state.messages.push({ role, text }); state.messages = state.messages.slice(-24);
        const list = document.getElementById('djMessages'); if (!list) return;
        list.innerHTML = state.messages.map(item => `<div class="dj-message ${item.role}"><span>${item.role === 'dj' ? 'DJ' : 'Vos'}</span><p>${escapeHtml(item.text)}</p></div>`).join('');
        list.scrollTop = list.scrollHeight;
    }

    function replaceLastDjMessage(text) {
        const last = state.messages.length - 1;
        if (last < 0 || state.messages[last].role !== 'dj') return;
        state.messages[last].text = text;
        const list = document.getElementById('djMessages');
        if (list) list.lastElementChild?.querySelector('p')?.replaceChildren(document.createTextNode(text));
    }

    function localConversation(text, song) {
        const lower = String(text || '').toLowerCase();
        if (/energ|bailable|subir|arriba/.test(lower)) return 'Puedo subir la energía. Elegí “Más energía” o pedime un género concreto y preparo una nueva radio.';
        if (/tranquil|relaj|calma|suave/.test(lower)) return 'Vamos a bajar un cambio. Buscá una canción de referencia y la uso para armar una sesión más tranquila.';
        if (/letra|lyrics/.test(lower)) return 'La letra se consulta desde el panel de letras de YouToo cuando la pista tiene una fuente verificada.';
        if (song) return `Estás escuchando “${song.title || 'esta pista'}”${song.artist ? ` de ${song.artist}` : ''}. Puedo buscar algo parecido, cambiar el clima o sumar pistas a la Playlist.`;
        return 'Soy el DJ de YouToo. Puedo ayudarte a elegir música y controlar la Playlist sin ejecutar enlaces ni comandos arbitrarios.';
    }

    function toggle(force) {
        renderShell(); state.open = typeof force === 'boolean' ? force : !state.open;
        const panel = document.getElementById('djPanel'); const overlay = document.getElementById('djOverlay'); const button = document.getElementById('djToggleBtn');
        if (state.open && typeof closeQueuePanel === 'function') closeQueuePanel();
        panel?.classList.toggle('open', state.open); overlay?.classList.toggle('show', state.open); panel?.setAttribute('aria-hidden', String(!state.open)); button?.setAttribute('aria-expanded', String(state.open)); button?.classList.toggle('active', state.open);
        if (state.open) { refreshCurrent(); setTimeout(() => document.getElementById('djInput')?.focus(), 180); }
    }

    function inferIntent(text) {
        const raw = String(text || '').trim(); const lower = raw.toLowerCase();
        if (!raw) return { type: 'chat', text: 'Decime qué querés escuchar y preparo la sesión.' };
        if (/vaciar|limpiar.*playlist|borrar.*cola/.test(lower)) return { type: 'clear' };
        if (/siguiente|otra|cambi[aá] de tema/.test(lower)) return { type: 'next' };
        if (/^(paus[aá]|pause|det[eé]n|par[aá])/.test(lower)) return { type: 'pause' };
        if (/^(play|reproduc[ií]|reanuda|segu[ií])\b/.test(lower)) return { type: 'play' };
        if (/^(anterior|atr[aá]s|retroced[eé]|volver)/.test(lower)) return { type: 'previous' };
        const seekMatch = lower.match(/(?:adelant[aá]|retroced[eé]|avanz[aá]).*?(\d+)\s*(?:seg|segundo)/);
        if (seekMatch) return { type: 'seek', delta: /retroced/.test(lower) ? -Number(seekMatch[1]) : Number(seekMatch[1]) };
        if (/aleatori|shuffle|mezcl[aá]/.test(lower)) return { type: 'shuffle' };
        if (/sac[aá]|quit[aá]|elimin[aá].*(pista|canci[oó]n|cola)|remove/.test(lower)) return { type: 'remove' };
        if (/historial|historia/.test(lower)) return { type: 'history', query: lower.replace(/^.*?(?:historial|historia)\s*(?:de|con|buscar)?\s*/i, '').trim() };
        if (/volumen|sub[ií].*(volumen|sonido)|baj[aá].*(volumen|sonido)/.test(lower)) {
            const percent = lower.match(/(\d{1,3})\s*%/)?.[1];
            return { type: 'volume', value: percent ? Math.max(0, Math.min(100, Number(percent))) / 100 : null, delta: /baj[aá]/.test(lower) ? -0.1 : /sub[ií]/.test(lower) ? 0.1 : 0 };
        }
        if (/agreg[aá]|sum[aá]|a la playlist|a la cola/.test(lower)) {
            const query = lower.match(/(?:agreg[aá]|sum[aá])\s+(?:a\s+la\s+(?:playlist|cola)\s+)?(.+)/i)?.[1]?.trim() || '';
            return { type: 'add', query, candidates: getCandidates() };
        }
        if (/dale\s+play|reproduc|pon[eé]|cambi[aá]|arm[aá]|prepar[aá]|sorprend|m[aá]s energ|tranquil|parecid/.test(lower)) {
            const query = lower.match(/(?:dale\s+play|pon(?:e|é|eme)?|reproduc(?:e|í|ime)?|quiero\s+escuchar)\s+(?:a\s+|el\s+|la\s+)?(.+)/i)?.[1]?.trim() || '';
            const generic = /^(algo|una|un|más energía|mas energia|tranquilo|tranquila|parecido|sorprendeme)$/i.test(query);
            return { type: 'radio', query: generic ? '' : query, candidates: getCandidates() };
        }
        return { type: 'chat' };
    }

    function findRequestedSong(query) {
        const needle = String(query || '').trim().toLowerCase();
        if (!needle) return null;
        const pool = [];
        try { pool.push(...visibleQueue(), ...(Array.isArray(currentList) ? currentList : []), ...(Array.isArray(homeMusicVideos) ? homeMusicVideos : []), ...(Array.isArray(homeMusic) ? homeMusic : []), ...(Array.isArray(homeRecommended) ? homeRecommended : []), ...(typeof readTaste === 'function' ? readTaste().plays || [] : [])); } catch (_) {}
        const unique = []; const seen = new Set();
        pool.forEach(song => { const key = song?.url || `${song?.title}|${song?.artist}`; if (song?.url && !seen.has(key)) { seen.add(key); unique.push(song); } });
        return unique.map(song => {
            const title = String(song.title || '').toLowerCase(); const artist = String(song.artist || '').toLowerCase();
            const haystack = `${title} ${artist}`; let score = 0;
            if (artist === needle) score += 100;
            if (title === needle) score += 90;
            if (artist.includes(needle)) score += 70;
            if (title.includes(needle)) score += 60;
            if (haystack.includes(needle)) score += 20;
            return { song, score };
        }).filter(item => item.score > 0).sort((a, b) => b.score - a.score)[0]?.song || null;
    }

    async function resolveRequestedSong(intent) {
        let song = findRequestedSong(intent.query);
        if (!song && intent.query && typeof performSmartSearch === 'function') {
            const results = await performSmartSearch(intent.query);
            song = (Array.isArray(results) ? results : []).find(candidate => candidate?.resourceKind === 'youtube#video' && candidate?.url) || null;
        }
        return song || (intent.query ? null : intent.candidates?.[0] || null);
    }

    async function submit(value) {
        const text = String(value || '').trim(); if (!text || state.busy) return;
        const input = document.getElementById('djInput'); if (input) input.value = '';
        addMessage('user', text); state.busy = true; document.getElementById('djPanel')?.classList.add('is-busy');
        try {
            const intent = inferIntent(text); let responseText = '';
            if (intent.type === 'clear') { if (typeof clearQueue === 'function') clearQueue(); responseText = 'Listo. Dejé sonando la pista actual y limpié lo que seguía en la Playlist.'; }
            else if (intent.type === 'next') { if (typeof nextSong === 'function') nextSong(true); responseText = 'Vamos con la siguiente pista.'; }
            else if (intent.type === 'previous') { if (typeof prevSong === 'function') prevSong(); responseText = 'Volví a la pista anterior.'; }
            else if (intent.type === 'seek') { if (typeof seekBy === 'function') seekBy(intent.delta); responseText = intent.delta < 0 ? `Retrocedí ${Math.abs(intent.delta)} segundos.` : `Avancé ${intent.delta} segundos.`; }
            else if (intent.type === 'pause') { if (typeof isPlaying !== 'undefined' && isPlaying && typeof togglePlay === 'function') togglePlay(); responseText = 'Pausé la reproducción.'; }
            else if (intent.type === 'play') { if (typeof isPlaying !== 'undefined' && !isPlaying && typeof togglePlay === 'function') togglePlay(); responseText = 'Reanudé la reproducción.'; }
            else if (intent.type === 'volume') { if (typeof setVolume === 'function' && intent.value !== null) setVolume(intent.value); else if (typeof adjustVolume === 'function' && intent.delta) adjustVolume(intent.delta); responseText = intent.value !== null ? `Volumen al ${Math.round(intent.value * 100)}%.` : intent.delta > 0 ? 'Subí el volumen.' : 'Bajé el volumen.'; }
            else if (intent.type === 'shuffle') { if (typeof toggleShuffle === 'function') toggleShuffle(); responseText = typeof shuffleMode !== 'undefined' && shuffleMode ? 'Activé el modo aleatorio.' : 'Desactivé el modo aleatorio.'; }
            else if (intent.type === 'remove') { const current = currentSong(); if (current?._qid && typeof removeFromQueue === 'function') { const qid = current._qid; if (typeof nextSong === 'function' && (Array.isArray(queue) ? queue.length : 0) > 1) nextSong(true); removeFromQueue(qid); responseText = `Saqué “${current.title || 'la pista actual'}” de la Playlist.`; } else responseText = 'No encontré una pista para sacar.'; }
            else if (intent.type === 'history') { const song = findRequestedSong(intent.query) || (typeof readTaste === 'function' ? readTaste().plays?.[0] : null); if (song && typeof startFreshRadioSession === 'function') { startFreshRadioSession(song, song.sourceIndex ?? 0); responseText = `Reproduciendo desde tu historial: “${song.title}”.`; } else responseText = 'No encontré reproducciones en tu historial.'; }
            else if (intent.type === 'radio' || (intent.type === 'add' && intent.candidates.length)) {
                if (intent.type === 'radio' && typeof startFreshRadioSession === 'function') { const song = await resolveRequestedSong(intent); if (song) { startFreshRadioSession(song, song.sourceIndex ?? 0); responseText = `Puse “${song.title}”${song.artist ? ` de ${song.artist}` : ''}.`; } else responseText = `No encontré una pista concreta para “${intent.query}”.`; }
                else if (typeof addToQueue === 'function') { const song = intent.query ? await resolveRequestedSong(intent) : null; if (song) { await addToQueue(song); responseText = `Sumé “${song.title}” a tu Playlist.`; } else { for (const candidate of intent.candidates.slice(0, 3)) await addToQueue(candidate); responseText = `Sumé ${Math.min(3, intent.candidates.length)} pistas a tu Playlist.`; } }
            } else if (intent.type === 'chat') {
                const current = currentSong();
                addMessage('dj', '…');
                // Mientras la IA responde se muestra solo un estado de espera, no una respuesta prefabricada.
                try {
                    const controller = new AbortController();
                    const timeout = setTimeout(() => controller.abort(), 30000);
                    const djContext = { current: current ? { title: current.title, artist: current.artist } : null, queueSize: visibleQueue().length,
                        queue: visibleQueue().slice(0, 12).map(s => ({ title: s.title, artist: s.artist })),
                        history: (() => { try { return (typeof readTaste === 'function' ? (readTaste().plays || []) : []).slice(0, 8).map(s => ({ title: s.title, artist: s.artist })); } catch (_) { return []; } })(),
                        favorites: (() => { try { return (typeof readTaste === 'function' ? (readTaste().favorites || []) : []).slice(0, 8).map(s => ({ title: s.title, artist: s.artist })); } catch (_) { return []; } })(),
                        playing: (typeof isPlaying !== 'undefined') ? !!isPlaying : null,
                        historyTurns: state.messages.slice(-6).map(m => ({ role: m.role, text: m.text.slice(0, 200) })) };
                    const response = await fetch('/api/dj', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ message: text, context: djContext }) });
                    clearTimeout(timeout);
                    const data = await response.json();
                    if (data.message) replaceLastDjMessage(data.message);
                    else replaceLastDjMessage(localConversation(text, current));
                } catch (_) { replaceLastDjMessage(localConversation(text, current)); }
                responseText = '';
            } else responseText = 'Todavía no encontré candidatos nuevos. Probá con una búsqueda más concreta.';
            if (responseText) addMessage('dj', responseText);
        } catch (error) { addMessage('dj', 'No pude completar ese pedido. La reproducción actual sigue intacta.'); }
        finally { state.busy = false; document.getElementById('djPanel')?.classList.remove('is-busy'); refreshCurrent(); }
    }

    window.addEventListener('nowarfy:queue-updated', refreshCurrent);
    window.addEventListener('nowarfy:track-ended', refreshCurrent);
    window.addEventListener('keydown', event => { if (event.key === 'Escape' && state.open) toggle(false); });
    window.addEventListener('nowarfy:modules-ready', renderShell, { once: true });
})();
