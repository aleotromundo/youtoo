/* YouToo DJ: panel conversacional y controlador seguro de la cola. */
(function initYouTooDj() {
    const state = { open: false, busy: false, messages: [], recognition: null, voiceListening: false, voiceStartTimer: null };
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

    const normDjText = value => String(value || '').toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    const djSongKey = song => song?.url ? `u:${song.url}` : `${normDjText(song?.title)}|${normDjText(song?.artist || song?.channelTitle)}`;

    function songDurationSeconds(item) {
        const raw = Number(item?.duration);
        if (!Number.isFinite(raw) || raw <= 0) return null;
        return raw > 10000 ? raw / 1000 : raw;
    }

    // Un reel/short dura segundos y/o se anuncia como #shorts: nunca es una canción para la radio.
    function isDjShort(item) {
        if (/\/shorts\//i.test(String(item?.url || ''))) return true;
        if (/#shorts\b|youtube shorts/i.test(`${item?.title || ''} ${item?.description || ''}`)) return true;
        const seconds = songDurationSeconds(item);
        return seconds !== null && seconds <= 75;
    }

    function isDjPlayable(item) {
        if (!item?.url || !item?.title) return false;
        if (item.isPlaylist || item.resourceKind === 'youtube#playlist' || item.resourceKind === 'youtube#channel') return false;
        if (isDjShort(item)) return false;
        try { if (typeof isNonMusicalVideo === 'function' && isNonMusicalVideo(item)) return false; } catch (_) {}
        return true;
    }

    function djTaste() {
        try {
            const taste = typeof readTaste === 'function' ? readTaste() : null;
            if (!taste || taste.personalization === false) return { plays: [], searches: [] };
            return { plays: Array.isArray(taste.plays) ? taste.plays : [], searches: Array.isArray(taste.searches) ? taste.searches : [] };
        } catch (_) { return { plays: [], searches: [] }; }
    }

    function djFavorites() {
        try { return (typeof favorites !== 'undefined' && Array.isArray(favorites)) ? favorites : []; } catch (_) { return []; }
    }

    function knownSongKeys() {
        const keys = new Set();
        [...djTaste().plays, ...djFavorites()].forEach(song => keys.add(djSongKey(song)));
        visibleQueue().forEach(song => keys.add(djSongKey(song)));
        const current = currentSong(); if (current) keys.add(djSongKey(current));
        return keys;
    }

    // Consenso del historial completo: artistas más escuchados (recientes y favoritos pesan más).
    function topDjArtists(limit = 3) {
        const counts = new Map();
        const { plays } = djTaste();
        const addArtist = (song, weight) => {
            const artist = String(song?.artist || song?.channelTitle || '').trim();
            if (!artist) return;
            const key = normDjText(artist);
            const entry = counts.get(key) || { artist, score: 0 };
            entry.score += weight;
            counts.set(key, entry);
        };
        plays.forEach((song, index) => addArtist(song, 1 + Math.max(0, 1 - index / Math.max(1, plays.length)) * 0.5));
        djFavorites().forEach(song => addArtist(song, 2));
        return [...counts.values()].sort((a, b) => b.score - a.score).slice(0, limit).map(item => item.artist);
    }

    // Catálogo general de la base (reserva global + home): es el respaldo sin cuenta ni historial.
    function generalCatalog() {
        const pools = [];
        try { pools.push(...(Array.isArray(homeMusicVideos) ? homeMusicVideos : [])); } catch (_) {}
        try { pools.push(...(Array.isArray(homeMusic) ? homeMusic : [])); } catch (_) {}
        try { pools.push(...(Array.isArray(homeRecommended) ? homeRecommended : [])); } catch (_) {}
        try { if (typeof EMERGENCY_VIDEO_CATALOG !== 'undefined') pools.push(...EMERGENCY_VIDEO_CATALOG); } catch (_) {}
        const seen = new Set(); const out = [];
        pools.forEach(song => {
            if (!isDjPlayable(song)) return;
            const key = djSongKey(song); if (seen.has(key)) return;
            seen.add(key); out.push(song);
        });
        return out;
    }

    function getCandidates() {
        const existing = new Set(visibleQueue().map(song => djSongKey(song)));
        const current = currentSong(); if (current) existing.add(djSongKey(current));
        return generalCatalog().filter(song => !existing.has(djSongKey(song))).slice(0, 5);
    }

    const DJ_ENERGY_RE = /rock|metal|punk|hardcore|heavy|thrash|grunge|garage|ska|electr|techno|house|trance|edm|dubstep|drum and bass|dnb|dance|bailable|fiesta|party|funk|disco|rap|hip.?hop|trap|reggaet|perreo|salsa|merengue|cumbia|cuarteto|indie rock|alternativo|energetic|energy|power|upbeat/;
    const DJ_CALM_RE = /balada|ballad|acustic|acoustic|unplugged|piano|suave|soft|calm|relax|chill|ambient|mellow|slow|instrumental|jazz|blues|bossa|folk|cantautor|trova|bolero|romantic|nana|lullaby|dream|lo-?fi/;

    function moodScore(item, mode) {
        const text = normDjText(`${item.artist || ''} ${item.channelTitle || ''} ${item.title || ''} ${item.description || ''}`);
        const energy = DJ_ENERGY_RE.test(text) ? 2 : 0;
        const calm = DJ_CALM_RE.test(text) ? 2 : 0;
        let score = mode === 'energy' ? energy - calm : calm - energy;
        const seconds = songDurationSeconds(item);
        if (seconds) score += mode === 'energy' ? (seconds >= 120 && seconds <= 360 ? 0.4 : 0) : (seconds >= 180 ? 0.4 : 0);
        return score;
    }

    function uniquePlayable(songs) {
        const seen = new Set(); const out = [];
        (songs || []).forEach(song => {
            if (!isDjPlayable(song)) return;
            // El DJ elige solo: nunca propone artistas bloqueados (a pedido explícito sí puede sonar).
            if (typeof isSongArtistBlocked === 'function' && isSongArtistBlocked(song)) return;
            const key = djSongKey(song); if (seen.has(key)) return;
            seen.add(key); out.push(song);
        });
        return out;
    }

    // "Más energía" / "Algo más tranquilo": primero tu historial completo (+ favoritos);
    // sin historial, el mismo criterio sobre el catálogo general.
    function pickMoodSong(mode) {
        const current = currentSong();
        const currentKey = current ? djSongKey(current) : '';
        const pools = [
            { songs: [...djTaste().plays, ...djFavorites()], fromHistory: true },
            { songs: generalCatalog(), fromHistory: false }
        ];
        for (const pool of pools) {
            const candidates = uniquePlayable(pool.songs).filter(song => djSongKey(song) !== currentKey);
            if (!candidates.length) continue;
            const scored = candidates.map(song => ({ song, score: moodScore(song, mode) })).sort((a, b) => b.score - a.score);
            const topScore = scored[0].score;
            const top = scored.filter(item => item.score >= topScore - 0.4).slice(0, 3);
            return { song: top[Math.floor(Math.random() * top.length)].song, fromHistory: pool.fromHistory };
        }
        return null;
    }

    function pickRandom(items) {
        return items.length ? items[Math.floor(Math.random() * items.length)] : null;
    }

    async function fetchDjVideos(query) {
        if (typeof fetchYouTubeSearch !== 'function' || !String(query || '').trim()) return [];
        try {
            const results = await fetchYouTubeSearch(query, 'video', { maxResults: 20 });
            return (Array.isArray(results) ? results : []).filter(isDjPlayable);
        } catch (_) { return []; }
    }

    // "Sorprendeme": desconocido para vos, afín a tu estilo más escuchado (consenso del historial).
    async function pickSurpriseSong() {
        const known = knownSongKeys();
        const { searches } = djTaste();
        const queries = [
            ...topDjArtists(3).map(artist => `${artist} similar songs`),
            ...searches.slice(0, 2).map(term => `${term} similar songs`)
        ].filter(Boolean).slice(0, 3);
        const seen = new Set(); const fresh = [];
        for (const query of queries) {
            (await fetchDjVideos(query)).forEach(song => {
                const key = djSongKey(song);
                if (known.has(key) || seen.has(key)) return;
                seen.add(key); fresh.push(song);
            });
            if (fresh.length >= 6) break;
        }
        if (fresh.length) return { song: pickRandom(fresh.slice(0, 8)), fromHistory: false, discovered: true };
        const song = pickRandom(generalCatalog().filter(item => !known.has(djSongKey(item))));
        return song ? { song, fromHistory: false, discovered: false } : null;
    }

    async function pickSimilarSong() {
        const current = currentSong();
        if (!current) return pickSurpriseSong();
        const known = knownSongKeys();
        const query = [current.artist, current.title].filter(Boolean).join(' ');
        const fresh = (await fetchDjVideos(`${query} similar`)).filter(song => !known.has(djSongKey(song)));
        if (fresh.length) return { song: pickRandom(fresh.slice(0, 8)), fromHistory: false, discovered: true };
        const differentArtist = generalCatalog().filter(item => !known.has(djSongKey(item)) && normDjText(item.artist || '') !== normDjText(current.artist || ''));
        const song = pickRandom(differentArtist.length ? differentArtist : generalCatalog().filter(item => !known.has(djSongKey(item))));
        return song ? { song, fromHistory: false, discovered: false } : null;
    }

    function pickNoRepeatSong() {
        const current = currentSong();
        const recentArtists = new Set([current?.artist, ...djTaste().plays.slice(0, 3).map(song => song.artist)].filter(Boolean).map(normDjText));
        const pools = [
            { songs: [...djTaste().plays, ...djFavorites()], fromHistory: true },
            { songs: generalCatalog(), fromHistory: false }
        ];
        for (const pool of pools) {
            const candidates = uniquePlayable(pool.songs).filter(song => !recentArtists.has(normDjText(song.artist || song.channelTitle || '')) && djSongKey(song) !== (current ? djSongKey(current) : ''));
            const song = pickRandom(candidates);
            if (song) return { song, fromHistory: pool.fromHistory };
        }
        return null;
    }

    function quickModeFor(text) {
        const value = String(text || '').trim().toLowerCase();
        if (value === 'sorprendeme' || value === 'sorpréndeme') return 'surprise';
        if (value === 'más energía' || value === 'mas energia') return 'energy';
        if (value === 'algo más tranquilo' || value === 'algo mas tranquilo') return 'calm';
        if (value === 'algo parecido') return 'similar';
        if (value === 'no repetir artista') return 'noRepeat';
        return null;
    }

    async function pickQuick(mode) {
        if (mode === 'energy' || mode === 'calm') {
            const picked = pickMoodSong(mode);
            if (!picked) return null;
            const place = picked.fromHistory ? ' de tu historial' : ' del catálogo general';
            const lead = mode === 'energy' ? 'Subí la energía' : 'Bajamos un cambio';
            return { song: picked.song, message: `${lead} con “${picked.song.title}”${picked.song.artist ? ` de ${picked.song.artist}` : ''}${place}.` };
        }
        if (mode === 'surprise') {
            const picked = await pickSurpriseSong();
            if (!picked) return null;
            const lead = picked.discovered ? 'Te preparé una sorpresa afín a tu estilo, que todavía no escuchaste acá' : 'Te preparé una sorpresa del catálogo general';
            return { song: picked.song, message: `${lead}: “${picked.song.title}”${picked.song.artist ? ` de ${picked.song.artist}` : ''}.` };
        }
        if (mode === 'similar') {
            const picked = await pickSimilarSong();
            if (!picked) return null;
            const current = currentSong();
            return { song: picked.song, message: `Algo parecido${current?.title ? ` a “${current.title}”` : ''}: “${picked.song.title}”${picked.song.artist ? ` de ${picked.song.artist}` : ''}.` };
        }
        if (mode === 'noRepeat') {
            const picked = pickNoRepeatSong();
            if (!picked) return null;
            const place = picked.fromHistory ? ' de tu historial' : ' del catálogo general';
            return { song: picked.song, message: `Sin repetir artista: “${picked.song.title}”${picked.song.artist ? ` de ${picked.song.artist}` : ''}${place}.` };
        }
        return null;
    }

    function renderShell() {
        if (document.getElementById('djPanel')?.dataset.ready === 'true') return;
        const playerControls = document.querySelector('#playerBar .controls');
        if (playerControls) {
            const button = document.createElement('button');
            // Indicador de actualización: verde en esta versión; próximas publicaciones rotan a amarillo, violeta y rojo.
            button.type = 'button'; button.id = 'djToggleBtn'; button.className = 'btn-control dj-toggle dj-release-green';
            button.title = 'Abrir YouToo DJ y hablarle'; button.setAttribute('aria-label', 'Abrir YouToo DJ y hablarle');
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
        const startListening = () => {
            if (state.voiceListening) return;
            try { recognition.start(); } catch (_) {}
        };
        button.addEventListener('click', () => {
            if (state.voiceListening) { recognition.stop(); return; }
            startListening();
        });
        state.recognition = recognition;
        state.startListening = startListening;
        state.stopListening = () => { try { recognition.stop(); } catch (_) {} };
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
        clearTimeout(state.voiceStartTimer);
        if (state.open) {
            refreshCurrent();
            setTimeout(() => document.getElementById('djInput')?.focus(), 180);
            // La varita abre y escucha en el acto: un solo toque y a hablar.
            state.voiceStartTimer = setTimeout(() => { try { state.startListening?.(); } catch (_) {} }, 220);
        } else {
            try { state.stopListening?.(); } catch (_) {}
        }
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
            // El verbo puede venir al final ("Radiohead poné"): si el regex con verbo adelante
            // no captura nada útil, se limpia el verbo de cualquier posición y queda la consulta.
            let query = lower.match(/(?:dale\s+play|pon(?:e|é|eme)?|reproduc(?:e|í|ime)?|quiero\s+escuchar)\s+(?:a\s+|el\s+|la\s+)?(.+)/i)?.[1]?.trim() || '';
            const cleanQuery = value => String(value || '')
                .replace(/\b(?:dale\s+play|pon[eé]|poneme|reproduc[eé]|reproducime|toc[aá]|escuchar|quiero\s+escuchar)\b/g, ' ')
                .replace(/^(?:a|el|la|un|una|algo)\s+/i, '')
                .replace(/\s+/g, ' ').trim().replace(/[.,!¡?]+$/g, '').trim();
            if (!cleanQuery(query)) query = cleanQuery(raw);
            else query = cleanQuery(query);
            const generic = /^(algo|una|un|más energía|mas energia|tranquilo|tranquila|parecido|sorprendeme)$/i.test(query);
            return { type: 'radio', query: generic ? '' : query, candidates: getCandidates() };
        }
        return { type: 'chat' };
    }

    function findRequestedSong(query) {
        if (!String(query || '').trim()) return null;
        const parsed = parseDjRequest(query);
        const pool = [];
        try { pool.push(...visibleQueue(), ...(Array.isArray(currentList) ? currentList : []), ...(Array.isArray(homeMusicVideos) ? homeMusicVideos : []), ...(Array.isArray(homeMusic) ? homeMusic : []), ...(Array.isArray(homeRecommended) ? homeRecommended : []), ...(typeof readTaste === 'function' ? readTaste().plays || [] : [])); } catch (_) {}
        const unique = []; const seen = new Set();
        pool.forEach(song => { const key = song?.url || `${song?.title}|${song?.artist}`; if (song?.url && !seen.has(key)) { seen.add(key); unique.push(song); } });
        return unique.map(song => ({ song, score: scoreDjCandidate(song, parsed) }))
            .filter(item => djScoreConfident(parsed, item.score)).sort((a, b) => b.score - a.score)[0]?.song || null;
    }

    function djCleanChannel(value) {
        return normDjText(value).replace(/vevo$/, '').replace(/\s*-\s*topic$/, '').replace(/\s+official$/, '').trim();
    }

    function djTokens(value) {
        return normDjText(value).split(/[^a-z0-9]+/).filter(Boolean);
    }

    function djContainsAllTokens(haystack, tokens) {
        if (!tokens.length) return false;
        const hay = ` ${normDjText(haystack)} `;
        return tokens.every(token => new RegExp(`(^|[^a-z0-9])${token}([^a-z0-9]|$)`).test(hay));
    }

    // Clasifica el pedido: banda/artista solo ("Poné Carajo", "algo de Queen"),
    // canción de un artista ("Santería de Sublime") o ambiguo ("Poné Sublime"),
    // donde un nombre corto suele ser la banda, no una palabra suelta en un título.
    function parseDjRequest(query) {
        const lower = String(query || '').trim().toLowerCase().replace(/\s+/g, ' ');
        const artistOnly = text => ({ mode: 'artist', artist: text, artistTokens: djTokens(text), needle: text, needleTokens: djTokens(text) });
        const artistMatch = lower.match(/^(?:algo|un|una|el|la|los|las)\s+de\s+(.+)$/) || lower.match(/^de\s+(.+)$/) || lower.match(/^(?:temas?|canciones?|m[úu]sica)\s+de\s+(.+)$/);
        if (artistMatch) return artistOnly(artistMatch[1].trim());
        const stripped = lower.replace(/^(?:tema|canci[oó]n|pista|track)\s+(.+)$/i, '$1');
        if (stripped !== lower) return parseDjRequest(stripped);
        const deMatch = lower.match(/^(.+?)\s+(?:de|by)\s+(.+)$/);
        if (deMatch) {
            return { mode: 'artistSong', songTitle: deMatch[1].trim(), songTokens: djTokens(deMatch[1]), artist: deMatch[2].trim(), artistTokens: djTokens(deMatch[2]), needle: lower, needleTokens: djTokens(lower) };
        }
        const dashMatch = lower.match(/^(.+?)\s*[-–—]\s*(.+)$/);
        if (dashMatch) {
            return { mode: 'artistSong', artist: dashMatch[1].trim(), artistTokens: djTokens(dashMatch[1]), songTitle: dashMatch[2].trim(), songTokens: djTokens(dashMatch[2]), needle: lower, needleTokens: djTokens(lower) };
        }
        return { mode: 'ambiguous', needle: lower, needleTokens: djTokens(lower) };
    }

    function djArtistScore(item, tokens, exactText) {
        const artistNorm = normDjText(item.artist || '');
        const channelNorm = djCleanChannel(item.channelTitle || item.artist || '');
        const needleNorm = normDjText(exactText || tokens.join(' '));
        if (artistNorm === needleNorm || channelNorm === needleNorm) return 100;
        const hay = `${artistNorm} ${channelNorm}`;
        if (djContainsAllTokens(hay, tokens)) return 70;
        const core = tokens.filter(token => !['the', 'el', 'la', 'los', 'las', 'un', 'una', 'de'].includes(token));
        if (core.length && core.length < tokens.length && djContainsAllTokens(hay, core)) return 70;
        return 0;
    }

    function djTitleScore(item, tokens, exactText) {
        const titleNorm = normDjText(item.title || '');
        if (titleNorm === normDjText(exactText || tokens.join(' '))) return 100;
        if (djContainsAllTokens(titleNorm, tokens)) return tokens.length === 1 ? 35 : 65;
        const present = tokens.filter(token => djContainsAllTokens(titleNorm, [token])).length;
        return tokens.length > 1 && present >= Math.ceil(tokens.length / 2) ? 45 : 0;
    }

    // Puntúa un candidato contra lo pedido. Si se pidió una banda, un video de otro
    // artista queda descartado aunque su título contenga la palabra ("Sublime Mujer"
    // no sirve para "Poné Sublime"; "Carajo" tiene que ser la banda Carajo).
    function scoreDjCandidate(item, parsed) {
        if (!item?.url || !item?.title || item.isPlaylist || item.resourceKind === 'youtube#playlist' || item.resourceKind === 'youtube#channel') return -Infinity;
        const artistNorm = normDjText(item.artist || '');
        const channelNorm = djCleanChannel(item.channelTitle || item.artist || '');
        const titleNorm = normDjText(item.title || '');
        let score = 0;
        if (parsed.mode === 'artist') {
            const artistScore = djArtistScore(item, parsed.artistTokens, parsed.artist);
            if (!artistScore) return -Infinity;
            score = artistScore;
        } else if (parsed.mode === 'artistSong') {
            const artistScore = djArtistScore(item, parsed.artistTokens, parsed.artist);
            if (!artistScore) return -Infinity;
            const titleScore = djTitleScore(item, parsed.songTokens, parsed.songTitle);
            if (!titleScore) return -Infinity;
            score = artistScore + titleScore;
        } else {
            const artistScore = djArtistScore(item, parsed.needleTokens, parsed.needle);
            const titleScore = djTitleScore(item, parsed.needleTokens, parsed.needle);
            score = Math.max(artistScore, titleScore);
            // "sublime santeria": las palabras repartidas entre artista y título también valen.
            const artistHay = `${artistNorm} ${channelNorm}`;
            const inArtist = parsed.needleTokens.filter(token => djContainsAllTokens(artistHay, [token])).length;
            const inTitle = parsed.needleTokens.filter(token => djContainsAllTokens(titleNorm, [token])).length;
            if (parsed.needleTokens.length > 1 && inArtist && inTitle && inArtist + inTitle >= parsed.needleTokens.length) score = Math.max(score, 85);
        }
        const allText = normDjText(`${item.title || ''} ${item.description || ''}`);
        if (/\b(cover|tribute|karaoke|instrumental|backing track|nightcore|8d audio)\b/.test(allText)) score -= 20;
        if (/vevo\s*$/i.test(String(item.channelTitle || '')) || /official/i.test(String(item.channelTitle || ''))) score += 5;
        const seconds = songDurationSeconds(item);
        if (seconds && seconds >= 90 && seconds <= 600) score += 5;
        return score;
    }

    function djScoreConfident(parsed, score) {
        if (!Number.isFinite(score)) return false;
        if (parsed.mode === 'artist') return score >= 70;
        if (parsed.mode === 'artistSong') return score >= 100;
        // Ambiguo: una sola palabra suelta en el título (35) ya no alcanza.
        // Hace falta artista exacto (70+), título completo (65+) o reparto total (85).
        return score >= 65;
    }

    // Elige la mejor pista entre TODOS los candidatos juntados, con desempate
    // estable: ante igualdad de puntaje manda el orden de búsqueda (el resultado
    // más relevante de YouTube), no el azar.
    function djBestCandidate(candidates, parsed) {
        let best = null;
        (candidates || []).forEach(song => {
            const score = scoreDjCandidate(song, parsed);
            if (!djScoreConfident(parsed, score)) return;
            if (!best || score > best.score) best = { song, score };
        });
        return best?.song || null;
    }

    async function resolveRequestedSong(intent) {
        if (!intent.query) return intent.candidates?.[0] || null;
        const parsed = parseDjRequest(intent.query);
        const local = findRequestedSong(intent.query);
        if (local) return local;
        // Búsqueda orientada según el tipo de pedido. Se juntan TODAS las
        // tandas y recién ahí se elige: antes cortaba en la primera tanda con
        // cualquier coincidencia floja y le erraba a la pista.
        const searches = parsed.mode === 'artist'
            ? [`${parsed.artist} official music video`, `${parsed.artist} official audio`, parsed.artist]
            : parsed.mode === 'artistSong'
                ? [`${parsed.songTitle} ${parsed.artist} official music video`, `${parsed.artist} ${parsed.songTitle}`, `${parsed.songTitle} ${parsed.artist}`]
                : [`${parsed.needle} official music video`, `${parsed.needle} official audio`, parsed.needle];
        const seen = new Set();
        const pool = [];
        for (const searchQuery of searches) {
            const results = await fetchDjVideos(searchQuery);
            results.forEach(song => {
                const key = song?.url || '';
                if (!key || seen.has(key)) return;
                seen.add(key); pool.push(song);
            });
        }
        return djBestCandidate(pool, parsed);
    }

    async function submit(value) {
        const text = String(value || '').trim(); if (!text || state.busy) return;
        const input = document.getElementById('djInput'); if (input) input.value = '';
        addMessage('user', text); state.busy = true; document.getElementById('djPanel')?.classList.add('is-busy');
        try {
            // Si otro dispositivo es el reproductor activo, este equipo solo
            // controla: lo que se elige acá tiene que sonar allá, no acá.
            const djRemoteControl = () => {
                try { return !!(typeof nowarfyAuthUser !== 'undefined' && nowarfyAuthUser && typeof nowarfyRemoteSession !== 'undefined' && nowarfyRemoteSession && typeof nowarfyRemoteIsPlayer !== 'undefined' && !nowarfyRemoteIsPlayer); } catch (_) { return false; }
            };
            const djPlaySong = async (song, startIndex = 0) => {
                if (!song?.url) return false;
                if (djRemoteControl() && typeof sendRemotePlaySongCommand === 'function') { await sendRemotePlaySongCommand(song, startIndex); return true; }
                if (typeof startFreshRadioSession === 'function') return startFreshRadioSession(song, startIndex) !== false;
                return false;
            };
            const djAddSong = async (song) => {
                if (!song?.url) return false;
                if (djRemoteControl() && typeof sendRemoteAddToQueueCommand === 'function') { await sendRemoteAddToQueueCommand(song); return true; }
                if (typeof addToQueue === 'function') { await addToQueue(song); return true; }
                return false;
            };
            const djSendRemote = async (type, value = null) => {
                if (!djRemoteControl() || typeof sendNowarfyCommand !== 'function') return false;
                await sendNowarfyCommand(type, value);
                return true;
            };
            const djRemoteSuffix = () => djRemoteControl() ? ' en el reproductor activo' : '';
            const quickMode = quickModeFor(text);
            if (quickMode) {
                const picked = await pickQuick(quickMode);
                if (picked?.song && await djPlaySong(picked.song, picked.song.sourceIndex ?? 0)) {
                    addMessage('dj', picked.message);
                } else if (picked?.song) {
                    addMessage('dj', picked.message);
                } else {
                    addMessage('dj', 'Ahora no encontré una canción nueva para ese clima. Probá con una búsqueda más concreta.');
                }
                return;
            }
            const intent = inferIntent(text); let responseText = '';
            if (intent.type === 'clear') {
                if (await djSendRemote('clearQueue')) responseText = 'Listo. Dejé sonando la pista actual y limpié lo que seguía en la Playlist del reproductor activo.';
                else { if (typeof clearQueue === 'function') clearQueue(); responseText = 'Listo. Dejé sonando la pista actual y limpié lo que seguía en la Playlist.'; }
            }
            else if (intent.type === 'next') { if (typeof nextSong === 'function') nextSong(true); responseText = 'Vamos con la siguiente pista.'; }
            else if (intent.type === 'previous') { if (typeof prevSong === 'function') prevSong(); responseText = 'Volví a la pista anterior.'; }
            else if (intent.type === 'seek') { if (typeof seekBy === 'function') seekBy(intent.delta); responseText = intent.delta < 0 ? `Retrocedí ${Math.abs(intent.delta)} segundos.` : `Avancé ${intent.delta} segundos.`; }
            else if (intent.type === 'pause') {
                if (await djSendRemote('pause')) responseText = 'Pausé la reproducción en el reproductor activo.';
                else { if (typeof isPlaying !== 'undefined' && isPlaying && typeof togglePlay === 'function') togglePlay(); responseText = 'Pausé la reproducción.'; }
            }
            else if (intent.type === 'play') {
                if (await djSendRemote('play')) responseText = 'Reanudé la reproducción en el reproductor activo.';
                else { if (typeof isPlaying !== 'undefined' && !isPlaying && typeof togglePlay === 'function') togglePlay(); responseText = 'Reanudé la reproducción.'; }
            }
            else if (intent.type === 'volume') {
                if (djRemoteControl()) {
                    const shadow = (typeof nowarfyRemoteShadowState !== 'undefined' ? nowarfyRemoteShadowState : null) || (typeof nowarfyRemoteSession !== 'undefined' ? nowarfyRemoteSession?.state : null);
                    const currentVol = Number(shadow?.volume);
                    const baseVol = Number.isFinite(currentVol) ? currentVol : 80;
                    const targetVol = intent.value !== null ? Math.round(intent.value * 100) : Math.max(0, Math.min(100, Math.round(baseVol + intent.delta * 100)));
                    if (await djSendRemote('volume', targetVol)) responseText = `Volumen al ${targetVol}% en el reproductor activo.`;
                    else responseText = 'No pude ajustar el volumen del reproductor activo.';
                } else {
                    if (typeof setVolume === 'function' && intent.value !== null) setVolume(intent.value); else if (typeof adjustVolume === 'function' && intent.delta) adjustVolume(intent.delta);
                    responseText = intent.value !== null ? `Volumen al ${Math.round(intent.value * 100)}%.` : intent.delta > 0 ? 'Subí el volumen.' : 'Bajé el volumen.';
                }
            }
            else if (intent.type === 'shuffle') {
                if (await djSendRemote('toggleShuffle')) responseText = 'Alterné el modo aleatorio en el reproductor activo.';
                else { if (typeof toggleShuffle === 'function') toggleShuffle(); responseText = typeof shuffleMode !== 'undefined' && shuffleMode ? 'Activé el modo aleatorio.' : 'Desactivé el modo aleatorio.'; }
            }
            else if (intent.type === 'remove') {
                const current = currentSong();
                const remoteQid = (typeof nowarfyRemoteShadowState !== 'undefined' ? nowarfyRemoteShadowState?.currentQid : null) || (typeof nowarfyRemoteSession !== 'undefined' ? nowarfyRemoteSession?.state?.currentQid : null) || current?._qid;
                if (djRemoteControl() && remoteQid) {
                    if (await djSendRemote('removeCurrent')) responseText = `Saqué “${current?.title || 'la pista actual'}” de la Playlist del reproductor activo.`;
                    else responseText = 'No pude sacar la pista actual en el reproductor activo.';
                } else if (current?._qid && typeof removeFromQueue === 'function') {
                    const qid = current._qid;
                    if (typeof nextSong === 'function' && (Array.isArray(queue) ? queue.length : 0) > 1) nextSong(true);
                    removeFromQueue(qid);
                    responseText = `Saqué “${current.title || 'la pista actual'}” de la Playlist.`;
                } else responseText = 'No encontré una pista para sacar.';
            }
            else if (intent.type === 'history') { const song = findRequestedSong(intent.query) || (typeof readTaste === 'function' ? readTaste().plays?.[0] : null); if (song && await djPlaySong(song, song.sourceIndex ?? 0)) { responseText = `Reproduciendo desde tu historial: “${song.title}”${djRemoteSuffix()}.`; } else responseText = 'No encontré reproducciones en tu historial.'; }
            else if (intent.type === 'radio' || (intent.type === 'add' && intent.candidates.length)) {
                if (intent.type === 'radio') { const song = await resolveRequestedSong(intent); if (song && await djPlaySong(song, song.sourceIndex ?? 0)) { responseText = `Puse “${song.title}”${song.artist ? ` de ${song.artist}` : ''}${djRemoteSuffix()}.`; } else responseText = `No encontré una pista concreta para “${intent.query}”.`; }
                else { const song = intent.query ? await resolveRequestedSong(intent) : null; if (song) { const added = await djAddSong(song); responseText = added ? `Sumé “${song.title}” a tu Playlist${djRemoteSuffix()}.` : 'No pude sumar esa pista a la Playlist.'; } else { let addedCount = 0; for (const candidate of intent.candidates.slice(0, 3)) { if (await djAddSong(candidate)) addedCount += 1; } responseText = addedCount ? `Sumé ${addedCount} pistas a tu Playlist${djRemoteSuffix()}.` : 'No pude sumar pistas a la Playlist.'; } }
            } else if (intent.type === 'chat') {
                const current = currentSong();
                addMessage('dj', '…');
                let aiActed = false;
                // Mientras la IA responde se muestra solo un estado de espera, no una respuesta prefabricada.
                try {
                    const controller = new AbortController();
                    const timeout = setTimeout(() => controller.abort(), 30000);
                    const djContext = { current: current ? { title: current.title, artist: current.artist } : null, queueSize: visibleQueue().length,
                        queue: visibleQueue().slice(0, 12).map(s => ({ title: s.title, artist: s.artist })),
                        history: (() => { try { return (typeof readTaste === 'function' ? (readTaste().plays || []) : []).slice(0, 30).map(s => ({ title: s.title, artist: s.artist })); } catch (_) { return []; } })(),
                        historyTotal: (() => { try { return typeof readTaste === 'function' ? (readTaste().plays || []).length : 0; } catch (_) { return 0; } })(),
                        favorites: (() => { try { return (typeof favorites !== 'undefined' && Array.isArray(favorites) ? favorites : []).slice(0, 12).map(s => ({ title: s.title, artist: s.artist })); } catch (_) { return []; } })(),
                        favoritesTotal: (() => { try { return (typeof favorites !== 'undefined' && Array.isArray(favorites)) ? favorites.length : 0; } catch (_) { return 0; } })(),
                        playing: (typeof isPlaying !== 'undefined') ? !!isPlaying : null,
                        historyTurns: state.messages.slice(-6).map(m => ({ role: m.role, text: m.text.slice(0, 200) })) };
                    const response = await fetch('/api/dj', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ message: text, context: djContext }) });
                    clearTimeout(timeout);
                    const data = await response.json();
                    // Si la IA entendió un pedido concreto, se ejecuta acá mismo:
                    // nada de pedir otra frase de confirmación.
                    const aiAction = data.action && typeof data.action === 'object' ? data.action : null;
                    if (aiAction?.type === 'play' && aiAction.query) {
                        const song = await resolveRequestedSong({ query: String(aiAction.query).slice(0, 240), candidates: [] });
                        if (song && await djPlaySong(song, song.sourceIndex ?? 0)) {
                            aiActed = true;
                            replaceLastDjMessage(data.message || `Puse “${song.title}”${song.artist ? ` de ${song.artist}` : ''}${djRemoteSuffix()}.`);
                        }
                    } else if (aiAction?.type === 'add' && aiAction.query) {
                        const song = await resolveRequestedSong({ query: String(aiAction.query).slice(0, 240), candidates: [] });
                        if (song && await djAddSong(song)) {
                            aiActed = true;
                            replaceLastDjMessage(data.message || `Sumé “${song.title}” a tu Playlist${djRemoteSuffix()}.`);
                        }
                    } else if (['pause', 'play', 'next', 'previous', 'clear', 'shuffle'].includes(aiAction?.type)) {
                        const remoteType = aiAction.type === 'previous' ? 'prev' : aiAction.type;
                        if (await djSendRemote(remoteType)) { aiActed = true; replaceLastDjMessage(data.message || 'Listo.'); }
                        else if (aiAction.type === 'pause' && typeof togglePlay === 'function' && typeof isPlaying !== 'undefined' && isPlaying) { togglePlay(); aiActed = true; replaceLastDjMessage(data.message || 'Pausé la reproducción.'); }
                        else if (aiAction.type === 'play' && typeof togglePlay === 'function' && typeof isPlaying !== 'undefined' && !isPlaying) { togglePlay(); aiActed = true; replaceLastDjMessage(data.message || 'Reanudé la reproducción.'); }
                        else if (aiAction.type === 'next' && typeof nextSong === 'function') { nextSong(true); aiActed = true; replaceLastDjMessage(data.message || 'Vamos con la siguiente pista.'); }
                        else if (aiAction.type === 'previous' && typeof prevSong === 'function') { prevSong(); aiActed = true; replaceLastDjMessage(data.message || 'Volví a la pista anterior.'); }
                        else if (aiAction.type === 'clear' && typeof clearQueue === 'function') { clearQueue(); aiActed = true; replaceLastDjMessage(data.message || 'Listo. Limpié lo que seguía en la Playlist.'); }
                        else if (aiAction.type === 'shuffle' && typeof toggleShuffle === 'function') { toggleShuffle(); aiActed = true; replaceLastDjMessage(data.message || 'Alterné el modo aleatorio.'); }
                    }
                    if (!aiActed) {
                        if (data.message) replaceLastDjMessage(data.message);
                        else replaceLastDjMessage(localConversation(text, current));
                    }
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
