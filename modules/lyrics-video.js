function isVisualVideo(song) {
    return !!song && (song.type === 'yt' || song.type === 'freevideo');
}

function lyricsTextKey(value) {
    return normalizeSourceText(value)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

let lyricsTranslationMode = false;
let lyricsSearchState = 'idle'; // idle | loading | found | notfound
let lyricsSearchSongUrl = '';
let lyricsTranslationLoading = false;
let lyricsTranslationToken = 0;
let lyricsMobileDockDismissed = false;

function isMobileLyricsDock() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 768px)').matches;
}

function showMobileLyricsDock() {
    if (!isMobileLyricsDock() || !currentLyrics || !isPlaying || !isVisualVideo(currentQueueSong()) || lyricsMobileDockDismissed) return;
    const overlay = document.getElementById('lyricsOverlay');
    const panel = document.getElementById('lyricsPanel');
    if (!overlay || !overlay.hidden) return;
    if (panel && !panel.hidden) panel.hidden = true;
    toggleLyricsPanel(true, { mobileDock: true });
}

function lyricsArtistName(song) {
    return normalizeSourceText(song?.artist || song?.channelTitle || '')
        .replace(/\b(official|music|channel|canal)\b/gi, ' ')
        .replace(/\s*[-|·–—]\s*(?:topic|official)\s*$/i, ' ')
        .replace(/(?:vevo|topic)$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
}
function lyricsTrackTitle(song) {
    let title = normalizeSourceText(song?.title || '')
        .replace(/\s*[([{]([^\])}]{0,120})[\])}]/g, (full, inner) => /\b(?:official|music|video|audio|lyrics?|lyric|visualizer|hd|hq|4k|vevo)\b/i.test(inner) ? ' ' : full)
        .replace(/\s+(?:official\s+)?(?:music\s+)?(?:video|audio|lyrics?|lyric|visualizer|hd|hq|4k)\s*$/i, ' ')
        .replace(/\s*[|·–—-]\s*(?:official|music|audio|video|lyrics?|lyric|visualizer|vevo)\b.*$/i, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const artist = lyricsTextKey(lyricsArtistName(song));
    const embedded = title.match(/^(.{2,100}?)\s+[-–—|·]\s+(.{2,160})$/);
    if (embedded) {
        const prefix = lyricsTextKey(embedded[1]);
        const compactPrefix = prefix.replace(/\s/g, '');
        const compactArtist = artist.replace(/\s/g, '');
        if (prefix === artist || (compactPrefix && compactPrefix === compactArtist)) title = embedded[2].trim();
    }
    return title;
}

function lyricsSongKey(song) {
    return `${lyricsTextKey(lyricsArtistName(song))}::${lyricsTextKey(lyricsTrackTitle(song))}`;
}

