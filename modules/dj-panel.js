/* YouToo DJ: panel conversacional y controlador seguro de la cola. */
(function initYouTooDj() {
    const state = { open: false, busy: false, messages: [] };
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
            button.type = 'button'; button.id = 'djToggleBtn'; button.className = 'btn-control dj-toggle';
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
            <form class="dj-form" id="djForm"><input id="djInput" type="text" maxlength="240" autocomplete="off" placeholder="Pedime una canción o un clima..." aria-label="Mensaje para YouToo DJ"><button type="submit" aria-label="Enviar mensaje"><i class="fas fa-arrow-up"></i></button></form>
            <p class="dj-hint"><i class="fas fa-shield-halved"></i> El DJ solo usa canciones encontradas por YouToo y acciones permitidas.</p>`;
        if (!overlay.parentNode) document.body.append(overlay);
        if (!panel.parentNode) document.body.append(panel);
        panel.dataset.ready = 'true';
        panel.querySelector('.dj-close').addEventListener('click', () => toggle(false));
        panel.querySelector('#djForm').addEventListener('submit', event => { event.preventDefault(); submit(panel.querySelector('#djInput').value); });
        const quick = panel.querySelector('.dj-quick-actions');
        quickPrompts.forEach(([icon, label]) => { const button = document.createElement('button'); button.type = 'button'; button.innerHTML = `<i class="fas ${icon}"></i>${label}`; button.addEventListener('click', () => submit(label)); quick.appendChild(button); });
        addMessage('dj', 'Hola. Soy el DJ de YouToo. Puedo elegir música, cambiar el clima y ordenar tu Playlist.');
        refreshCurrent();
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
        if (/agreg[aá]|sum[aá]|a la playlist|a la cola/.test(lower)) return { type: 'add', candidates: getCandidates() };
        if (/reproduc|pon[eé]|cambi[aá]|arm[aá]|prepar[aá]|sorprend|m[aá]s energ|tranquil|parecid/.test(lower)) return { type: 'radio', candidates: getCandidates() };
        return { type: 'chat' };
    }

    async function submit(value) {
        const text = String(value || '').trim(); if (!text || state.busy) return;
        const input = document.getElementById('djInput'); if (input) input.value = '';
        addMessage('user', text); state.busy = true; document.getElementById('djPanel')?.classList.add('is-busy');
        try {
            const intent = inferIntent(text); let responseText = '';
            if (intent.type === 'clear') { if (typeof clearQueue === 'function') clearQueue(); responseText = 'Listo. Dejé sonando la pista actual y limpié lo que seguía en la Playlist.'; }
            else if (intent.type === 'next') { if (typeof nextSong === 'function') nextSong(true); responseText = 'Vamos con la siguiente pista.'; }
            else if ((intent.type === 'radio' || intent.type === 'add') && intent.candidates.length) {
                if (intent.type === 'radio' && typeof startFreshRadioSession === 'function') { startFreshRadioSession(intent.candidates[0]); responseText = `Arranqué una nueva sesión con “${intent.candidates[0].title}” y voy a mantener ese clima.`; }
                else if (typeof addToQueue === 'function') { for (const song of intent.candidates.slice(0, 3)) await addToQueue(song); responseText = `Sumé ${Math.min(3, intent.candidates.length)} pistas a tu Playlist.`; }
            } else if (intent.type === 'chat') {
                const current = currentSong();
                responseText = localConversation(text, current);
                addMessage('dj', responseText);
                // La respuesta local aparece primero. La IA puede reemplazarla, pero nunca bloquea al usuario.
                try {
                    const controller = new AbortController();
                    const timeout = setTimeout(() => controller.abort(), 30000);
                    const response = await fetch('/api/dj', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ message: text, context: { current: current ? { title: current.title, artist: current.artist } : null, queueSize: visibleQueue().length } }) });
                    clearTimeout(timeout);
                    const data = await response.json();
                    if ((data.mode === 'cloud' || data.mode === 'gemini') && data.message) replaceLastDjMessage(data.message);
                } catch (_) {}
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