// De la descripcion se extraen pistas del tema ORIGINAL (covers, "de quien es", creditos):
// "Cover de 'Hallelujah' de Leonard Cohen", "tema de Queen", etc. Sin descripcion util, vacio.
function lyricsTitleHints(song) {
    // El tema original puede estar en el propio titulo: "Tool (acoustic cover by Summer Woods)"
    // trae el artista original entre parentesis, y el subtitulo/canal puede traer el tema.
    const hints = [];
    const push = (title, artist) => {
        const cleanTitle = String(title || '').replace(/^[\s"'“”‘’«»]+|[\s"'“”‘’«».,;:]+$/g, '').trim();
        const cleanArtist = String(artist || '').replace(/^[\s"'“”‘’«»]+|[\s"'“”‘’«».,;:]+$/g, '').trim();
        if (!cleanTitle || cleanTitle.length < 2 || cleanTitle.length > 90) return;
        if (/^(youtube|official|video|audio|music|cover|version|tema|cancion|song)$/i.test(cleanTitle)) return;
        const key = `${lyricsTextKey(cleanTitle)}::${lyricsTextKey(cleanArtist)}`;
        if (hints.some(hint => hint.key === key)) return;
        hints.push({ title: cleanTitle, artist: cleanArtist, key });
    };
    const rawTitle = normalizeSourceText(song?.title || '');
    const paren = rawTitle.match(/^(.{2,80}?)\s*[(\[]([^\])]{2,100})[)\]]/);
    if (paren) {
        const inside = paren[2];
        const outside = paren[1].trim();
        const coverMatch = inside.match(/(?:cover|versi[oó]n)\s+(?:by|de|por)\s+(.{2,60})/i);
        const originalArtist = coverMatch ? outside : '';
        const performer = coverMatch ? coverMatch[1].trim() : '';
        const subtitle = String(song?.description || '').trim().split(/\n/)[0].trim();
        if (coverMatch && subtitle && subtitle.length <= 90) push(subtitle, originalArtist);
        if (coverMatch && performer) push(outside, performer);
        if (!coverMatch && /cover|versi[oó]n/i.test(inside)) push(outside, lyricsArtistName(song));
    }
    const subtitleLine = String(song?.description || '').trim().split(/\n/)[0].trim();
    if (subtitleLine && subtitleLine.length >= 2 && subtitleLine.length <= 90 && !/^(youtube|official)/i.test(subtitleLine)) {
        push(subtitleLine, lyricsArtistName(song));
    }
    return hints;
}

function lyricsDescriptionHints(song) {
    const desc = normalizeSourceText(song?.description || '').slice(0, 1200);
    if (!desc) return lyricsTitleHints(song);
    const hints = [];
    const push = (title, artist) => {
        const cleanTitle = String(title || '').replace(/^[\s"'“”‘’«»]+|[\s"'“”‘’«».,;:]+$/g, '').trim();
        const cleanArtist = String(artist || '').replace(/^[\s"'“”‘’«»]+|[\s"'“”‘’«».,;:]+$/g, '').trim();
        if (!cleanTitle || cleanTitle.length < 2 || cleanTitle.length > 90) return;
        if (/^(youtube|official|video|audio|music|cover|version|tema|cancion|song)$/i.test(cleanTitle)) return;
        const key = `${lyricsTextKey(cleanTitle)}::${lyricsTextKey(cleanArtist)}`;
        if (hints.some(hint => hint.key === key)) return;
        hints.push({ title: cleanTitle, artist: cleanArtist, key });
    };
    const patterns = [
        /(?:cover|version)\s+(?:de\s+)?["'“”‘’«]([^"'“”‘’»]{2,90})["'“”‘’»]\s*(?:de|by|original(?:\s+de)?|interpretad[ao](?:\s+por)?)\s+([^.,;\n]{2,60})/i,
        /(?:cover|version)\s+(?:de\s+)?["'“”‘’«]([^"'“”‘’»]{2,90})["'“”‘’»]/i,
        /["'“”‘’«]([^"'“”‘’»]{2,90})["'“”‘’»]\s*(?:de|by|original(?:\s+de)?|interpretad[ao](?:\s+por)?)\s+([^.,;\n]{2,60})/i,
        /(?:original(?:mente)?\s+(?:de|by)|tema\s+de|canci[oó]n\s+de)\s+([^.,;\n]{2,60}?)(?:\s*[-–—|]\s*|\s+[-–—]\s+|[,;\n]|$)/i,
        /(.{2,90}?)\s+(?:cover|version)\s+(?:de|by)\s+([^.,;\n]{2,60})/i
    ];
    for (const pattern of patterns) {
        const match = desc.match(pattern);
        if (!match) continue;
        if (match[3] !== undefined) push(match[1], match[2]);
        else if (match[2] !== undefined) push(match[1], match[2]);
        else push('', match[1]);
    }
    const merged = [...lyricsTitleHints(song), ...hints];
    const seen = new Set();
    return merged.filter(hint => { if (seen.has(hint.key)) return false; seen.add(hint.key); return true; }).slice(0, 3);
}

function lyricsEligibleSong(song) {
    if (!song || song.isPlaylist || !['yt', 'mp3', 'freevideo'].includes(song.type)) return false;
    const artist = lyricsArtistName(song);
    const title = lyricsTrackTitle(song);
    if (!artist || !title || /^(youtube|canal|unknown|nowarfy)$/i.test(artist)) return false;
    if (song.type === 'yt' && typeof isNonMusicalVideo === 'function' && isNonMusicalVideo(song)) return false;
    const text = `${title} ${artist} ${song.description || ''}`.toLowerCase();
    if (/podcast|interview|entrevista|audiobook|audiolibro|spoken word|lecture|narration|chapter|news|noticias|tutorial|review|reaction/.test(text)) return false;
    return true;
}

function readLyricsCache() {
    try {
        const cache = JSON.parse(localStorage.getItem(LYRICS_CACHE_KEY) || '{}');
        return cache && typeof cache === 'object' ? cache : {};
    } catch (error) { return {}; }
}

function writeLyricsCache(key, value) {
    try {
        const cache = readLyricsCache();
        cache[key] = { ...value, savedAt: Date.now() };
        const entries = Object.entries(cache)
            .sort(([, a], [, b]) => Number(b?.savedAt || 0) - Number(a?.savedAt || 0))
            .slice(0, LYRICS_CACHE_MAX_ITEMS);
        localStorage.setItem(LYRICS_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch (error) {}
}

function readCachedLyrics(key) {
    const entry = readLyricsCache()[key];
    if (!entry || Date.now() - Number(entry.savedAt || 0) > LYRICS_CACHE_MAX_AGE_MS) return null;
    return entry.data?.found && entry.data?.verified ? entry.data : null;
}

function plainLyricsFromRecord(track) {
    if (track?.plainLyrics) return String(track.plainLyrics).trim();
    const synced = String(track?.syncedLyrics || '').trim();
    return synced.replace(/^\s*\[[^\]]+\]\s*/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

function setLyricsButtonsVisible(visible, label) {
    const button = document.getElementById('lyricsToggleBtn');
    const playerButton = document.getElementById('playerLyricsBtn');
    const text = label || 'Ver letra';
    if (button) {
        button.hidden = !visible;
        if (visible && !currentLyrics) button.innerHTML = `<i class="fas fa-music"></i> ${text}`;
        else if (visible) button.innerHTML = `<i class="fas fa-music"></i> Ver letra`;
        button.setAttribute('aria-expanded', 'false');
    }
    if (playerButton) {
        playerButton.hidden = !visible;
        playerButton.setAttribute('aria-expanded', 'false');
        playerButton.title = visible ? text : 'Ver letra';
        playerButton.setAttribute('aria-label', text);
    }
}

function setLyricsSearchState(state, song) {
    lyricsSearchState = state;
    lyricsSearchSongUrl = song?.url || '';
    const status = document.getElementById('lyricsToolbarStatus');
    const content = document.getElementById('lyricsContent');
    if (state === 'loading') {
        setLyricsButtonsVisible(true, 'Buscando letra…');
        if (status) status.textContent = 'Buscando letra…';
        if (content) content.textContent = 'Buscando la letra de esta canción en las fuentes públicas…';
    } else if (state === 'notfound') {
        setLyricsButtonsVisible(true, 'Letra no encontrada');
        if (status) status.textContent = 'Letra no encontrada en las fuentes públicas';
        if (content) content.textContent = 'No encontramos la letra de esta canción en las fuentes públicas. Tocá el botón de letra para reintentar la búsqueda.';
    } else if (state === 'idle') {
        setLyricsButtonsVisible(false);
        if (status) status.textContent = 'Letra verificada';
        if (content) content.textContent = '';
    }
}

function resetLyricsPanel() {
    lyricsRequestToken += 1;
    lyricsTranslationToken += 1;
    lyricsLoadingKey = '';
    currentLyrics = null;
    lyricsZoom = 1;
    const button = document.getElementById('lyricsToggleBtn');
    const panel = document.getElementById('lyricsPanel');
    const content = document.getElementById('lyricsContent');
    const status = document.getElementById('lyricsToolbarStatus');
    const source = document.getElementById('lyricsSourceLabel');
    const zoomValue = document.getElementById('lyricsZoomValue');
    const playerButton = document.getElementById('playerLyricsBtn');
    const overlay = document.getElementById('lyricsOverlay');
    const home = document.getElementById('lyricsPanelHome');
    const translateButton = document.getElementById('lyricsTranslateBtn');
    lyricsMobileDockDismissed = false;
    if (overlay) overlay.hidden = true;
    if (overlay) {
        overlay.classList.remove('lyrics-overlay-mobile-dock');
        overlay.setAttribute('aria-modal', 'true');
    }
    if (panel && home && panel.parentElement !== home) home.appendChild(panel);
    const upcoming = (typeof currentQueueSong === 'function') ? currentQueueSong() : null;
    if (lyricsEligibleSong(upcoming)) {
        lyricsSearchState = 'loading';
        lyricsSearchSongUrl = upcoming.url || '';
        if (button) { button.hidden = false; button.setAttribute('aria-expanded', 'false'); button.innerHTML = '<i class="fas fa-music"></i> Buscando letra…'; }
        if (playerButton) { playerButton.hidden = false; playerButton.setAttribute('aria-expanded', 'false'); playerButton.title = 'Buscando letra…'; }
        if (status) status.textContent = 'Buscando letra…';
        if (content) content.textContent = 'Buscando la letra de esta canción en las fuentes públicas…';
    } else {
        lyricsSearchState = 'idle';
        lyricsSearchSongUrl = '';
        if (button) { button.hidden = true; button.setAttribute('aria-expanded', 'false'); button.innerHTML = '<i class="fas fa-music"></i> Ver letra'; }
        if (playerButton) { playerButton.hidden = true; playerButton.setAttribute('aria-expanded', 'false'); }
    }
    if (panel) panel.hidden = true;
    if (content) { content.textContent = ''; content.style.fontSize = ''; }
    if (status) status.textContent = 'Letra verificada';
    if (source) source.textContent = 'Coincidencia corroborada por metadatos disponibles y la fuente pública.';
    if (zoomValue) zoomValue.textContent = '100%';
    lyricsTranslationMode = false;
    lyricsTranslationLoading = false;
    if (translateButton) { translateButton.disabled = false; translateButton.innerHTML = '<span aria-hidden="true">🇪🇸</span><span class="lyrics-translate-copy">Traducir</span>'; }
}

function renderLyricsPanel(data, song) {
    const text = plainLyricsFromRecord(data?.track);
    if (!data?.found || !data?.verified || !text || currentQueueSong()?.url !== song?.url) return false;
    const button = document.getElementById('lyricsToggleBtn');
    const status = document.getElementById('lyricsToolbarStatus');
    const content = document.getElementById('lyricsContent');
    const source = document.getElementById('lyricsSourceLabel');
    const sourceLink = document.getElementById('lyricsSourceLink');
    const playerButton = document.getElementById('playerLyricsBtn');
    if (!button || !status || !content || !source || !sourceLink) return false;
    currentLyrics = { ...data, resourceId: song.url };
    lyricsTranslationMode = false;
    lyricsSearchState = 'found';
    lyricsSearchSongUrl = song?.url || '';
    content.textContent = text;
    button.hidden = false;
    if (playerButton) playerButton.hidden = false;
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = '<i class="fas fa-music"></i> Ver letra';
    status.textContent = data.track.source === 'lyrics.ovh' ? 'Letra encontrada · lyrics.ovh' : `Letra verificada · ${data.track.source || 'fuente pública'}`;
    source.textContent = data.track.source === 'lyrics.ovh'
        ? 'Fuente alternativa consultada por artista y título; no informa duración para comprobar la versión.'
        : 'Coincidencia corroborada por metadatos disponibles y la fuente pública.';
    sourceLink.href = data.track.sourceUrl || 'https://lrclib.net/';
    showMobileLyricsDock();
    return true;
}

async function loadVerifiedLyrics(song, options = {}) {
    if (!lyricsEligibleSong(song)) return;
    const key = lyricsSongKey(song);
    if (currentLyrics?.resourceId === song.url) return;
    if (lyricsLoadingKey === key && !options.force) return;
    if (!options.force && lyricsSearchState === 'notfound' && lyricsSearchSongUrl === song.url) return;
    lyricsLoadingKey = key;
    const token = ++lyricsRequestToken;
    setLyricsSearchState('loading', song);
    if (!options.force) {
        const cached = readCachedLyrics(key);
        if (cached) { renderLyricsPanel(cached, song); lyricsLoadingKey = ''; return; }
    }
    const params = new URLSearchParams({ title: lyricsTrackTitle(song), artist: lyricsArtistName(song) });
    const duration = Number(song.duration);
    if (Number.isFinite(duration) && duration > 0) params.set('duration', String(Math.round(duration)));
    const descHint = normalizeSourceText(song?.description || '').slice(0, 500);
    if (descHint) params.set('description', descHint);
    const hints = lyricsDescriptionHints(song);
    if (hints.length) params.set('hints', JSON.stringify(hints.map(hint => ({ title: hint.title, artist: hint.artist }))));
    try {
        const response = await fetch(`/api/lyrics?${params.toString()}`, { headers: { Accept: 'application/json' } });
        const data = await response.json().catch(() => null);
        if (token !== lyricsRequestToken || currentQueueSong()?.url !== song?.url) return;
        if (!response.ok || !data?.found || !data?.verified) {
            setLyricsSearchState('notfound', song);
            return;
        }
        writeLyricsCache(key, { data });
        lyricsSearchState = 'found';
        lyricsSearchSongUrl = song.url || '';
        renderLyricsPanel(data, song);
    } catch (error) {
        if (token === lyricsRequestToken && currentQueueSong()?.url === song?.url) setLyricsSearchState('notfound', song);
    }
    finally {
        if (lyricsLoadingKey === key) lyricsLoadingKey = '';
    }
}

function retryLyricsSearch() {
    const song = (typeof currentQueueSong === 'function') ? currentQueueSong() : null;
    if (!song || !lyricsEligibleSong(song)) return;
    void loadVerifiedLyrics(song, { force: true });
}

function toggleLyricsPanel(forceOverlay = false, options = {}) {
    const button = document.getElementById('lyricsToggleBtn');
    const playerButton = document.getElementById('playerLyricsBtn');
    const panel = document.getElementById('lyricsPanel');
    if (!button || button.hidden || !panel) return;
    if (!currentLyrics) {
        // Todavia no hay letra verificada: mostrar el panel con el estado actual y reintentar.
        const song = currentQueueSong();
        if (!song || !lyricsEligibleSong(song)) return;
        panel.hidden = false;
        const overlay = document.getElementById('lyricsOverlay');
        const overlayHost = document.getElementById('lyricsOverlayPanelHost');
        const useOverlayRetry = forceOverlay || !isVisualVideo(song);
        if (useOverlayRetry && overlay && overlayHost) {
            overlayHost.appendChild(panel);
            overlay.hidden = false;
            overlay.classList.remove('lyrics-overlay-mobile-dock');
            overlay.setAttribute('aria-modal', 'true');
        }
        if (lyricsSearchState !== 'loading') setLyricsSearchState('loading', song);
        retryLyricsSearch();
        button.setAttribute('aria-expanded', 'true');
        playerButton?.setAttribute('aria-expanded', 'true');
        return;
    }
    const show = panel.hidden;
    const song = currentQueueSong();
    const overlay = document.getElementById('lyricsOverlay');
    const overlayHost = document.getElementById('lyricsOverlayPanelHost');
    const home = document.getElementById('lyricsPanelHome');
    const useOverlay = forceOverlay || !isVisualVideo(song);
    if (!show && overlay?.classList.contains('lyrics-overlay-mobile-dock')) lyricsMobileDockDismissed = true;
    if (show && useOverlay && overlay && overlayHost) {
        overlayHost.appendChild(panel);
        overlay.hidden = false;
        overlay.classList.toggle('lyrics-overlay-mobile-dock', Boolean(options.mobileDock));
        if (options.mobileDock) overlay.setAttribute('aria-modal', 'false');
    } else if (!show && overlay) {
        overlay.hidden = true;
        overlay.classList.remove('lyrics-overlay-mobile-dock');
        overlay.setAttribute('aria-modal', 'true');
        if (home && panel.parentElement !== home) home.appendChild(panel);
    }
    panel.hidden = !show;
    button.setAttribute('aria-expanded', String(show));
    button.innerHTML = show ? '<i class="fas fa-eye-slash"></i> Ocultar letra' : '<i class="fas fa-music"></i> Ver letra';
    if (playerButton) playerButton.setAttribute('aria-expanded', String(show));
    if (show && !options.mobileDock) document.getElementById('lyricsScroll')?.focus?.({ preventScroll: true });
}

function updateLyricsTranslationButton() {
    const button = document.getElementById('lyricsTranslateBtn');
    if (!button) return;
    const copy = button.querySelector('.lyrics-translate-copy');
    button.disabled = lyricsTranslationLoading;
    button.setAttribute('aria-label', lyricsTranslationLoading ? 'Traduciendo letra al español' : (lyricsTranslationMode ? 'Mostrar letra original' : 'Traducir letra al español'));
    button.title = lyricsTranslationLoading ? 'Traduciendo…' : (lyricsTranslationMode ? 'Mostrar letra original' : 'Traducir al español');
    if (copy) copy.textContent = lyricsTranslationLoading ? 'Traduciendo…' : (lyricsTranslationMode ? 'Original' : 'Traducir');
}

async function toggleLyricsTranslation() {
    if (!currentLyrics || lyricsTranslationLoading) return;
    const content = document.getElementById('lyricsContent');
    const status = document.getElementById('lyricsToolbarStatus');
    const source = document.getElementById('lyricsSourceLabel');
    if (!content) return;
    if (currentLyrics.translatedText) {
        lyricsTranslationMode = !lyricsTranslationMode;
        content.textContent = lyricsTranslationMode ? currentLyrics.translatedText : plainLyricsFromRecord(currentLyrics.track);
        if (status) status.textContent = lyricsTranslationMode ? 'Traducción automática al español' : (currentLyrics.track.source === 'lyrics.ovh' ? 'Letra encontrada · lyrics.ovh' : `Letra verificada · ${currentLyrics.track.source || 'fuente pública'}`);
        if (source) source.textContent = lyricsTranslationMode
            ? 'Traducción generada con el proveedor de IA configurado en YouToo.'
            : (currentLyrics.track.source === 'lyrics.ovh' ? 'Fuente alternativa consultada por artista y título; no informa duración para comprobar la versión.' : 'Coincidencia corroborada por metadatos disponibles y la fuente pública.');
        updateLyricsTranslationButton();
        return;
    }
    const originalText = plainLyricsFromRecord(currentLyrics.track);
    if (!originalText) { showToast('No hay letra cargada para traducir', 'fa-language'); return; }
    const resourceId = currentLyrics.resourceId;
    const token = lyricsRequestToken;
    const translationToken = ++lyricsTranslationToken;
    lyricsTranslationLoading = true;
    updateLyricsTranslationButton();
    if (status) status.textContent = 'Traduciendo al español…';
    try {
        const response = await fetch('/api/translate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ text: originalText, targetLanguage: 'es' })
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data?.translatedText) throw new Error(data?.error?.message || 'No se pudo traducir la letra');
        if (token !== lyricsRequestToken || translationToken !== lyricsTranslationToken || currentLyrics?.resourceId !== resourceId) return;
        currentLyrics.translatedText = String(data.translatedText).trim();
        lyricsTranslationMode = true;
        content.textContent = currentLyrics.translatedText;
        if (status) status.textContent = 'Traducción automática al español';
        if (source) source.textContent = 'Traducción generada con el proveedor de IA configurado en YouToo.';
        const song = currentQueueSong();
        if (song) writeLyricsCache(lyricsSongKey(song), { data: currentLyrics });
    } catch (error) {
        if (token === lyricsRequestToken && translationToken === lyricsTranslationToken && currentLyrics?.resourceId === resourceId) {
            if (status) status.textContent = currentLyrics.track.source === 'lyrics.ovh' ? 'Letra encontrada · lyrics.ovh' : `Letra verificada · ${currentLyrics.track.source || 'fuente pública'}`;
            showToast(error?.message || 'No se pudo traducir la letra', 'fa-language');
            if (status) status.textContent = 'No se pudo traducir: ' + (error?.message || 'error del servidor');
        }
    } finally {
        if (translationToken === lyricsTranslationToken) {
            lyricsTranslationLoading = false;
            updateLyricsTranslationButton();
        }
    }
}

function applyLyricsZoom() {
    const content = document.getElementById('lyricsContent');
    const value = document.getElementById('lyricsZoomValue');
    if (content) content.style.fontSize = `${lyricsZoom}rem`;
    if (value) value.textContent = `${Math.round(lyricsZoom * 100)}%`;
}

function changeLyricsZoom(delta) {
    if (!currentLyrics) return;
    lyricsZoom = Math.min(1.6, Math.max(.75, Math.round((lyricsZoom + Number(delta || 0)) * 100) / 100));
    applyLyricsZoom();
}

function resetLyricsZoom() {
    lyricsZoom = 1;
    applyLyricsZoom();
}

function renderVideoStageDetails(song) {
    const meta = document.getElementById('videoStageMeta');
    const description = document.getElementById('videoStageDescription');
    const channelButton = document.getElementById('videoStageChannelBtn');
    if (!meta || !description || !channelButton) return;
    const duration = formatContentDuration(song?.duration);
    const isFreeVideo = song?.type === 'freevideo';
    const channel = isFreeVideo ? 'Wikimedia Commons' : (song?.channelTitle || song?.artist || 'Canal público de YouTube');
    const kind = isFreeVideo ? `Video libre${song?.license ? ` · ${song.license}` : ''}` : (song?.isPlaylist ? 'Lista de reproducción' : 'Video de YouTube');
    const entries = [
        { icon: 'fa-clock', label: duration === '—' ? 'Duración en el reproductor' : duration },
        { icon: song?.isPlaylist ? 'fa-list' : 'fa-clapperboard', label: kind },
        { icon: isFreeVideo ? 'fa-leaf' : 'fa-satellite-dish', label: channel }
    ];
    meta.innerHTML = entries.map(entry => `<span><i class="fas ${entry.icon}"></i>${escapeHtml(entry.label)}</span>`).join('');
    const cleanDescription = descriptionExcerpt(song?.description || '', 430);
    description.textContent = cleanDescription || (isFreeVideo ? 'Clip con licencia abierta alojado en Wikimedia Commons.' : 'No hay una descripción pública disponible para este video.');
    description.classList.toggle('is-empty', !cleanDescription);
    channelButton.hidden = !song?.channelId;
    void loadVerifiedLyrics(song);
}

function openVideoStageChannel() {
    const song = currentQueueSong();
    if (!song?.channelId) { showToast('No hay un canal disponible para abrir', 'fa-satellite-dish'); return; }
    browseChannel(song.channelId, song.channelTitle || song.artist || 'Canal de YouTube');
}

let videoStageFocusScrollUntil = 0;

function focusVideoStage(stage) {
    if (!stage) return;
    // Si el escenario ya está completo a la vista no movemos la página:
    // evita saltos molestos en escritorio o al cambiar de video desde el propio escenario.
    const rect = stage.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    if (rect.top >= 0 && rect.bottom <= viewportHeight) return;
    // Bloquea el autominimizado por "out-of-view" mientras dura el desplazamiento.
    videoStageFocusScrollUntil = Date.now() + 1200;
    const reduceMotion = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.requestAnimationFrame(() => {
        stage.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    });
}

function updateVideoStageToggle(isVisible) {
    const button = document.getElementById('videoStageToggleBtn');
    if (!button) return;
    const song = currentQueueSong();
    const isVideo = isVisualVideo(song);
    const minimized = isVideo && Boolean(isPlaying) && !isVisible;
    const copy = button.querySelector('.video-stage-toggle-copy');
    const reason = videoStageAutoHiddenReason;
    button.hidden = !minimized;
    button.classList.toggle('video-minimized', minimized);
    if (minimized) {
        const automatic = reason === 'document-hidden' || reason === 'out-of-view' || reason === 'navigation';
        const smallText = automatic ? 'Ocultado para ahorrar carga' : 'El audio sigue activo';
        if (copy) copy.innerHTML = `<strong>Mostrar video</strong><small>${smallText}</small>`;
        button.title = automatic ? 'El video no estaba visible; volver a mostrarlo' : 'El video sigue activo · volver a mostrar';
        button.setAttribute('aria-label', automatic ? 'El video se ocultó automáticamente; volver a mostrar video' : 'El video sigue activo; volver a mostrar video');
    }
}

function setVideoStageMinimized(minimized, options = {}) {
    const stage = document.getElementById('videoStage');
    const song = currentQueueSong();
    if (!stage || !isVisualVideo(song)) return;
    videoStageMinimized = !!minimized;
    videoStageManualMinimized = videoStageMinimized && options.manual === true;
    videoStageAutoHiddenReason = videoStageMinimized ? (options.autoReason || (options.manual ? '' : videoStageAutoHiddenReason)) : '';
    stage.classList.toggle('visible', !videoStageMinimized);
    if (videoStageMinimized) stage.classList.remove('is-error');
    updateVideoStageToggle(!videoStageMinimized);
    persistVideoResumeSession(true);
    if (videoStageMinimized && options.autoReason === 'out-of-view') showMobileLyricsDock();
    if (!videoStageMinimized && options.focus) focusVideoStage(stage);
}

function clearYouTubeEmbedFallback() {
    const fallback = document.getElementById('videoEmbedFallback');
    const openButton = document.getElementById('videoEmbedOpenBtn');
    const popupButton = document.getElementById('videoEmbedPopupBtn');
    youtubeEmbedFallbackUrl = '';
    if (fallback) fallback.hidden = true;
    if (openButton) { openButton.href = '#'; openButton.removeAttribute('aria-disabled'); }
    if (popupButton) popupButton.disabled = false;
}

function showYouTubeEmbedFallback(song, errorCode = '') {
    const fallback = document.getElementById('videoEmbedFallback');
    const title = document.getElementById('videoEmbedFallbackTitle');
    const message = document.getElementById('videoEmbedFallbackMessage');
    const openButton = document.getElementById('videoEmbedOpenBtn');
    const popupButton = document.getElementById('videoEmbedPopupBtn');
    const stage = document.getElementById('videoStage');
    const url = getCurrentContentLink(song);
    if (!fallback || !title || !message || !openButton || !popupButton || !stage || !url) return;
    youtubeEmbedFallbackUrl = url;
    title.textContent = song?.title || 'Este video necesita YouTube';
    const reason = errorCode === 'api-load'
        ? 'No pudimos cargar el reproductor integrado de YouTube.'
        : Number(errorCode) === 101 || Number(errorCode) === 150
            ? 'El creador no permite la reproducción dentro de otras páginas.'
            : 'YouTube no pudo reproducirlo dentro del reproductor integrado.';
    message.textContent = `${reason} Podés abrirlo en una ventana compacta oficial sin cerrar YouToo®.`;
    openButton.href = url;
    openButton.setAttribute('aria-label', `Ver ${song?.title || 'este video'} en YouTube`);
    popupButton.disabled = false;
    fallback.hidden = false;
    stage.classList.add('is-error');
}

function openYouTubeCompactWindow() {
    const song = currentQueueSong();
    const url = youtubeEmbedFallbackUrl || getCurrentContentLink(song);
    if (!url || song?.type !== 'yt') return;
    const features = 'popup=yes,width=720,height=450,resizable=yes,scrollbars=no,toolbar=no,menubar=no,location=no,status=no';
    let popup = null;
    try { popup = window.open(url, 'nowarfy-youtube-compact', features); } catch (error) { popup = null; }
    if (!popup) {
        showToast('Chrome bloqueó la ventana; permití ventanas emergentes para abrir YouTube en flotante', 'fa-up-right-and-down-left-from-center');
        return;
    }
    youtubeCompactWindow = popup;
    try { popup.focus(); } catch (error) {}
    showToast('YouTube se abrió en una ventana compacta; YouToo® sigue abierto', 'fab fa-youtube');
}

function showVideoStage(song, options = {}) {
    const stage = document.getElementById('videoStage');
    const fallback = document.getElementById('videoEmbedFallback');
    const keepFallback = !!(fallback && !fallback.hidden && youtubeEmbedFallbackUrl && youtubeEmbedFallbackUrl === getCurrentContentLink(song));
    if (!keepFallback) {
        clearYouTubeEmbedFallback();
        stage.classList.remove('is-error');
    }
    setVideoFramePoster(song, false);
    const hiddenDocument = document.visibilityState === 'hidden';
    stage.classList.toggle('visible', !hiddenDocument);
    videoStageMinimized = hiddenDocument;
    videoStageManualMinimized = false;
    videoStageAutoHiddenReason = hiddenDocument ? 'document-hidden' : '';
    document.getElementById('videoStageTitle').textContent = song.title || (song.type === 'freevideo' ? 'Video libre' : 'Video de YouTube');
    document.getElementById('videoStageArtist').textContent = song.type === 'freevideo' ? `${song.artist || 'Wikimedia Commons'} · ${song.license || 'licencia abierta'}` : (song.channelTitle || song.artist || '');
    const kicker = document.querySelector('.video-stage-kicker');
    const note = document.querySelector('.video-stage-note');
    if (kicker) kicker.textContent = song.type === 'freevideo' ? 'Reproduciendo video libre' : 'Reproduciendo desde YouTube';
    if (note) note.textContent = song.type === 'freevideo' ? 'Archivo público de Wikimedia Commons. Revisá la ficha de origen para atribución y licencia.' : 'Datos extraídos de la ficha pública del video. Algunos videos pueden estar restringidos por su creador, región o YouTube.';
    renderVideoStageDetails(song);
    renderVideoSuggestions(song);
    updateVideoStageToggle(!videoStageMinimized);
    if (options.focus && !videoStageMinimized) focusVideoStage(stage);
}

function hideVideoStage(pauseVideo = false, options = {}) {
    const song = currentQueueSong();
    if (!isVisualVideo(song)) {
        videoStageMinimized = false;
        document.getElementById('videoStage').classList.remove('visible', 'is-error');
        updateVideoStageToggle(true);
        return;
    }
    setVideoStageMinimized(true, options);
    if (pauseVideo && isPlaying) {
        if (song.type === 'yt' && ytPlayer) ytPlayer.pauseVideo();
        else if (song.type === 'freevideo') freeVideoEl.pause();
        isPlaying = false;
        if (song.type === 'yt') persistVideoResumeSession(true);
        updateIcon();
        updatePlaybackState();
    }
}

function setVideoFramePoster(song) {
    const poster = document.getElementById('videoFramePoster');
    if (!poster) return;
    const source = String(song?.img || '').trim();
    poster.onerror = () => { poster.hidden = true; poster.classList.remove('is-restoring'); };
    poster.src = source;
    poster.alt = source ? `Miniatura de ${song?.title || 'la pista actual'}` : '';
    poster.hidden = !source;
    poster.classList.remove('is-restoring');
}

function toggleVideoStageVisibility() {
    const song = currentQueueSong();
    if (!isVisualVideo(song)) { showToast('No hay un video activo para mostrar', 'fa-clapperboard'); return; }
    const stage = document.getElementById('videoStage');
    if (stage.classList.contains('visible')) hideVideoStage(false, { manual: true });
    else {
        setVideoStageMinimized(false, { focus: true });
        if (song.type === 'freevideo') { freeVideoEl.style.display = 'block'; }
    }
}

function setupVideoStageObserver() {
    const stage = document.getElementById('videoStage');
    if (!stage || !window.IntersectionObserver) return;
    videoStageObserver?.disconnect();
    videoStageObserver = new IntersectionObserver(entries => {
        const entry = entries[0];
        const song = currentQueueSong();
        if (!entry || !isVisualVideo(song)) return;
        if (Date.now() < videoStageFocusScrollUntil) return;
        const frame = stage.querySelector('.video-frame');
        const rect = frame?.getBoundingClientRect() || entry.boundingClientRect;
        if (!videoStageMinimized && stage.classList.contains('visible')) {
            const scrolledOut = (rect.bottom < 120 || rect.top > window.innerHeight - 120) && rect.height > 0;
            if (scrolledOut) {
                setVideoStageMinimized(true, { autoReason: 'out-of-view' });
            }
        } else if (videoStageMinimized && videoStageAutoHiddenReason === 'out-of-view') {
            const scrolledIn = rect.top >= -10 && rect.bottom > 200 && entry.intersectionRatio > 0.65;
            if (scrolledIn) {
                setVideoStageMinimized(false);
            }
        }
    }, { root: null, threshold: [0, 0.15, 0.5, 0.65, 0.75, 0.85, 1.0], rootMargin: '0px 0px 0px 0px' });
    videoStageObserver.observe(stage);
}

function setupVideoStageVisibilityAwareness() {
    const frame = document.querySelector('#videoStage .video-frame');
    frame?.addEventListener('dblclick', event => {
        const target = event.target;
        const isNativeVideo = target === freeVideoEl;
        // Los eventos dentro del iframe de YouTube no atraviesan su origen.
        // YouTube gestiona allí su propio doble clic para pantalla completa.
        if (!isNativeVideo || !isVisualVideo(currentQueueSong())) return;

        if (document.fullscreenElement || document.webkitFullscreenElement || freeVideoEl.webkitDisplayingFullscreen) {
            const exitFullscreen = document.exitFullscreen || document.webkitExitFullscreen || freeVideoEl.webkitExitFullscreen;
            if (!exitFullscreen) {
                showToast('No se pudo salir de pantalla completa', 'fa-triangle-exclamation');
                return;
            }
            Promise.resolve(exitFullscreen.call(document.fullscreenElement || document.webkitFullscreenElement ? document : freeVideoEl)).catch(error => {
                console.warn('[YouToo] No se pudo salir de pantalla completa', error);
                showToast('No se pudo salir de pantalla completa', 'fa-triangle-exclamation');
            });
            return;
        }

        const fullscreenTarget = freeVideoEl;
        if (typeof fullscreenTarget.requestFullscreen === 'function') {
            fullscreenTarget.requestFullscreen().catch(error => {
                console.warn('[YouToo] No se pudo activar pantalla completa', error);
                showToast('No se pudo activar pantalla completa', 'fa-triangle-exclamation');
            });
        } else if (isNativeVideo && typeof freeVideoEl.webkitEnterFullscreen === 'function') {
            freeVideoEl.webkitEnterFullscreen();
        } else {
            showToast('Este navegador no permite pantalla completa para este video', 'fa-triangle-exclamation');
        }
    });
    document.addEventListener('visibilitychange', () => {
        const stage = document.getElementById('videoStage');
        const song = currentQueueSong();
        if (document.visibilityState === 'hidden' && stage?.classList.contains('visible') && isVisualVideo(song)) {
            setVideoStageMinimized(true, { autoReason: 'document-hidden' });
        } else if (
            document.visibilityState === 'visible' &&
            isPlaying &&
            isVisualVideo(song) &&
            videoStageAutoHiddenReason === 'document-hidden'
        ) {
            setVideoStageMinimized(false);
        }
    });
}

function initYTPlayer(resourceId, isPlaylist = false, resumeSession = null, deferAutoplay = false) {
    pendingVideoResumeSession = resumeSession || pendingVideoResumeSession;
    clearTimeout(ytStartupTimer);
    ytStartupTimer = null;
    document.getElementById('yt-player-container').innerHTML = '<div id="yt-player"></div>';
    const playerConfig = {
        host: 'https://www.youtube-nocookie.com',
        height: '100%',
        width: '100%',
        playerVars: { 'autoplay': deferAutoplay ? 0 : 1, 'controls': 1, 'playsinline': 1, 'enablejsapi': 1, 'rel': 0, 'modestbranding': 1, 'fs': 1, 'origin': window.location.origin },
        events: { 'onReady': onYTReady, 'onStateChange': onYTStateChange, 'onError': onYTError }
    };

    if (isPlaylist) {
        playerConfig.playerVars.listType = 'playlist';
        playerConfig.playerVars.list = resourceId;
    } else {
        playerConfig.videoId = resourceId;
    }

    ytPlaybackIntent = !deferAutoplay;
    ytPlayer = new YT.Player('yt-player', playerConfig);
}

function requestYouTubePlayback(reason = 'retry') {
    const song = currentQueueSong();
    if (externalAudioFocusInterrupted) return false;
    if (!ytPlayer || song?.type !== 'yt' || !ytPlaybackIntent || playbackStoppedByUser) return false;
    let state = null;
    try { state = ytPlayer.getPlayerState?.(); } catch (error) { state = null; }
    if (window.YT?.PlayerState?.PLAYING != null && state === YT.PlayerState.PLAYING) {
        startSilentLoop();
        return true;
    }
    if (window.YT?.PlayerState?.BUFFERING != null && state === YT.PlayerState.BUFFERING) return true;
    const now = Date.now();
    if (now - ytPlayCommandAt < YT_PLAY_RETRY_THROTTLE_MS) return false;
    ytPlayCommandAt = now;
    try {
        ytPlayer.playVideo();
        startSilentLoop();
        return true;
    } catch (error) {
        return false;
    }
}

function armYouTubeStartupWatchdog(expectedUrl, attempt = 0) {
    clearTimeout(ytStartupTimer);
    ytStartupTimer = setTimeout(() => {
        if (currentQueueSong()?.url !== expectedUrl || playbackStoppedByUser || externalAudioFocusInterrupted || !ytPlaybackIntent || !ytPlayer?.getPlayerState) return;
        requestYouTubePlayback(`startup-timeout-retry-${attempt + 1}`);
        let state = null;
        try { state = ytPlayer.getPlayerState(); } catch (error) { return; }
        if (state === window.YT?.PlayerState?.PLAYING) return;
        if (attempt < 3 || String(externalAudioFocusLastState).startsWith('probable:')) {
            armYouTubeStartupWatchdog(expectedUrl, attempt < 3 ? attempt + 1 : 0);
            return;
        }
        setTrackLoading(false);
        document.getElementById('videoStage')?.classList.add('is-error');
        showToast('YouTube está tardando en responder; no cambiamos de pista todavía', 'fa-hourglass-half');
    }, 12000);
}

function onYTReady(event) {
    if (event?.target && event.target !== ytPlayer) return;
    const iframe = ytPlayer?.getIframe?.();
    if (iframe) {
        iframe.allowFullscreen = true;
        iframe.setAttribute('allowfullscreen', '');
        iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
        iframe.setAttribute('title', 'Reproductor de video de YouTube');
    }
    const v = parseFloat(document.getElementById('volumeSlider').value);
    if (ytPlayer.setVolume) ytPlayer.setVolume(v * 100);
    const song = currentQueueSong();
    if (song?.type === 'yt' && ytPlayer.getDuration) {
        renderVideoStageDetails({ ...song, duration: song.duration || ytPlayer.getDuration() });
    }
    clearYouTubeEmbedFallback();
    const resume = pendingVideoResumeSession;
    pendingVideoResumeSession = null;
    if (resume && song?.type === 'yt' && String(resume.resourceId) === String(song.url)) {
        const position = Math.max(0, Number(resume.position) || 0);
        if (position > 1 && ytPlayer.seekTo) ytPlayer.seekTo(position, true);
        if (resume.wasPlaying === false && ytPlayer.pauseVideo) ytPlayer.pauseVideo();
        if (restoreVideoMinimizedAfterReady) {
            restoreVideoMinimizedAfterReady = false;
            window.setTimeout(() => setVideoStageMinimized(true), 0);
        }
    }
    if (song?.type === 'yt' && !externalAudioFocusInterrupted && !playbackStoppedByUser && !(resume?.wasPlaying === false) && ytPlayer.playVideo) {
        ytPlaybackIntent = true;
        requestYouTubePlayback('ready');
        armYouTubeStartupWatchdog(song.url);
    }
}
function onYTStateChange(event) {
    if (event?.target && event.target !== ytPlayer) return;
    if (event.data === YT.PlayerState.PLAYING) {
        if (externalAudioFocusInterrupted) {
            try { ytPlayer?.pauseVideo?.(); } catch (error) {}
            return;
        }
        externalAudioFocusLastState = '';
        if (isNativeYouTubePlaylistPlayback()) syncNativeYouTubePlaylistPosition();
        clearTimeout(ytStartupTimer);
        ytStartupTimer = null;
        playbackStoppedByUser = false;
        isPlaying = true;
        showMobileLyricsDock();
        startSilentLoop();
        setTrackLoading(false);
        if (!progressInterval) startProgress(ytPlayer);
        if (nowarfyRemoteIsPlayer) void publishNowarfyRemoteState();
    } else if (event.data === YT.PlayerState.PAUSED) {
        const pageHasFocus = typeof document.hasFocus === 'function' ? document.hasFocus() : document.visibilityState !== 'hidden';
        if (document.visibilityState !== 'hidden' && pageHasFocus && !externalAudioFocusInterrupted && isPlaying) {
            ytPlaybackIntent = false;
            playbackStoppedByUser = true;
            stopSilentLoop();
            clearTimeout(ytStartupTimer);
            ytStartupTimer = null;
            isPlaying = false;
            persistVideoResumeSession(true);
            updateIcon();
            updatePlaybackState();
            if (nowarfyRemoteIsPlayer) void publishNowarfyRemoteState();
            return;
        }
        if ((document.visibilityState === 'hidden' || !pageHasFocus) && !NOWARFY_AUDIO_PRIORITY_MODE && ytPlaybackIntent && !playbackStoppedByUser && !externalAudioFocusInterrupted) {
            schedulePossibleExternalAudioYield('youtube-paused-out-of-focus');
            return;
        }
        const shouldKeepPlaying = ytPlaybackIntent && !playbackStoppedByUser;
        if (shouldKeepPlaying) {
            isPlaying = true;
            startSilentLoop();
            requestYouTubePlayback('background-paused');
        } else {
            stopSilentLoop();
            clearTimeout(ytStartupTimer);
            ytStartupTimer = null;
            isPlaying = false;
            persistVideoResumeSession(true);
        }
        if (nowarfyRemoteIsPlayer) void publishNowarfyRemoteState();
    } else if (event.data === YT.PlayerState.BUFFERING) {
        setTrackLoading(true, currentIndex);
    } else if (event.data === YT.PlayerState.ENDED) {
        ytPlaybackIntent = false;
        isPlaying = false;
        stopSilentLoop();
        clearVideoResumeSession();
        queueAutomaticAdvance('youtube-ended');
    }
    updateIcon();
    updatePlaybackState();
}
function onYTError(event) {
    if (event?.target && event.target !== ytPlayer) return;
    if (externalAudioFocusInterrupted) return;
    clearTimeout(ytStartupTimer);
    ytStartupTimer = null;
    ytPlaybackIntent = false;
    stopSilentLoop();
    setTrackLoading(false);
    isPlaying = false;
    const song = currentQueueSong();
    showYouTubeEmbedFallback(song, event?.data);
    showToast('No se pudo reproducir este video en YouToo®; probando la siguiente pista', 'fab fa-youtube');
    updateIcon();
    updatePlaybackState();
    queueAutomaticAdvance('youtube-error');
}

function togglePlay() {
    if (nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer) {
        // Justo después de un traspaso, "play" es idempotente y evita pausar el
        // equipo que acaba de arrancar por la orden anterior.
        const intent = Date.now() < nowarfyHandoffPendingUntil ? 'play' : 'toggle';
        void sendNowarfyCommand(intent, null, true);
        return;
    }
    if (externalAudioFocusInterrupted) { showToast('YouToo® cedió el audio a otra aplicación', 'fa-volume-high'); return; }
    if (currentIndex === -1 || !queue[currentIndex]) return;
    if (!ytPlayer && !audioEl.src && !freeVideoEl.src) {
        const resume = pendingVideoResumeSession;
        const explicitResume = resume ? { ...resume, wasPlaying: true } : null;
        playQueueAt(currentIndex, explicitResume ? { resumeSession: explicitResume, restoreMinimized: !!explicitResume.minimized } : {});
        return;
    }
    const song = queue[currentIndex];
    if (isPlaying) {
        playbackStoppedByUser = true;
        clearAutomaticAdvance();
    } else {
        playbackStoppedByUser = false;
    }
    if (song.type === 'yt') {
        if (ytPlayer) {
            if (isPlaying) { ytPlaybackIntent = false; ytPlayer.pauseVideo(); stopSilentLoop(); }
            else { ytPlaybackIntent = true; ytPlayer.playVideo(); startSilentLoop(); }
            isPlaying = !isPlaying;
        }
    } else {
        if (crossfadeInProgress) cancelDirectCrossfade();
        if (isPlaying) {
            activeAudioEl.pause();
            stopSilentLoop();
            isPlaying = false;
        } else {
            const playAttempt = activeAudioEl.play();
            startSilentLoop();
            isPlaying = true;
            if (playAttempt?.catch) {
                playAttempt.catch(() => {
                    isPlaying = false;
                    stopSilentLoop();
                    setTrackLoading(false);
                    updateIcon();
                    updatePlaybackState();
                    showToast('El navegador bloqueó la reproducción; tocá Reproducir para habilitarla', 'fa-play');
                });
            }
        }
    }
    showMobileLyricsDock();
    updateIcon();
    updatePlaybackState();
}

function nextSong(manual = false) {
    if (manual && nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer) { void sendNowarfyCommand('next'); return true; }
    if (queue.length === 0) return false;
    const deferAutoplay = manual && (playbackStoppedByUser || (!isPlaying && !ytPlaybackIntent));
    if (queuePlaybackMode === 'prebuilt_playlist') {
        const advanced = shuffleMode
            ? advanceShuffledPlaylist(currentPlayingQid, { deferAutoplay })
            : advancePrebuiltPlaylist(currentPlayingQid, { deferAutoplay });
        if (advanced) return true;
        if (!manual) finishPrebuiltPlaylistPlayback('Terminó la playlist de YouTube');
        else showToast('Ya estás en el último video de esta playlist', 'fa-flag-checkered');
        return true;
    }
    if (manual && shuffleMode) {
        // En aleatorio se respeta el bloqueo: se elige solo entre artistas permitidos.
        const playableIndexes = queue
            .map((item, itemIndex) => itemIndex)
            .filter(itemIndex => typeof isSongArtistBlocked !== 'function' || !isSongArtistBlocked(queue[itemIndex]));
        if (!playableIndexes.length) {
            showToast('Todos los artistas de la cola están bloqueados', 'fa-ban');
            return true;
        }
        playQueueAt(playableIndexes[Math.floor(Math.random() * playableIndexes.length)], { deferAutoplay });
        return true;
    }
    const current = queue[currentIndex];
    if (!manual && current?.type === 'yt') return continueVideoAutoplay();
    const idx = queue.findIndex(s => s._qid === currentPlayingQid);
    if (idx === -1) return false;
    if (!manual && queue.length === 1) return false;
    let next = idx + 1;
    // Siguiente (botón o fin de pista): saltea artistas bloqueados sin borrarlos de la cola.
    if (typeof isSongArtistBlocked === 'function') {
        const playable = queue.findIndex((item, itemIndex) => itemIndex >= next && !isSongArtistBlocked(item));
        if (playable >= 0) next = playable;
    }
    if (next >= queue.length) {
        void recoverAutomaticQueue(currentPlayingQid);
        return true;
    }
    playQueueAt(next, { deferAutoplay });
    return true;
}
function prevSong() {
    if (nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer) { void sendNowarfyCommand('prev'); return; }
    if (queue.length === 0) return;
    const idx = queue.findIndex(s => s._qid === currentPlayingQid);
    let prev = idx - 1;
    if (prev < 0) prev = queue.length - 1;
    playQueueAt(prev);
}
function stopAll(options = {}) {
    const preserveYouTubePlayer = options.preserveYouTubePlayer === true;
    clearAutomaticAdvance();
    clearTimeout(ytStartupTimer);
    ytStartupTimer = null;
    ytPlaybackIntent = false;
    ytPlayCommandAt = 0;
    if (ytPlayer && !preserveYouTubePlayer) { try { if (typeof ytPlayer.stopVideo === 'function') ytPlayer.stopVideo(); if (typeof ytPlayer.destroy === 'function') ytPlayer.destroy(); } catch (_) {} ytPlayer = null; }
    if (!preserveYouTubePlayer) pendingYTRequest = null;
    freeVideoEl.pause();
    freeVideoEl.currentTime = 0;
    freeVideoEl.removeAttribute('src');
    freeVideoEl.dataset.queueId = '';
    freeVideoEl.hidden = true;
    clearInterval(crossfadeTimer);
    crossfadeInProgress = false;
    [audioEl, nextAudioEl].forEach(audio => { audio.pause(); audio.currentTime = 0; audio.dataset.queueId = ''; });
    activeAudioEl = audioEl;
    if (progressInterval) clearInterval(progressInterval);
    progressInterval = null;
    isPlaying = false;
    updateIcon();
    updatePlaybackState();
    progFill.style.width = '0%';
    progThumb.style.left = '0%';
}

function startProgress(source) {
    if (progressInterval) clearInterval(progressInterval);
    nowarfyProgressSource = source;
    if (nowarfyPageHidden) { progressInterval = null; return; }
    progressInterval = setInterval(() => {
        if (nowarfyPageHidden || isSeeking) return;
        let curr, dur;
        if (source === ytPlayer) {
            curr = source.getCurrentTime();
            dur = source.getDuration();
        } else { curr = source.currentTime; dur = source.duration; }
        persistVideoResumeSession();
        if (dur) {
            const pct = (curr / dur) * 100;
            updateMediaPosition(dur, curr);
            progFill.style.width = `${pct}%`;
            progThumb.style.left = `${pct}%`;
            currTimeEl.innerText = format(curr);
            totalTimeEl.innerText = format(dur);
        }
    }, 500);
}

// Como Winamp: un clic en el tiempo cambia entre tiempo transcurrido y tiempo que falta (-m:ss).
let nowarfyShowRemainingTime = false;
let nowarfyLastTime = { curr: 0, dur: 0 };

function renderElapsedTime() {
    if (!currTimeEl) return;
    const { curr, dur } = nowarfyLastTime;
    currTimeEl.innerText = nowarfyShowRemainingTime && dur ? `-${format(Math.max(0, dur - curr))}` : format(curr);
}

function updateProgress(curr, dur) {
    if (isSeeking) return;
    if (dur) {
        const pct = (curr / dur) * 100;
        progFill.style.width = `${pct}%`;
        progThumb.style.left = `${pct}%`;
        nowarfyLastTime = { curr, dur };
        renderElapsedTime();
        totalTimeEl.innerText = format(dur);
    }
}

if (currTimeEl) {
    currTimeEl.style.cursor = 'pointer';
    currTimeEl.title = 'Clic para ver el tiempo que falta';
    currTimeEl.addEventListener('click', () => {
        nowarfyShowRemainingTime = !nowarfyShowRemainingTime;
        renderElapsedTime();
    });
}

function getDuration() {
    if (currentIndex === -1 || !queue[currentIndex]) return 0;
    const song = queue[currentIndex];
    if (song.type === 'yt' && ytPlayer && ytPlayer.getDuration) return ytPlayer.getDuration();
    if (song.type === 'mp3' || song.type === 'freevideo') return activeAudioEl.duration || 0;
    return 0;
}

function commitSeek(pct) {
    if (nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer) { void sendNowarfyCommand('seekPercent', Math.max(0, Math.min(1, Number(pct))) * 100, true); return; }
    if (currentIndex === -1 || !queue[currentIndex]) return;
    const song = queue[currentIndex];
    if (song.type === 'yt' && ytPlayer) { const d = ytPlayer.getDuration(); if (d) ytPlayer.seekTo(d * pct, true); }
    else if ((song.type === 'mp3' || song.type === 'freevideo') && activeAudioEl.duration) { activeAudioEl.currentTime = activeAudioEl.duration * pct; }
    persistVideoResumeSession(true);
}

function seekBy(deltaSeconds) {
    if (nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer) { void sendNowarfyCommand('seekDelta', Number(deltaSeconds) || 0); return; }
    if (currentIndex === -1 || !queue[currentIndex]) return;
    const song = queue[currentIndex];
    if (song.type === 'yt' && ytPlayer) {
        const t = Math.max(0, ytPlayer.getCurrentTime() + deltaSeconds);
        ytPlayer.seekTo(t, true);
    } else if (song.type === 'mp3' || song.type === 'freevideo') {
        activeAudioEl.currentTime = Math.max(0, Math.min(activeAudioEl.duration || 0, activeAudioEl.currentTime + deltaSeconds));
    }
    persistVideoResumeSession(true);
}

function setupProgressDrag() {
    function pctFromEvent(e) {
        const rect = progressTrack.getBoundingClientRect();
        let x = e.clientX - rect.left;
        x = Math.max(0, Math.min(x, rect.width));
        return rect.width ? x / rect.width : 0;
    }
    function preview(pct) {
        progFill.style.width = `${pct * 100}%`;
        progThumb.style.left = `${pct * 100}%`;
        const dur = getDuration();
        if (dur) currTimeEl.innerText = format(dur * pct);
    }
    let pendingPct = 0;
    function onMove(e) { pendingPct = pctFromEvent(e); preview(pendingPct); }
    function onUp() {
        isSeeking = false;
        progressTrack.classList.remove('dragging');
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        commitSeek(pendingPct);
    }
    progressTrack.addEventListener('pointerdown', (e) => {
        if (currentIndex === -1) return;
        isSeeking = true;
        progressTrack.classList.add('dragging');
        pendingPct = pctFromEvent(e);
        preview(pendingPct);
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
    });
}
