// --- CLAVE única de canción (para no repetir en la cola) ---
function songKey(song) { return `${(song.title || '').toLowerCase().trim()}|${(song.artist || '').toLowerCase().trim()}`; }
function withQid(song) { return { ...song, _qid: ++queueIdCounter }; }

function persistQueueMode() {
    try {
        localStorage.setItem(QUEUE_MODE_STORAGE_KEY, queuePlaybackMode);
        if (queuePlaybackMode === 'prebuilt_playlist' && queuePlaylistContext) {
            localStorage.setItem(QUEUE_PLAYLIST_STORAGE_KEY, JSON.stringify(queuePlaylistContext));
        } else {
            localStorage.removeItem(QUEUE_PLAYLIST_STORAGE_KEY);
        }
    } catch (error) {}
}

function setRadioQueueMode() {
    queuePlaybackMode = 'radio';
    queuePlaylistContext = null;
    persistQueueMode();
}

function isNativeYouTubePlaylistPlayback() {
    return queuePlaybackMode === 'prebuilt_playlist' && !!queuePlaylistContext?.nativePlayback && !!queuePlaylistContext?.playlistId;
}

function syncNativeYouTubePlaylistPosition() {
    if (!isNativeYouTubePlaylistPlayback() || !ytPlayer?.getPlaylistIndex) return false;
    let nativeIndex = -1;
    try { nativeIndex = Number(ytPlayer.getPlaylistIndex()); } catch (error) { return false; }
    if (!Number.isInteger(nativeIndex) || nativeIndex < 0) return false;
    if (nativeIndex >= queue.length && queuePlaylistContext?.nextPageToken) {
        void loadNextPrebuiltPlaylistPage(currentPlayingQid, { nativeOnly: true });
    }
    const nativeSong = queue[nativeIndex];
    if (!nativeSong) return false;
    if (currentPlayingQid !== nativeSong._qid) {
        currentIndex = nativeIndex;
        currentPlayingQid = nativeSong._qid;
        currentSourceIdx = nativeSong.sourceIndex ?? nativeIndex;
        updateNowPlaying(nativeSong);
        updateMediaSession(nativeSong);
        rememberPlay(nativeSong);
        persistQueue();
        renderQueue();
    } else {
        currentIndex = nativeIndex;
    }
    return true;
}

function appendPrebuiltPlaylistTracks(tracks) {
    const playable = (tracks || []).filter(track => track?.url);
    if (!playable.length) return 0;
    const playlistId = isNativeYouTubePlaylistPlayback() ? queuePlaylistContext.playlistId : '';
    const queuedTracks = playable.map(track => withQid(playlistId ? { ...track, youtubePlaylistId: playlistId } : track));
    queue.push(...queuedTracks);
    queuedTracks.forEach(track => queueSeenKeys.add(songKey(track)));
    return queuedTracks.length;
}

function shuffleQueueRange(startIndex, endIndex = queue.length) {
    const safeStart = Math.max(0, Math.min(Number(startIndex) || 0, queue.length));
    const safeEnd = Math.max(safeStart, Math.min(Number(endIndex) || queue.length, queue.length));
    const tail = queue.splice(safeStart, safeEnd - safeStart);
    for (let i = tail.length - 1; i > 0; i -= 1) {
        const randomIndex = Math.floor(Math.random() * (i + 1));
        [tail[i], tail[randomIndex]] = [tail[randomIndex], tail[i]];
    }
    queue.splice(safeStart, 0, ...tail);
}

function shuffleQueueTailFrom(startIndex) {
    shuffleQueueRange(startIndex, queue.length);
}

function syncQueueShuffleMode() {
    if (!shuffleMode || !queue.length) {
        persistQueue();
        renderQueue();
        return;
    }
    const currentQueueIndex = queue.findIndex(item => item._qid === currentPlayingQid);
    if (currentQueueIndex < 0) return;
    if (queuePlaybackMode === 'prebuilt_playlist' && queuePlaylistContext) {
        // La API nativa de YouTube solo conoce el orden original. Desde acá
        // dejamos que la cola propia controle el orden mezclado.
        queuePlaylistContext.nativePlayback = false;
        persistQueueMode();
    }
    shuffleQueueTailFrom(currentQueueIndex + 1);
    persistQueue();
    renderQueue();
}

function finishPrebuiltPlaylistPlayback(message = 'Terminó la playlist') {
    clearAutomaticAdvance();
    isPlaying = false;
    stopSilentLoop();
    persistVideoResumeSession(true);
    updateIcon();
    updatePlaybackState();
    showToast(message, 'fa-circle-check');
}

async function loadNextPrebuiltPlaylistPage(targetQid, options = {}) {
    if (automaticQueueRecoveryInFlight || queuePlaybackMode !== 'prebuilt_playlist') return false;
    const context = queuePlaylistContext;
    const pageToken = String(context?.nextPageToken || '');
    if (!context?.playlistId || !pageToken) return false;
    automaticQueueRecoveryInFlight = true;
    context.nextPageToken = '';
    try {
        const response = await fetch(`/api/search?type=youtube&action=playlistItems&playlistId=${encodeURIComponent(context.playlistId)}&pageToken=${encodeURIComponent(pageToken)}&maxResults=24`);
        const data = await response.json();
        if (!response.ok) throw new Error('playlist_page_unavailable');
        const nextTracks = mapPlaylistVideoItems(data.items, {
            channelId: context.channelId || '', channelTitle: context.artist || '', img: context.img || '',
            collectionId: context.playlistId, collectionTitle: context.title, collectionImg: context.img || ''
        }, queue.length);
        if (!nextTracks.length) throw new Error('playlist_page_empty');
        const pageStartIndex = queue.length;
        appendPrebuiltPlaylistTracks(nextTracks);
        if (shuffleMode && !isNativeYouTubePlaylistPlayback()) {
            shuffleQueueRange(pageStartIndex, queue.length);
        }
        context.nextPageToken = data.nextPageToken || '';
        context.totalResults = Number(data.pageInfo?.totalResults || context.totalResults || queue.length);
        if (activePlaylistCatalog?.playlist?.url === context.playlistId) {
            activePlaylistCatalog.tracks = [...activePlaylistCatalog.tracks, ...nextTracks];
            activePlaylistCatalog.pageInfo = data.pageInfo || activePlaylistCatalog.pageInfo;
            activePlaylistCatalog.nextPageToken = context.nextPageToken;
        }
        void reserveDiscoveredCandidates(nextTracks, { context: 'playlist', queryContext: `playlist:${context.playlistId}` });
        persistQueueMode();
        persistQueue();
        renderQueue();
        if (activePlaylistCatalog?.playlist?.url === context.playlistId) renderOpenedPlaylist();
        if (options.nativeOnly) {
            syncNativeYouTubePlaylistPosition();
            persistQueue();
            renderQueue();
            return true;
        }
        if (currentPlayingQid !== targetQid) return false;
        const targetIndex = queue.findIndex(item => item._qid === targetQid);
        const nextIndex = targetIndex + 1;
        if (nextIndex >= 0 && nextIndex < queue.length) {
            playQueueAt(nextIndex, { deferAutoplay: !!options.deferAutoplay });
            return true;
        }
        finishPrebuiltPlaylistPlayback('La playlist no tiene más videos reproducibles');
        return false;
    } catch (error) {
        context.nextPageToken = '';
        persistQueueMode();
        persistQueue();
        finishPrebuiltPlaylistPlayback('No pudimos cargar la siguiente página de esta playlist');
        return false;
    } finally {
        automaticQueueRecoveryInFlight = false;
    }
}

function advancePrebuiltPlaylist(targetQid, options = {}) {
    if (queuePlaybackMode !== 'prebuilt_playlist' || !targetQid) return false;
    if (isNativeYouTubePlaylistPlayback() && ytPlayer) {
        syncNativeYouTubePlaylistPosition();
        const nativeIndex = queue.findIndex(item => item._qid === currentPlayingQid);
        const playlistIds = typeof ytPlayer.getPlaylist === 'function' ? ytPlayer.getPlaylist() : [];
        if (nativeIndex >= 0 && nativeIndex + 1 < queue.length && ytPlayer.playVideoAt) {
            ytPlayer.playVideoAt(nativeIndex + 1);
            return true;
        }
        if (Number.isInteger(nativeIndex) && nativeIndex >= 0 && nativeIndex + 1 < playlistIds.length && ytPlayer.nextVideo) {
            ytPlayer.nextVideo();
            return true;
        }
        if (queuePlaylistContext?.nextPageToken) {
            void loadNextPrebuiltPlaylistPage(targetQid, { nativeOnly: true });
            return true;
        }
        return false;
    }
    const index = queue.findIndex(item => item._qid === targetQid);
    if (index < 0) return false;
    const nextIndex = index + 1;
    if (nextIndex < queue.length) {
        playQueueAt(nextIndex, { deferAutoplay: !!options.deferAutoplay });
        return true;
    }
    if (queuePlaylistContext?.nextPageToken) {
        void loadNextPrebuiltPlaylistPage(targetQid, { deferAutoplay: !!options.deferAutoplay });
        return true;
    }
    return false;
}

function advanceShuffledPlaylist(targetQid, options = {}) {
    if (queuePlaybackMode !== 'prebuilt_playlist' || !targetQid) return false;
    const index = queue.findIndex(item => item._qid === targetQid);
    if (index < 0) return false;
    const nextIndex = index + 1;
    if (nextIndex < queue.length) {
        playQueueAt(nextIndex, { deferAutoplay: !!options.deferAutoplay });
        return true;
    }
    if (queuePlaylistContext?.nextPageToken) {
        void loadNextPrebuiltPlaylistPage(targetQid, { deferAutoplay: !!options.deferAutoplay });
        return true;
    }
    return false;
}

function startFreshRadioSession(song, sourceIdx = 0, options = {}) {
    if (!song?.url) return false;
    setRadioQueueMode();
    queuePlaylistContext = null;
    hiddenPlayingQid = null;
    queueRound = 0;
    const q = withQid(song);
    queue = [q];
    queueSeenKeys = new Set([songKey(q)]);
    currentIndex = 0;
    currentPlayingQid = q._qid;
    currentSourceIdx = sourceIdx ?? null;
    persistQueueMode();
    persistQueue();
    renderQueue();
    // manual=true solo cuando la persona pidió esa pista a mano: un artista
    // bloqueado elegido a mano suena igual; en automático se saltea.
    playQueueAt(0, { sourceIdx, focusVideo: true, manual: !!options.manual });
    void reserveDiscoveredCandidates([song], { context: 'radio', seed: song, queryContext: 'manual-restart' });
    if (continuousPlayback) void growQueueIfNeeded(true);
    return true;
}

async function selectSong(song, sourceIdx) {
    // Si estamos en modo control remoto (no somos el reproductor), enviar comando
    // al dispositivo activo. Con "Sonar también acá" este equipo también suena
    // como espejo, así que reproduce local y además manda la orden.
    const mirroringHere = typeof nowarfyMirrorEnabled !== 'undefined' && nowarfyMirrorEnabled;
    if (nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer) {
        await sendRemotePlaySongCommand(song, 0);
        if (!mirroringHere) return;
    }

    if (queue.length > 0 || currentPlayingQid != null) {
        startFreshRadioSession(song, sourceIdx, { manual: true });
        return;
    }
    
    const infinite = await askInfinitePlayback(song);
    setContinuousMode(infinite);
    startFreshRadioSession(song, sourceIdx, { manual: true });
}

// Pregunta al elegir una pista: solo esa, o reproducción infinita (agrega más canciones).
function askInfinitePlayback(song) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'play-mode-overlay';
        overlay.innerHTML = `<div class="play-mode-dialog" role="dialog" aria-modal="true" aria-label="Modo de reproducción">
            <p class="play-mode-title">${escapeHtml(song?.title || 'Esta pista')}</p>
            <p class="play-mode-question">¿Reproducir solo esta o seguir con reproducción infinita?</p>
            <div class="play-mode-actions">
                <button type="button" data-mode="single">Solo esta</button>
                <button type="button" data-mode="infinite" class="primary">Reproducción infinita</button>
            </div>
        </div>`;
        const finish = (value) => {
            document.removeEventListener('keydown', onKey);
            overlay.remove();
            resolve(value);
        };
        const onKey = (event) => { if (event.key === 'Escape') finish(false); };
        overlay.addEventListener('click', (event) => {
            const button = event.target.closest('button[data-mode]');
            if (button) finish(button.dataset.mode === 'infinite');
            else if (event.target === overlay) finish(false);
        });
        document.addEventListener('keydown', onKey);
        document.body.appendChild(overlay);
        overlay.querySelector('button[data-mode="infinite"]')?.focus();
    });
}

function setContinuousMode(on) {
    continuousPlayback = !!on;
    localStorage.setItem(CONTINUOUS_PLAYBACK_STORAGE_KEY, String(continuousPlayback));
    if (!continuousPlayback) {
        clearAutomaticAdvance();
        cancelDirectCrossfade();
    }
    renderContinuousPlaybackControls();
}

// Entradas de `queue` que se muestran en la lista (con su índice real), sin la pista
// que sigue sonando después de vaciar la Playlist.
function queueVisibleEntries() {
    const entries = [];
    queue.forEach((song, index) => {
        if (hiddenPlayingQid != null && song._qid === hiddenPlayingQid) return;
        entries.push({ song, index });
    });
    return entries;
}

// Quita de `queue` la pista oculta cuando ya no es la que suena.
function dropHiddenPlayingEntry() {
    if (hiddenPlayingQid == null) return;
    const qid = hiddenPlayingQid;
    hiddenPlayingQid = null;
    if (!queue.some(s => s._qid === qid)) return;
    queue = queue.filter(s => s._qid !== qid);
    queueSeenKeys = new Set(queue.map(songKey));
}

function normalizeHiddenPlayingEntry() {
    if (hiddenPlayingQid != null && hiddenPlayingQid !== currentPlayingQid) dropHiddenPlayingEntry();
}

async function resumeSongFromWelcome(song, sourceIdx = 0) {
    // Si estamos en modo control remoto, enviar al reproductor (y sonar acá
    // solo si está activado el espejo "Sonar también acá").
    const mirroringHere = typeof nowarfyMirrorEnabled !== 'undefined' && nowarfyMirrorEnabled;
    if (nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer) {
        await sendRemotePlaySongCommand(song, sourceIdx);
        if (!mirroringHere) return;
    }
    
    setRadioQueueMode();
    const resume = readVideoResumeSession();
    const matches = resume && String(resume.resourceId) === String(song?.url) && (!resume.type || resume.type === song?.type);
    if (!matches) { selectSong(song, sourceIdx); return; }
    const existingIndex = queue.findIndex(item => String(item.url) === String(song.url) && item.type === song.type);
    if (existingIndex >= 0) {
        playQueueAt(existingIndex, { sourceIdx, resumeSession: { ...resume, wasPlaying: true }, restoreMinimized: !!resume.minimized, focusVideo: !resume.minimized });
        return;
    }
    const q = withQid(song);
    queue = [q];
    queueSeenKeys = new Set([songKey(q)]);
    queueRound = 0;
    persistQueue();
    renderQueue();
    playQueueAt(0, { sourceIdx, resumeSession: { ...resume, wasPlaying: true }, restoreMinimized: !!resume.minimized });
    void reserveDiscoveredCandidates([song], { context: 'radio', seed: song });
    growQueueIfNeeded(true);
}

async function addToQueue(song) {
    // Si este equipo es solo control, la canción tiene que entrar a la cola
    // del reproductor activo: no se agrega localmente en silencio.
    if (nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer) {
        await sendRemoteAddToQueueCommand(song);
        return;
    }
    const k = songKey(song);
    // La pista oculta tras "Vaciar" no figura en la lista, así que no cuenta como repetida.
    const onlyHiddenCopy = hiddenPlayingQid != null && queue.every(s => songKey(s) !== k || s._qid === hiddenPlayingQid);
    if (queueSeenKeys.has(k) && !onlyHiddenCopy) { showToast('Ya está en la Playlist', 'fa-circle-info'); return; }

    
    const q = withQid(song);
    queueSeenKeys.add(k);
    queue.push(q);
    void reserveDiscoveredCandidates([song], { context: 'queue', seed: song, queryContext: 'queue' });
    persistQueue();
    renderQueue();
    showToast('Añadido a la cola', 'fa-list');
    // Un control no reproduce localmente: solo deja la canción en la cola compartida.
    const controllingRemotely = !!(nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer);
    if (currentPlayingQid == null && !controllingRemotely) playQueueAt(queue.length - 1, { manual: true });
}

async function sendRemoteAddToQueueCommand(song) {
    // Enviar canción para agregar a la cola del reproductor
    const commandId = `${nowarfyRemoteDeviceId || 'device'}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const command = { type: 'addToQueue', song: { ...song, _qid: `remote-${Date.now()}` }, commandId };
    
    // Optimistic update: mostrar que se está enviando
    showToast(`Agregando "${song.title}" a la cola del reproductor...`, 'fa-list');
    
    // Enviar por BroadcastChannel primero
    if (nowarfyBroadcastChannelReady && nowarfyBroadcastChannel) {
        try { nowarfyBroadcastChannel.postMessage({ type: 'remote-command', senderDeviceId: nowarfyRemoteDeviceId, commandId, command }); } catch (_) {}
    }
    
    // Enviar por Supabase Realtime
    if (nowarfyRemoteBroadcastReady && nowarfyRemoteChannel) {
        try { await nowarfyRemoteChannel.send({ type: 'broadcast', event: 'remote-command', payload: { commandId, senderDeviceId: nowarfyRemoteDeviceId, command } }); } catch (_) {}
    }
    
    // Fallback a base de datos
    await nowarfySupabase.from('youtoo_remote_commands').insert({ session_id: nowarfyRemoteSession.id, user_id: nowarfyAuthUser.id, device_id: nowarfyRemoteDeviceId, command });
}

async function sendRemotePlaySongCommand(song, startIndex = 0) {
    // Enviar comando para reproducir una canción específica en el reproductor
    const commandId = `${nowarfyRemoteDeviceId || 'device'}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const command = { type: 'playSong', song: { ...song, _qid: `remote-${Date.now()}` }, startIndex, commandId };
    
    // Optimistic update: mostrar que se está enviando
    showToast(`Reproduciendo "${song.title}" en el reproductor...`, 'fa-play');
    
    // Enviar por BroadcastChannel primero para respuesta instantánea
    if (nowarfyBroadcastChannelReady && nowarfyBroadcastChannel) {
        try { nowarfyBroadcastChannel.postMessage({ type: 'remote-command', senderDeviceId: nowarfyRemoteDeviceId, commandId, command }); } catch (_) {}
    }
    
    // Enviar por Supabase Realtime
    if (nowarfyRemoteBroadcastReady && nowarfyRemoteChannel) {
        try { await nowarfyRemoteChannel.send({ type: 'broadcast', event: 'remote-command', payload: { commandId, senderDeviceId: nowarfyRemoteDeviceId, command } }); } catch (_) {}
    }
    
    // Fallback a base de datos
    await nowarfySupabase.from('youtoo_remote_commands').insert({ session_id: nowarfyRemoteSession.id, user_id: nowarfyAuthUser.id, device_id: nowarfyRemoteDeviceId, command });
}

function getCurrentContentLink(song) {
    if (!song?.url) return '';
    if (song.type === 'yt') {
        return song.isPlaylist
            ? `https://www.youtube.com/playlist?list=${encodeURIComponent(song.url)}`
            : `https://www.youtube.com/watch?v=${encodeURIComponent(song.url)}`;
    }
    return song.sourceUrl || song.url;
}

function currentQueueSong() {
    // En un control, la pista mostrada es la que llega del reproductor principal.
    // Con "Sonar también acá" activo este equipo carga audio de verdad, así que
    // manda la cola local: las guardas de carga comparan `_qid` contra ella y el
    // shadow (que no siempre trae ese id) las haría fallar.
    const mirroringHere = typeof nowarfyMirrorEnabled !== 'undefined' && nowarfyMirrorEnabled;
    if (!mirroringHere && nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer && nowarfyRemoteShadowSong) return nowarfyRemoteShadowSong;
    return currentIndex >= 0 ? queue[currentIndex] || nowarfyRemoteShadowSong : nowarfyRemoteShadowSong;
}

function updateCurrentActionControls(song) {
    const hasLink = !!getCurrentContentLink(song);
    const canDownload = !!(song?.type === 'mp3' && song?.url && song?.license);
    document.getElementById('shareWhatsappBtn').disabled = !hasLink;
    document.getElementById('copyCurrentLinkBtn').disabled = !hasLink;
    const download = document.getElementById('downloadCurrentBtn');
    download.hidden = !canDownload;
    download.disabled = !canDownload;
    if (canDownload) download.title = `Descargar audio directo · ${song.license}${song.licenseVersion ? ` ${song.licenseVersion}` : ''}`;
}

function openCurrentArtist() {
    const song = currentQueueSong();
    if (!song?.artist) { showToast('No hay un artista disponible para abrir', 'fa-user-music'); return; }
    if (song.channelId) browseChannel(song.channelId, song.channelTitle || song.artist);
    else performSmartSearch(song.artist);
}

function openCurrentCollection() {
    const song = currentQueueSong();
    if (!song) { showToast('Elegí una pista primero', 'fa-compact-disc'); return; }
    if (song.collectionId) {
        openPlaylist({ url: song.collectionId, title: song.collectionTitle || 'Lista de reproducción', img: song.collectionImg || song.img || '', channelId: song.channelId || '', artist: song.channelTitle || song.artist || '' });
        return;
    }
    if (song.isPlaylist) { openPlaylist(song); return; }
    showToast('Este contenido no pertenece a una lista o álbum navegable', 'fa-compact-disc');
}

function updateNowPlaying(song) {
    setAmbientArtwork(song, true);
    const title = document.getElementById('currTitle');
    const artist = document.getElementById('currArtist');
    const cover = document.getElementById('playerCover');
    title.textContent = song.title || 'Selecciona una canción';
    artist.textContent = song.artist || '...';
    const img = document.getElementById('currentImg');
    if (song.img) { img.src = song.img; img.style.display = 'block'; cover.classList.add('has-art'); }
    else { img.src = ''; img.style.display = 'none'; cover.classList.remove('has-art'); }
    const collectionAvailable = !!(song.collectionId || song.isPlaylist);
    const artistAvailable = !!(song.channelId || song.artist);
    title.classList.toggle('is-link', collectionAvailable);
    artist.classList.toggle('is-link', artistAvailable);
    title.disabled = !collectionAvailable;
    artist.disabled = !artistAvailable;
    updateCurrentActionControls(song);
    updateFavButton(song);
    if (typeof updateBlockedArtistButton === 'function') updateBlockedArtistButton(song);
}

async function copyTextToClipboard(text) {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
    const input = document.createElement('textarea');
    input.value = text;
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    input.remove();
}

function copyCurrentLink() {
    const song = currentQueueSong();
    const link = getCurrentContentLink(song);
    if (!link) { showToast('No hay un enlace disponible todavía', 'fa-link'); return; }
    copyTextToClipboard(link).then(() => showToast('Enlace copiado', 'fa-link')).catch(() => showToast('No pudimos copiar el enlace', 'fa-triangle-exclamation'));
}

function shareCurrentToWhatsApp() {
    const song = currentQueueSong();
    const link = getCurrentContentLink(song);
    if (!link) { showToast('No hay un enlace disponible todavía', 'fa-whatsapp'); return; }
    const label = `${song.title || 'Contenido'}${song.artist ? ` · ${song.artist}` : ''}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(`${label}\n${link}`)}`, '_blank', 'noopener,noreferrer');
}

function downloadCurrentTrack() {
    const song = currentQueueSong();
    if (!(song?.type === 'mp3' && song?.url && song?.license)) {
        showToast('La descarga solo está disponible para audio directo con licencia', 'fa-download');
        return;
    }
    const anchor = document.createElement('a');
    anchor.href = song.url;
    const extension = String(song.filetype || 'mp3').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
    anchor.download = `${String(song.title || 'nowarfy-audio').replace(/[^a-z0-9áéíóúüñ _.-]/gi, '').trim() || 'nowarfy-audio'}.${extension}`;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    showToast(`Descarga iniciada · ${song.license}`, 'fa-download');
}

async function ensureInitialRadioQueue() {
    if (queue.length > 0) {
        if (currentPlayingQid == null) {
            currentIndex = 0;
            currentPlayingQid = queue[0]._qid;
            updateNowPlaying(queue[0]);
        }
        renderQueue();
        return;
    }
    const catalogCandidates = uniqueMediaByUrl([
        ...homeMusicVideos,
        ...homeMusic,
        ...homeVideos,
        ...homeRecommended,
        ...EMERGENCY_VIDEO_CATALOG
    ], 120).filter(song => song?.url && isRadioMusicTrack(song) && !(typeof isSongArtistBlocked === 'function' && isSongArtistBlocked(song)));
    if (!catalogCandidates.length) return;
    const initialSongs = [];
    const initialKeys = new Set();
    for (const song of catalogCandidates) {
        const key = songKey(song);
        if (initialKeys.has(key)) continue;
        initialKeys.add(key);
        initialSongs.push(withQid(song));
        if (initialSongs.length >= QUEUE_BATCH) break;
    }
    queue = initialSongs;
    queueSeenKeys = new Set(queue.map(songKey));
    queueRound = 0;
    currentIndex = 0;
    currentPlayingQid = queue[0]._qid;
    currentSourceIdx = queue[0].sourceIndex ?? null;
    updateNowPlaying(queue[0]);
    persistQueue();
    renderQueue();
}

function nextQueueIndex() {
    if (!queue.length) return -1;
    const idx = queue.findIndex(item => item._qid === currentPlayingQid);
    if (typeof isSongArtistBlocked === 'function') {
        const start = idx >= 0 ? idx + 1 : 0;
        const playable = queue.findIndex((item, itemIndex) => itemIndex >= start && !isSongArtistBlocked(item));
        if (playable >= 0) return playable;
    }
    return idx >= 0 ? (idx + 1) % queue.length : 0;
}

function getStandbyAudioEl() { return activeAudioEl === audioEl ? nextAudioEl : audioEl; }

// El visualizador requiere CORS para analizar medios directos; el iframe de YouTube
// no expone su señal. Un medio ya ruteado no debe cambiarse a otra pista vía crossfade.
function nowarfyVisualizationRouted(media) {
    return !!media && typeof window.nowarfyAudioViz?.isRouted === 'function' && window.nowarfyAudioViz.isRouted(media);
}
function nowarfyVisualizationBlocksCrossfade() {
    return nowarfyVisualizationRouted(audioEl) || nowarfyVisualizationRouted(nextAudioEl) || nowarfyVisualizationRouted(freeVideoEl);
}
function nowarfyPrepareDirectMedia(media, url) {
    if (typeof window.nowarfyAudioViz?.prepareMediaLoad !== 'function') return media;
    try {
        return window.nowarfyAudioViz.prepareMediaLoad(media, url) || media;
    } catch (error) {
        console.warn('[Nowarfy] Visualizador: no se pudo preparar el medio:', error);
        return media;
    }
}

function prepareNextDirectAudio() {
    if (nowarfyVisualizationBlocksCrossfade()) return;
    const nextIndex = nextQueueIndex();
    const next = queue[nextIndex];
    if (nextIndex === currentIndex || !next || next.type !== 'mp3' || !next.url) return;
    const standby = getStandbyAudioEl();
    if (standby.dataset.queueId === String(next._qid)) return;
    standby.pause();
    standby.src = next.url;
    standby.dataset.queueId = String(next._qid);
    standby.load();
}

function applyResumeSessionToMedia(media, song, resumeSession) {
    if (!media || !song || !resumeSession || String(resumeSession.resourceId) !== String(song.url)) return;
    const position = Math.max(0, Number(resumeSession.position) || 0);
    const apply = () => {
        if (currentQueueSong()?.url !== song.url || media !== activeAudioEl) return;
        const duration = Number(media.duration);
        media.currentTime = duration > 0 ? Math.min(position, Math.max(0, duration - 0.25)) : position;
    };
    if (media.readyState >= 1) apply();
    else media.addEventListener('loadedmetadata', apply, { once: true });
}
function bindDirectAudioEvents(audio) {
    audio.ontimeupdate = () => {
        if (audio !== activeAudioEl) return;
        updateProgress(audio.currentTime, audio.duration);
        updateMediaPosition(audio.duration, audio.currentTime);
        const current = queue[currentIndex];
        const next = queue[nextQueueIndex()];
        const remaining = Number(audio.duration) - Number(audio.currentTime);
        if (!crossfadeInProgress && current?.type === 'mp3' && next?.type === 'mp3' && Number.isFinite(remaining) && remaining > 0 && remaining <= CROSSFADE_SECONDS) beginDirectAudioCrossfade();
    };
    audio.onended = () => {
        if (audio === activeAudioEl && !crossfadeInProgress) {
            clearVideoResumeSession();
            isPlaying = false;
            updateIcon();
            updatePlaybackState();
            queueAutomaticAdvance('direct-ended');
        }
    };
    audio.onpause = () => {
        if (mediaTransitionInProgress || audio !== activeAudioEl || audio.ended || crossfadeInProgress || String(audio.dataset.queueId || '') !== String(currentPlayingQid || '')) return;
        if ((document.visibilityState === 'hidden' || (typeof document.hasFocus === 'function' && !document.hasFocus())) && !NOWARFY_AUDIO_PRIORITY_MODE && !playbackStoppedByUser && !externalAudioFocusInterrupted && isPlaying) {
            schedulePossibleExternalAudioYield('direct-audio-paused');
            return;
        }
        if (NOWARFY_AUDIO_PRIORITY_MODE && !playbackStoppedByUser && !audio.ended) {
            isPlaying = true;
            startSilentLoop();
            const playAttempt = audio.play?.();
            if (playAttempt?.catch) playAttempt.catch(() => {});
            updateIcon();
            updatePlaybackState();
            return;
        }
        isPlaying = false;
        persistVideoResumeSession(true);
        updateIcon();
        updatePlaybackState();
        if (nowarfyRemoteIsPlayer) void publishNowarfyRemoteState();
    };
    audio.onwaiting = () => { if (audio === activeAudioEl) setTrackLoading(true, currentSourceIdx); };
    audio.onplaying = () => {
        if (audio !== activeAudioEl) return;
        if (externalAudioFocusInterrupted) { audio.pause(); return; }
        playbackStoppedByUser = false;
        isPlaying = true;
        updateIcon();
        updatePlaybackState();
        setTrackLoading(false);
        if (!progressInterval) startProgress(audio);
        prepareNextDirectAudio();
        if (nowarfyRemoteIsPlayer) void publishNowarfyRemoteState();
    };
    audio.onerror = () => {
        if (audio !== activeAudioEl) return;
        setTrackLoading(false);
        const mediaCodes = { 1: 'carga cancelada', 2: 'error de red o enlace vencido', 3: 'el archivo no se pudo decodificar', 4: 'formato o enlace no válido' };
        const code = audio.error?.code;
        const kind = String(audio.src || '').startsWith('blob:') ? 'archivo local' : 'enlace de la nube';
        console.error('Error de reproducción:', kind, audio.error);
        showToast(`No se pudo reproducir (${kind}): ${mediaCodes[code] || audio.error?.message || 'error desconocido'}${code ? ' [' + code + ']' : ''}`, 'fa-triangle-exclamation');
        queueAutomaticAdvance('direct-error');
    };
}

function cancelDirectCrossfade() {
    if (!crossfadeInProgress) return;
    clearInterval(crossfadeTimer);
    const standby = getStandbyAudioEl();
    standby.pause();
    standby.currentTime = 0;
    standby.dataset.queueId = '';
    activeAudioEl.volume = parseFloat(document.getElementById('volumeSlider').value) || 0;
    crossfadeInProgress = false;
}

function finishDirectCrossfade(nextIndex, outgoing, incoming) {
    clearInterval(crossfadeTimer);
    outgoing.pause();
    outgoing.currentTime = 0;
    outgoing.dataset.queueId = '';
    activeAudioEl = incoming;
    crossfadeInProgress = false;
    currentIndex = nextIndex;
    const song = queue[nextIndex];
    currentPlayingQid = song._qid;
    currentSourceIdx = null;
    updateNowPlaying(song);
    rememberPlay(song);
    updateMediaSession(song);
    persistQueue();
    renderQueue();
    startProgress(incoming);
    prepareNextDirectAudio();
}

function beginDirectAudioCrossfade() {
    if (nowarfyVisualizationBlocksCrossfade()) return;
    if (!continuousPlayback || crossfadeInProgress) return;
    const nextIndex = nextQueueIndex();
    const next = queue[nextIndex];
    if (nextIndex === currentIndex || !next || next.type !== 'mp3' || !next.url) return;
    const outgoing = activeAudioEl;
    const incoming = getStandbyAudioEl();
    crossfadeInProgress = true;
    incoming.pause();
    incoming.src = next.url;
    incoming.currentTime = 0;
    incoming.dataset.queueId = String(next._qid);
    incoming.volume = 0;
    bindDirectAudioEvents(incoming);
    incoming.play().then(() => {
        const startedAt = performance.now();
        const tick = () => {
            const progress = Math.min(1, (performance.now() - startedAt) / (CROSSFADE_SECONDS * 1000));
            const baseVolume = parseFloat(document.getElementById('volumeSlider').value) || 0;
            outgoing.volume = baseVolume * (1 - progress);
            incoming.volume = baseVolume * progress;
            if (progress >= 1) finishDirectCrossfade(nextIndex, outgoing, incoming);
        };
        tick();
        crossfadeTimer = setInterval(tick, 50);
    }).catch(() => { crossfadeInProgress = false; queueAutomaticAdvance('crossfade-error'); });
}

function playQueueAt(idx, options = {}) {
    if (idx < 0 || idx >= queue.length) return;
    options = options || {};
    // Guarda final: un equipo control (sin espejo) nunca suena local. Toda
    // orden de reproducción —buscador, playlist, DJ, retro, cola— sale hacia
    // el reproductor activo. El espejo explícito pasa con __mirrorPlayback.
    if (!options.__mirrorPlayback && typeof nowarfyShouldDelegatePlayback === 'function' && nowarfyShouldDelegatePlayback()) {
        const target = queue[idx];
        if (target && typeof sendRemotePlaySongCommand === 'function') void sendRemotePlaySongCommand(target, options.sourceIdx ?? 0);
        return;
    }
    // Salteo de artistas bloqueados: aplica al avance automático (fin de pista,
    // siguiente, radio, DJ, playlist). La elección manual a mano no se toca.
    if (!options.manual && typeof isSongArtistBlocked === 'function' && isSongArtistBlocked(queue[idx])) {
        const playableIndex = queue.findIndex((item, itemIndex) => itemIndex > idx && !isSongArtistBlocked(item));
        if (playableIndex >= 0) {
            idx = playableIndex;
        } else if (queuePlaybackMode === 'prebuilt_playlist') {
            if (queuePlaylistContext?.nextPageToken) {
                void loadNextPrebuiltPlaylistPage(currentPlayingQid, { deferAutoplay: !!options.deferAutoplay });
            } else {
                finishPrebuiltPlaylistPlayback('El resto de la playlist es de artistas bloqueados');
            }
            return;
        } else {
            const fromQid = currentPlayingQid;
            void (async () => {
                try { await growQueueIfNeeded(true); } catch (_) {}
                if (playbackStoppedByUser || currentPlayingQid !== fromQid) return;
                const currentIdx = queue.findIndex(item => item._qid === fromQid);
                const afterCurrent = queue.findIndex((item, itemIndex) => itemIndex > currentIdx && !isSongArtistBlocked(item));
                if (afterCurrent >= 0) { playQueueAt(afterCurrent, options); return; }
                const firstPlayable = queue.findIndex(item => !isSongArtistBlocked(item) && item._qid !== fromQid);
                if (firstPlayable >= 0) playQueueAt(firstPlayable, options);
                else showToast('Todo lo que sigue en la cola es de artistas bloqueados', 'fa-ban');
            })();
            return;
        }
    }
    if (typeof retroReturnPending !== 'undefined' && retroReturnPending) {
        retroReturnPending = false;
        if (document.body.classList.contains('mode-classic')) {
            document.getElementById('retroStudio')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }
    clearAutomaticAdvance();
    playbackStoppedByUser = false;
    const previousSong = currentQueueSong();
    if (hiddenPlayingQid != null && queue[idx]._qid !== hiddenPlayingQid) {
        // La pista que quedó oculta tras "Vaciar" ya no suena: se descarta del todo.
        const target = queue[idx];
        dropHiddenPlayingEntry();
        idx = queue.indexOf(target);
    }
    currentIndex = idx;
    const song = queue[idx];
    // Pista que todavía se sube: queda en espera y suena cuando llega a la nube.
    if (song?.local && !song.storagePath && song.url && !nowarfyLiveLocalUrls.has(song.url)) {
        // La página se recargó durante la subida: el archivo ya no está y la subida se perdió.
        queue = queue.filter(s => s._qid !== song._qid);
        persistQueue();
        renderQueue();
        showToast('La subida se interrumpió; volvé a cargar el archivo', 'fa-triangle-exclamation');
        return;
    }
    if (song?.local && !song.storagePath && !nowarfyLiveLocalUrls.has(song.url)) {
        nowarfyAwaitingUploadKey = songKey(song);
        setTrackLoading(true);
        showToast('Se está subiendo a la nube; suena cuando termine', 'fa-cloud-arrow-up');
        return;
    }
    // Pista subida que no es de este dispositivo: se reproduce desde la nube con un enlace temporal.
    if (song?.local && song.storagePath && !nowarfyLiveLocalUrls.has(song.url) && !(song.urlExpiresAt > Date.now())) {
        setTrackLoading(true);
        void resolveStoredSongUrl(song).then(ok => {
            if (!ok) { setTrackLoading(false); return; }
            if (currentQueueSong()?._qid === song._qid) playQueueAt(queue.indexOf(song), options);
        });
        return;
    }
    const reuseYouTubePlayer = previousSong?.type === 'yt' && song?.type === 'yt' && ytPlayer?.loadVideoById && !options.forceNewYouTubePlayer;
    const resumeSession = ['yt', 'mp3', 'freevideo'].includes(song.type) && options.resumeSession && String(options.resumeSession.resourceId) === String(song.url) && (!options.resumeSession.type || options.resumeSession.type === song.type)
        ? options.resumeSession
        : null;
    currentPlayingQid = song._qid;
    currentSourceIdx = options.sourceIdx ?? null;
    resetLyricsPanel();
    ytPlayCommandAt = 0;
    pendingVideoResumeSession = resumeSession;
    restoreVideoMinimizedAfterReady = !!(resumeSession && song.type === 'yt' && options.restoreMinimized);
    if (!resumeSession) clearVideoResumeSession();
    updateNowPlaying(song);
    void loadVerifiedLyrics(song);
    rememberPlay(song);
    void reserveMarkUsed(song);
    mediaTransitionInProgress = true;
    stopAll({ preserveYouTubePlayer: reuseYouTubePlayer });
    mediaTransitionInProgress = false;
    updateMediaSession(song);
    setTrackLoading(true, currentSourceIdx);
    persistQueue();
    renderQueue();

    if (song.type === 'yt') {
        const deferYTAutoplay = !!options.deferAutoplay || externalAudioFocusInterrupted;
        if (!deferYTAutoplay && resumeSession?.wasPlaying !== false) startSilentLoop();
        freeVideoEl.pause();
        freeVideoEl.removeAttribute('src');
        freeVideoEl.hidden = true;
        showVideoStage(song, { focus: !!options.focusVideo });
        if (reuseYouTubePlayer) {
            ytPlaybackIntent = !deferYTAutoplay && resumeSession?.wasPlaying !== false;
            const startSeconds = resumeSession && Number(resumeSession.position) > 0 ? Number(resumeSession.position) : 0;
            try {
                const keepNativePlaylist = isNativeYouTubePlaylistPlayback()
                    && typeof ytPlayer.playVideoAt === 'function'
                    && String(queuePlaylistContext?.playlistId || '') === String(song.youtubePlaylistId || queuePlaylistContext?.playlistId || '');
                if (keepNativePlaylist) {
                    if (ytPlaybackIntent) ytPlayer.playVideoAt(idx);
                    else if (typeof ytPlayer.cueVideoById === 'function') ytPlayer.cueVideoById({ videoId: song.url, startSeconds });
                } else if (ytPlaybackIntent) ytPlayer.loadVideoById({ videoId: song.url, startSeconds });
                else ytPlayer.cueVideoById({ videoId: song.url, startSeconds });
                if (ytPlaybackIntent) {
                    startSilentLoop();
                    requestYouTubePlayback('reused-iframe');
                    armYouTubeStartupWatchdog(song.url);
                }
            } catch (error) {
                stopAll();
                initYTPlayer(song.url, song.isPlaylist, resumeSession, deferYTAutoplay);
            }
        } else if (ytApiReady && window.YT && window.YT.Player) {
            const nativePlaylistId = options.playlistId || (isNativeYouTubePlaylistPlayback() && queuePlaylistContext?.playlistId);
            initYTPlayer(nativePlaylistId || song.url, !!nativePlaylistId || song.isPlaylist, resumeSession, deferYTAutoplay);
        } else {
            pendingYTRequest = { resourceId: song.url, isPlaylist: song.isPlaylist, resumeSession, deferAutoplay: deferYTAutoplay };
            loadYouTubeAPI();
        }
    } else if (song.type === 'freevideo') {
        document.getElementById('yt-player-container').innerHTML = '';
        showVideoStage(song, { focus: !!options.focusVideo });
        freeVideoEl.hidden = false;
        activeAudioEl = freeVideoEl;
        applyVolume(parseFloat(document.getElementById('volumeSlider').value));
        const shouldAutoplayFreeVideo = !options.deferAutoplay && !externalAudioFocusInterrupted && resumeSession?.wasPlaying !== false;
        const startFreeVideo = (media) => {
            if (currentQueueSong()?._qid !== song._qid) return;
            activeAudioEl = media;
            media.src = song.url;
            media.dataset.queueId = String(song._qid);
            bindDirectAudioEvents(media);
            media.onloadedmetadata = () => {
                applyResumeSessionToMedia(media, song, resumeSession);
                if (media === activeAudioEl && currentQueueSong()?.type === 'freevideo') renderVideoStageDetails({ ...song, duration: media.duration || song.duration });
            };
            media.load();
            if (shouldAutoplayFreeVideo) media.play().catch(e => {
                if (nowarfyHandleAutoplayBlocked?.(e)) return;
                setTrackLoading(false);
                showToast('No se pudo reproducir este video libre', 'fa-triangle-exclamation');
            });
            else setTrackLoading(false);
        };
        const preparedFreeVideo = nowarfyPrepareDirectMedia(freeVideoEl, song.url);
        if (preparedFreeVideo && typeof preparedFreeVideo.then === 'function') preparedFreeVideo.then(startFreeVideo).catch(() => startFreeVideo(freeVideoEl));
        else startFreeVideo(preparedFreeVideo);
    } else {
        hideVideoStage(false);
        activeAudioEl = audioEl;
        nextAudioEl.pause();
        nextAudioEl.currentTime = 0;
        nextAudioEl.dataset.queueId = '';
        applyVolume(parseFloat(document.getElementById('volumeSlider').value));
        const shouldAutoplayAudio = !options.deferAutoplay && !externalAudioFocusInterrupted && resumeSession?.wasPlaying !== false;
        const startDirectAudio = (media) => {
            if (currentQueueSong()?._qid !== song._qid) {
                if (song.local) showToast('Diagnóstico: la pista cambió antes de empezar (cola reemplazada)', 'fa-circle-info');
                return;
            }
            activeAudioEl = media;
            media.src = song.url;
            media.dataset.queueId = String(song._qid);
            bindDirectAudioEvents(media);
            media.onloadedmetadata = () => applyResumeSessionToMedia(media, song, resumeSession);
            if (song.local && shouldAutoplayAudio) {
                const watchedQid = song._qid;
                window.setTimeout(() => {
                    if (currentPlayingQid !== watchedQid || !(media.paused || media.currentTime === 0)) return;
                    const kind = String(media.src || '').startsWith('blob:') ? 'local' : 'nube';
                    showToast(`Diagnóstico (${kind}): sin sonido tras 4 s · readyState ${media.readyState} · networkState ${media.networkState} · pausado ${media.paused} · t=${media.currentTime.toFixed(1)}`, 'fa-circle-info');
                    console.warn('Diagnóstico de reproducción', { src: media.src, readyState: media.readyState, networkState: media.networkState, paused: media.paused, error: media.error, crossOrigin: media.crossOrigin, volume: media.volume, muted: media.muted });
                }, 4000);
            }
            if (shouldAutoplayAudio) media.play().catch(e => {
                if (nowarfyHandleAutoplayBlocked?.(e)) return;
                setTrackLoading(false);
                console.error('play() rechazado:', e);
                showToast(`No se pudo reproducir esta pista: ${e?.name || 'error'}${e?.message ? ' · ' + e.message : ''}`, 'fa-triangle-exclamation');
            });
            else setTrackLoading(false);
        };
        const preparedDirect = nowarfyPrepareDirectMedia(audioEl, song.url);
        if (preparedDirect && typeof preparedDirect.then === 'function') preparedDirect.then(startDirectAudio).catch(() => startDirectAudio(audioEl));
        else startDirectAudio(preparedDirect);
    }
}

function getRadioStyle(seedSong) {
    const explicit = String(seedSong?.genre || '').trim().toLowerCase();
    if (explicit && explicit !== 'unknown') return explicit;
    const historySeed = typeof getTasteSeed === 'function' ? getTasteSeed() : '';
    return String(currentMood || historySeed || seedSong?.artist || seedSong?.title || 'music').trim().toLowerCase();
}

async function fetchSameArtistTracks(seedSong, count) {
    if (!seedSong || seedSong.type !== 'yt' || !seedSong.artist) return [];
    const style = getRadioStyle(seedSong);
    let raw = [];
    if (seedSong.channelId) {
        raw = await fetchYouTubeSearch(seedSong.artist, 'video', { channelId: seedSong.channelId, maxResults: Math.min(count, 20), reserveContext: 'radio', seed: seedSong });
    }
    if (raw.length < count) {
        const extra = await fetchYouTubeSearch(`${seedSong.artist} ${style} official music`, 'video', { maxResults: count, reserveContext: 'radio', seed: seedSong });
        const artistLower = seedSong.artist.toLowerCase();
        const filtered = extra.filter(s => (s.artist || '').toLowerCase().includes(artistLower) || artistLower.includes((s.artist || '').toLowerCase()));
        raw = raw.concat(filtered);
    }
    return raw.slice(0, count);
}

async function fetchRelatedMusicTracks(count, style = 'music', seedSong = null) {
    return fetchYouTubeSearch(`${style} music`, 'video', { maxResults: Math.min(Math.max(count, 6), 20), reserveContext: 'radio', seed: seedSong });
}

async function fetchOpenverseGenreTracks(seedSong, count) {
    const style = getRadioStyle(seedSong);
    const query = `${style} music`;
    const queryVariants = [...new Set([`${style} music`, `${style} song`, `${style} instrumental music`])];
    let cached = [];
    try {
        const store = JSON.parse(localStorage.getItem(OPENVERSE_RADIO_CACHE_KEY) || '{}');
        const entry = store[query];
        if (entry && Date.now() - Number(entry.savedAt || 0) < OPENVERSE_RADIO_CACHE_MAX_AGE_MS) {
            cached = Array.isArray(entry.tracks) ? entry.tracks : [];
        }
    } catch (e) {}
    let fresh = [];
    try {
        const freshResults = await Promise.allSettled(queryVariants.map(variant =>
            fetchOpenverseTracks(variant, Math.min(Math.max(count, 10), 20), { radioOnly: true, reserveContext: 'radio', seed: seedSong })
        ));
        const freshKeys = new Set();
        freshResults.forEach(result => {
            if (result.status !== 'fulfilled') return;
            result.value.filter(isRadioMusicTrack).forEach(track => {
                const key = reserveCandidateKey(track) || songKey(track);
                if (!freshKeys.has(key)) { freshKeys.add(key); fresh.push(track); }
            });
        });
        if (fresh.length) {
            try {
                const store = JSON.parse(localStorage.getItem(OPENVERSE_RADIO_CACHE_KEY) || '{}');
                store[query] = { savedAt: Date.now(), tracks: fresh.slice(0, 40) };
                localStorage.setItem(OPENVERSE_RADIO_CACHE_KEY, JSON.stringify(store));
            } catch (e) {}
        }
    } catch (e) {}
    const reserved = await reserveGetCandidates({ styleKey: style, source: 'openverse', limit: Math.max(count, 20) });
    return [...fresh, ...cached, ...reserved, ...homeMusic].filter(isRadioMusicTrack);
}

async function fetchJamendoGenreTracks(seedSong, count) {
    const style = getRadioStyle(seedSong);
    const query = `${style} music`;
    try {
        const response = await fetch(`/api/search?type=jamendo&query=${encodeURIComponent(query)}&style=${encodeURIComponent(style)}&maxResults=${Math.min(Math.max(count, 10), 20)}`);
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.results)) return [];
        const tracks = data.results.map(track => ({
            ...track,
            type: 'mp3',
            source: 'jamendo',
            sourceId: String(track.sourceId || track.id || track.url),
            img: track.img || track.thumbnail || 'assets/nowarfy-icon-512.png',
            genre: track.genre || style,
            license: track.license || 'Jamendo catalog license',
            sourceUrl: track.sourceUrl || ''
        })).filter(isRadioMusicTrack);
        void reserveDiscoveredCandidates(tracks, { context: 'radio', seed: seedSong });
        return tracks;
    } catch (e) {
        return [];
    }
}

async function fetchSimilarArtistTracks(seedSong, count) {
    if (!seedSong || !seedSong.artist) return fetchRelatedMusicTracks(count, getRadioStyle(seedSong), seedSong);
    const artist = seedSong.artist;
    const style = getRadioStyle(seedSong);
    try {
        const [radio, related] = await Promise.all([
            fetchYouTubeSearch(`${artist} ${style} radio mix`, 'video', { maxResults: Math.max(6, Math.ceil(count * 0.7)), reserveContext: 'radio', seed: seedSong }),
            fetchYouTubeSearch(`${style} artists similar to ${artist}`, 'video', { maxResults: Math.max(6, Math.ceil(count * 0.6)), reserveContext: 'radio', seed: seedSong })
        ]);
        const artistLower = artist.toLowerCase();
        const merged = shuffleArray([...radio, ...related]).filter(s => (s.artist || '').toLowerCase() !== artistLower);
        return merged.slice(0, count);
    } catch (e) { return []; }
}

function isRadioMusicTrack(song) {
    // YouTube-only: Jamendo/Openverse quedaron fuera (traían audios "Untitled" hablados).
    if (!song?.url || song.type !== 'yt') return false;
    if (['openverse', 'jamendo'].includes(String(song.source || '').toLowerCase())) return false;
    const text = `${song.title || ''} ${song.artist || ''} ${song.description || ''} ${song.genre || ''}`.toLowerCase();
    if (/audiobook|audio book|audiolibro|spoken word|narration|narrator|chapter|book reading|story|stories|lecture|podcast|interview|meditation|sleep music|children|bedtime|sound effect|foley|noise|ambient/.test(text)) return false;
    if (song.type === 'yt' && song.categoryId && String(song.categoryId) !== '10') return false;
    if (song.type === 'yt' && typeof isNonMusicalVideo === 'function' && isNonMusicalVideo(song)) return false;
    if (song.type === 'yt' && Number(song.duration) > 0 && Number(song.duration) < 60) return false;
    return true;
}

function isAutomaticQueueCandidate(song, seed) {
    if (!isRadioMusicTrack(song)) return false;
    if (typeof isSongArtistBlocked === 'function' && isSongArtistBlocked(song)) return false;
    if (!seed || song.type !== 'yt') return true;
    const candidateText = `${song.title || ''} ${song.artist || ''} ${song.description || ''} ${song.genre || ''}`.toLowerCase();
    const seedArtist = String(seed.artist || seed.channelTitle || '').trim().toLowerCase();
    const candidateArtist = String(song.artist || song.channelTitle || '').trim().toLowerCase();
    if (seedArtist && candidateArtist && (candidateArtist.includes(seedArtist) || seedArtist.includes(candidateArtist))) return true;
    const seedTerms = `${seed.artist || ''} ${seed.genre || ''}`.toLowerCase().split(/[^a-záéíóúüñ0-9]+/i).filter(term => term.length >= 4);
    if (seedTerms.some(term => candidateText.includes(term))) return true;
    const hasMusicSignal = /official music video|music video|video musical|videoclip|official audio|lyric video|lyrics?|letra|full album|álbum completo|album completo|live performance|presentación en vivo|canción|cancion|single|remix|cover|acoustic|instrumental|karaoke|song|track|concert|concierto/.test(candidateText);
    const hasSpokenSignal = /\b(?:podcast|interview|entrevista|reaction|reacción|news|noticias|documentary|documental|tutorial|lecture|clase|curso|speech|discurso|conversation|conversación|discussion|discusión|voice.?over|spoken word|narration|narración|narrator|press conference|conferencia de prensa)\b/.test(candidateText);
    return hasMusicSignal && !hasSpokenSignal;
}

function appendUniqueSongs(candidates, target, limit, seed = null) {
    for (const song of candidates || []) {
        if (target.length >= limit || !song?.url) break;
        if (!isAutomaticQueueCandidate(song, seed)) continue;
        const key = songKey(song);
        if (queueSeenKeys.has(key)) continue;
        queueSeenKeys.add(key);
        target.push(withQid(song));
    }
}

async function buildAutomaticBatch(seed) {
    const added = [];
    const style = getRadioStyle(seed);
    const remaining = () => QUEUE_BATCH - added.length;

    if (queueRound === 0) {
        appendUniqueSongs(await fetchSameArtistTracks(seed, remaining()), added, QUEUE_BATCH, seed);
        if (remaining() > 0 && seed?.artist) {
            appendUniqueSongs(await reserveGetCandidates({ styleKey: style, artist: seed.artist, limit: remaining() }), added, QUEUE_BATCH, seed);
        }
        queueRound = 1;
    }

    if (remaining() > 0) {
        appendUniqueSongs(await fetchSimilarArtistTracks(seed, remaining()), added, QUEUE_BATCH, seed);
        if (remaining() > 0) {
            appendUniqueSongs(await reserveGetCandidates({ styleKey: style, limit: remaining() }), added, QUEUE_BATCH, seed);
        }
    }

    if (remaining() > 0) {
        appendUniqueSongs(await fetchRelatedMusicTracks(remaining(), getRadioStyle(seed), seed), added, QUEUE_BATCH, seed);
    }

    return added;
}

async function growQueueIfNeeded(force = false) {
    if (queue.length === 0) return;
    if (queueGrowthPromise) {
        await queueGrowthPromise;
        return;
    }
    const idx = queue.findIndex(s => s._qid === currentPlayingQid);
    const atPlaylistEnd = idx >= 0 && idx + 1 >= queue.length;
    if (!force && !atPlaylistEnd) return;
    const seed = queue[idx] || queue[queue.length - 1];
    if (!seed) return;
    queueFetching = true;
    toggleQueueLoadingHint(true);
    queueGrowthPromise = (async () => {
        try {
            const added = await buildAutomaticBatch(seed);
            if (added.length) {
                const addedStartIndex = queue.length;
                queue = queue.concat(added);
                if (shuffleMode) {
                    shuffleQueueRange(addedStartIndex, queue.length);
                }
                persistQueue();
                renderQueue();
            }
        } catch (error) {
            console.warn('[Nowarfy] No se pudo ampliar la cola automática', error);
        } finally {
            queueFetching = false;
            queueGrowthPromise = null;
            toggleQueueLoadingHint(false);
        }
    })();
    await queueGrowthPromise;
}

function toggleQueueLoadingHint(show) {
    const hint = document.getElementById('queueLoadingHint');
    if (hint) hint.classList.toggle('show', show);
}

function clearVideoResumeSession() {
    try { localStorage.removeItem(VIDEO_RESUME_STORAGE_KEY); } catch (e) {}
    pendingVideoResumeSession = null;
    lastVideoResumeSaveAt = 0;
}

function getLocalPlaybackPosition(song = currentQueueSong()) {
    if (!song || !['yt', 'mp3', 'freevideo'].includes(song.type)) return null;
    if (nowarfyRemoteSession && !nowarfyRemoteIsPlayer) return null;
    if (song.type === 'yt') return ytPlayer?.getCurrentTime ? Number(ytPlayer.getCurrentTime()) || 0 : null;
    return activeAudioEl ? Number(activeAudioEl.currentTime) || 0 : null;
}
function persistVideoResumeSession(force = false) {
    const song = currentQueueSong();
    const position = getLocalPlaybackPosition(song);
    if (!song?.url || position === null) return;
    const now = Date.now();
    if (!force && now - lastVideoResumeSaveAt < 3000) return;
    try {
        localStorage.setItem(VIDEO_RESUME_STORAGE_KEY, JSON.stringify({
            qid: currentPlayingQid,
            resourceId: song.url,
            type: song.type,
            isPlaylist: !!song.isPlaylist,
            position: Math.max(0, position),
            wasPlaying: !!isPlaying,
            minimized: !!videoStageMinimized,
            savedAt: now
        }));
        lastVideoResumeSaveAt = now;
    } catch (e) {}
}

function readVideoResumeSession() {
    try {
        const saved = JSON.parse(localStorage.getItem(VIDEO_RESUME_STORAGE_KEY));
        if (!saved || !saved.resourceId || !Number.isFinite(Number(saved.position))) return null;
        if (!Number.isFinite(Number(saved.savedAt)) || Date.now() - Number(saved.savedAt) > VIDEO_RESUME_MAX_AGE_MS) return null;
        return saved;
    } catch (e) { return null; }
}

let nowarfyQueuePersistTimer = null;
const QUEUE_HIDDEN_KEY = 'nowarfy_queue_hidden_v1';

function restoreHiddenPlayingEntry() {
    try {
        const saved = localStorage.getItem(QUEUE_HIDDEN_KEY);
        if (saved && currentPlayingQid != null && Number(saved) === Number(currentPlayingQid)) hiddenPlayingQid = currentPlayingQid;
    } catch (_) {}
}

function persistQueueNow() {
    const queueSnapshot = queue.slice();
    const qidSnapshot = currentPlayingQid == null ? '' : String(currentPlayingQid);
    const roundSnapshot = String(queueRound);
    try {
        localStorage.setItem('nowarfy_queue', JSON.stringify(queueSnapshot));
        localStorage.setItem('nowarfy_queue_qid', qidSnapshot);
        localStorage.setItem('nowarfy_queue_round', roundSnapshot);
        // Guardar qué pista quedó oculta tras "Vaciar": si no, al recargar vuelve a verse y se sube como nueva.
        localStorage.setItem(QUEUE_HIDDEN_KEY, hiddenPlayingQid == null ? '' : String(hiddenPlayingQid));
        persistQueueMode();
    } catch (e) {}
    if (window.nowarfyStorage) {
        void Promise.all([
            window.nowarfyStorage.set('nowarfy_queue', queueSnapshot),
            window.nowarfyStorage.set('nowarfy_queue_qid', qidSnapshot),
            window.nowarfyStorage.set('nowarfy_queue_round', roundSnapshot),
            window.nowarfyStorage.set(QUEUE_MODE_STORAGE_KEY, queuePlaybackMode),
            window.nowarfyStorage.set(QUEUE_PLAYLIST_STORAGE_KEY, queuePlaylistContext)
        ]);
    }
}
function persistQueue() {
    clearTimeout(nowarfyQueuePersistTimer);
    nowarfyQueuePersistTimer = window.setTimeout(() => {
        nowarfyQueuePersistTimer = null;
        persistQueueNow();
        if (typeof scheduleNowarfyQueueSync === 'function') scheduleNowarfyQueueSync(400);
    }, 350);
}
function flushNowarfyPersistence() {
    clearTimeout(nowarfyQueuePersistTimer);
    nowarfyQueuePersistTimer = null;
    persistQueueNow();
    persistVideoResumeSession(true);
    updatePlaybackState();
}

function restoreQueueFromStorage() {
    try {
        const savedQueue = JSON.parse(localStorage.getItem('nowarfy_queue'));
        if (!Array.isArray(savedQueue) || !savedQueue.length) return;
        const savedMode = localStorage.getItem(QUEUE_MODE_STORAGE_KEY);
        const savedContext = savedMode === 'prebuilt_playlist' ? JSON.parse(localStorage.getItem(QUEUE_PLAYLIST_STORAGE_KEY) || 'null') : null;
        queuePlaybackMode = savedMode === 'prebuilt_playlist' && savedContext?.playlistId ? 'prebuilt_playlist' : 'radio';
        queuePlaylistContext = queuePlaybackMode === 'prebuilt_playlist' ? { ...savedContext, nativePlayback: false } : null;
        queue = queuePlaybackMode === 'prebuilt_playlist'
            ? savedQueue.filter(item => item?.type === 'yt' && item?.url)
            : savedQueue.filter(isRadioMusicTrack);
        if (!queue.length) return;
        queueSeenKeys = new Set(queue.map(songKey));
        queueIdCounter = queue.reduce((max, s) => Math.max(max, s._qid || 0), 0);
        queueRound = parseInt(localStorage.getItem('nowarfy_queue_round'), 10) || 0;
        const savedQid = localStorage.getItem('nowarfy_queue_qid');
        const qid = savedQid ? parseInt(savedQid, 10) : null;
        const idx = queue.findIndex(s => s._qid === qid);
        if (idx === -1) return;
        currentIndex = idx;
        currentPlayingQid = qid;
        restoreHiddenPlayingEntry();
        const song = queue[idx];
        updateNowPlaying(song);

        const resume = readVideoResumeSession();
        if (['yt', 'mp3', 'freevideo'].includes(song.type) && resume && String(resume.resourceId) === String(song.url) && (!resume.type || resume.type === song.type) && (!resume.qid || Number(resume.qid) === Number(qid))) {
            pendingVideoResumeSession = resume;
        }
    } catch (e) {}
}

async function hydrateQueueFromIndexedDB() {
    if (!window.nowarfyStorage?.supported?.()) return;
    const values = await Promise.all([
        window.nowarfyStorage.get('nowarfy_queue', null),
        window.nowarfyStorage.get('nowarfy_queue_qid', ''),
        window.nowarfyStorage.get('nowarfy_queue_round', '0'),
        window.nowarfyStorage.get(QUEUE_MODE_STORAGE_KEY, 'radio'),
        window.nowarfyStorage.get(QUEUE_PLAYLIST_STORAGE_KEY, null)
    ]);
    const [storedQueue, storedQid, storedRound, storedMode, storedContext] = values;
    if (!Array.isArray(storedQueue) || !storedQueue.length) return;
    const nextMode = storedMode === 'prebuilt_playlist' && storedContext?.playlistId ? 'prebuilt_playlist' : 'radio';
    const nextQueue = nextMode === 'prebuilt_playlist'
        ? storedQueue.filter(item => item?.type === 'yt' && item?.url)
        : storedQueue.filter(isRadioMusicTrack);
    if (!nextQueue.length) return;
    queuePlaybackMode = nextMode;
    queuePlaylistContext = nextMode === 'prebuilt_playlist' ? { ...storedContext, nativePlayback: false } : null;
    queue = nextQueue;
    queueSeenKeys = new Set(queue.map(songKey));
    queueIdCounter = queue.reduce((max, song) => Math.max(max, Number(song?._qid) || 0), 0);
    queueRound = Number(storedRound) || 0;
    const qid = storedQid === '' || storedQid == null ? null : Number(storedQid);
    const idx = queue.findIndex(song => song._qid === qid);
    if (idx < 0) return;
    currentIndex = idx;
    currentPlayingQid = qid;
    restoreHiddenPlayingEntry();
    updateNowPlaying(queue[idx]);
    renderQueue();
}

function toggleQueuePanel() {
    const panel = document.getElementById('queuePanel');
    const overlay = document.getElementById('queueOverlay');
    const open = panel.classList.toggle('open');
    overlay.classList.toggle('show', open);
    document.getElementById('queueToggleBtn').classList.toggle('active', open);
    if (open) renderQueue();
}
function closeQueuePanel() {
    document.getElementById('queuePanel').classList.remove('open');
    document.getElementById('queueOverlay').classList.remove('show');
    document.getElementById('queueToggleBtn').classList.remove('active');
}

// Vacía la lista de la Playlist. Si hay una pista sonando, no se corta: sigue reproduciéndose
// aunque ya no figure en la lista (queda oculta en `queue` hasta que termine o se elija otra).
// Respaldo de la última lista vaciada. Vive en este dispositivo y sobrevive a recargas.
const QUEUE_BACKUP_KEY = 'nowarfy_queue_backup_v1';

function readQueueBackup() {
    try {
        const saved = JSON.parse(localStorage.getItem(QUEUE_BACKUP_KEY) || 'null');
        return Array.isArray(saved) && saved.length ? saved : null;
    } catch (_) {
        return null;
    }
}

function writeQueueBackup(songs) {
    try {
        if (songs.length) localStorage.setItem(QUEUE_BACKUP_KEY, JSON.stringify(songs));
        else localStorage.removeItem(QUEUE_BACKUP_KEY);
    } catch (_) {}
}

function backupVisibleQueue() {
    const visible = queue.filter(song => song._qid !== hiddenPlayingQid).map(({ _qid, ...song }) => song);
    if (visible.length) writeQueueBackup(visible);
}

function updateQueueRestoreButton() {
    const hasBackup = !!readQueueBackup();
    ['queueRestoreBtn', 'retroRestoreQueue'].forEach(id => {
        const button = document.getElementById(id);
        if (button) button.hidden = !hasBackup;
    });
}

function restoreQueueBackup() {
    const backup = readQueueBackup();
    if (!backup) { updateQueueRestoreButton(); return; }
    const visibleKeys = new Set(queue.filter(song => song._qid !== hiddenPlayingQid).map(songKey));
    // Si la pista que suena estaba oculta y vuelve en el respaldo, se muestra de nuevo en vez de duplicarla.
    const playingHidden = hiddenPlayingQid == null ? null : queue.find(song => song._qid === hiddenPlayingQid);
    if (playingHidden && backup.some(song => songKey(song) === songKey(playingHidden))) hiddenPlayingQid = null;
    const toAdd = backup.filter(song => !visibleKeys.has(songKey(song)) && !(playingHidden && songKey(song) === songKey(playingHidden) && hiddenPlayingQid == null));
    queue.push(...toAdd.map(withQid));
    queueSeenKeys = new Set(queue.map(songKey));
    persistQueue();
    renderQueue();
    updateQueueRestoreButton();
    showToast(toAdd.length ? `Lista restaurada · ${toAdd.length} ${toAdd.length === 1 ? 'pista' : 'pistas'}` : 'La lista ya estaba completa', 'fa-rotate-left');
}

function clearQueue() {
    if (queue.length === 0) return;
    // Guardar lo que se ve en la lista (sin la pista que suena oculta) antes de vaciar.
    backupVisibleQueue();
    const current = currentQueueSong() || queue[currentIndex];
    if (!current) {
        queue = [];
        queueSeenKeys = new Set();
        hiddenPlayingQid = null;
        queueRound = 0;
        currentIndex = -1;
        persistQueue();
        renderQueue();
        showToast('Playlist vacía', 'fa-trash');
        return;
    }
    queue = [current];
    queueSeenKeys = new Set([songKey(current)]);
    hiddenPlayingQid = current._qid;
    currentIndex = 0;
    currentPlayingQid = current._qid;
    currentSourceIdx = null;
    queueRound = 1;
    if (queuePlaybackMode === 'prebuilt_playlist' && queuePlaylistContext) queuePlaylistContext.nextPageToken = '';
    persistQueue();
    renderQueue();
    showToast('Playlist vacía; sigue sonando la pista actual', 'fa-trash');
}

function removeFromQueue(qid) {
    const idx = queue.findIndex(s => s._qid === qid);
    if (idx === -1) return;
    queue.splice(idx, 1);
    persistQueue();
    renderQueue();
    showToast('Quitada de la cola', 'fa-xmark');
}

function reorderQueue(srcQid, targetQid, insertBefore) {
    const srcIdx = queue.findIndex(s => s._qid === srcQid);
    if (srcIdx === -1) return;
    const [item] = queue.splice(srcIdx, 1);
    let targetIdx = queue.findIndex(s => s._qid === targetQid);
    if (targetIdx === -1) targetIdx = queue.length;
    queue.splice(insertBefore ? targetIdx : targetIdx + 1, 0, item);
    persistQueue();
    renderQueue();
}

function setupQueueTrashDropzone() {
    const trash = document.getElementById('queueTrash');
    if (!trash) return;
    trash.addEventListener('dragover', (e) => { e.preventDefault(); trash.classList.add('drag-hover'); });
    trash.addEventListener('dragleave', () => trash.classList.remove('drag-hover'));
    trash.addEventListener('drop', (e) => {
        e.preventDefault();
        trash.classList.remove('drag-hover');
        if (dragSrcQid != null) removeFromQueue(dragSrcQid);
    });
}

const QUEUE_VIRTUAL_THRESHOLD = 100;
const QUEUE_VIRTUAL_ROW_HEIGHT = 60;
const QUEUE_VIRTUAL_GAP = 6;
const QUEUE_VIRTUAL_STRIDE = QUEUE_VIRTUAL_ROW_HEIGHT + QUEUE_VIRTUAL_GAP;
const QUEUE_VIRTUAL_OVERSCAN = 6;

// `idx` es el índice real en `queue`; `position` es el lugar que ocupa en la lista visible.
// Duración real de la pista (mm:ss). Si no se conoce, no muestra nada.
function formatQueueDuration(seconds) {
    const total = Number(seconds);
    if (!Number.isFinite(total) || total <= 0) return '';
    return `${Math.floor(total / 60)}:${String(Math.floor(total % 60)).padStart(2, '0')}`;
}

function createQueueRow(song, idx, virtual = false, position = idx) {
    const row = document.createElement('div');
    const isPlayingRow = song._qid === currentPlayingQid;
    row.className = `queue-row-item${isPlayingRow ? ' playing' : ''}${virtual ? ' queue-virtual-row' : ''}`;
    row.classList.toggle('artist-blocked', typeof isSongArtistBlocked === 'function' && isSongArtistBlocked(song));
    row.draggable = true;
    row.dataset.qid = String(song._qid);
    if (virtual) row.style.top = `${position * QUEUE_VIRTUAL_STRIDE}px`;
    row.innerHTML = `
        <i class="fas fa-grip-lines queue-drag-handle" title="Arrastrar para reordenar o quitar"></i>
        <img src="${escapeHtml(song.img || '')}" class="queue-row-img" loading="lazy" alt="" onerror="this.closest('.queue-row-item')?.remove();">
        <div class="queue-row-info">
            <div class="queue-row-title">${escapeHtml(song.title)}</div>
            <div class="queue-row-artist">${escapeHtml(song.artist)}</div>
        </div>
        ${isPlayingRow ? '<i class="fas fa-volume-up queue-playing-icon" title="Sonando ahora"></i>' : ''}
        <span class="queue-row-time">${song.uploading ? 'subiendo…' : formatQueueDuration(song.duration)}</span>
        <button type="button" class="queue-row-block${typeof isSongArtistBlocked === 'function' && isSongArtistBlocked(song) ? ' active' : ''}" title="No reproducir a este artista" aria-label="No reproducir a este artista" aria-pressed="${typeof isSongArtistBlocked === 'function' && isSongArtistBlocked(song)}"><i class="${typeof isSongArtistBlocked === 'function' && isSongArtistBlocked(song) ? 'fas' : 'fas'} fa-ban"></i></button>
        <button type="button" class="queue-row-remove" title="Quitar de Playlist" aria-label="Quitar de Playlist"><i class="fas fa-xmark"></i></button>`;
    row.addEventListener('click', (e) => {
        if (e.target.closest('.queue-row-remove') || e.target.closest('.queue-row-block') || e.target.closest('.queue-drag-handle')) return;
        // En un equipo control, tocar una pista de la Playlist la manda a sonar
        // en el reproductor activo (salvo espejo activo, que también suena acá).
        const mirroringHere = typeof nowarfyMirrorEnabled !== 'undefined' && nowarfyMirrorEnabled;
        if (nowarfyAuthUser && nowarfyRemoteSession && !nowarfyRemoteIsPlayer) {
            void sendRemotePlaySongCommand(song, 0);
            if (!mirroringHere) return;
        }
        playQueueAt(idx, { manual: true });
    });
    const blockButton = row.querySelector('.queue-row-block');
    if (blockButton) {
        if (typeof syncBlockedArtistControl === 'function') syncBlockedArtistControl(blockButton, song);
        blockButton.addEventListener('click', (e) => {
            e.stopPropagation();
            if (typeof toggleArtistBlock === 'function') toggleArtistBlock(song, blockButton);
            row.classList.toggle('artist-blocked', typeof isSongArtistBlocked === 'function' && isSongArtistBlocked(song));
        });
    }
    row.querySelector('.queue-row-remove').addEventListener('click', (e) => {
        e.stopPropagation();
        removeFromQueue(song._qid);
    });
    row.addEventListener('dragstart', (e) => {
        dragSrcQid = song._qid;
        row.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', String(song._qid)); } catch (err) {}
        document.getElementById('queueTrash').classList.add('show');
    });
    row.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        document.querySelectorAll('.queue-row-item.drag-over-top, .queue-row-item.drag-over-bottom').forEach(r => r.classList.remove('drag-over-top', 'drag-over-bottom'));
        document.getElementById('queueTrash').classList.remove('show', 'drag-hover');
        dragSrcQid = null;
    });
    row.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (dragSrcQid == null || dragSrcQid === song._qid) return;
        const rect = row.getBoundingClientRect();
        const before = (e.clientY - rect.top) < rect.height / 2;
        row.classList.toggle('drag-over-top', before);
        row.classList.toggle('drag-over-bottom', !before);
    });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over-top', 'drag-over-bottom'));
    row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over-top', 'drag-over-bottom');
        if (dragSrcQid == null || dragSrcQid === song._qid) return;
        const rect = row.getBoundingClientRect();
        const before = (e.clientY - rect.top) < rect.height / 2;
        reorderQueue(dragSrcQid, song._qid, before);
    });
    return row;
}

function renderVirtualQueue(list, entries = queueVisibleEntries()) {
    const previousRender = list._nowarfyVirtualRender;
    if (previousRender) list.removeEventListener('scroll', previousRender);
    list.innerHTML = '';
    list.classList.add('queue-list-virtual');
    const spacer = document.createElement('div');
    spacer.className = 'queue-virtual-spacer';
    spacer.style.height = `${Math.max(0, entries.length * QUEUE_VIRTUAL_STRIDE - QUEUE_VIRTUAL_GAP)}px`;
    list.appendChild(spacer);
    const renderVisible = () => {
        const scrollTop = list.scrollTop;
        const viewportHeight = list.clientHeight || 560;
        const start = Math.max(0, Math.floor(scrollTop / QUEUE_VIRTUAL_STRIDE) - QUEUE_VIRTUAL_OVERSCAN);
        const end = Math.min(entries.length, Math.ceil((scrollTop + viewportHeight) / QUEUE_VIRTUAL_STRIDE) + QUEUE_VIRTUAL_OVERSCAN);
        spacer.replaceChildren(...entries.slice(start, end).map(({ song, index }, offset) => createQueueRow(song, index, true, start + offset)));
    };
    list._nowarfyVirtualRender = renderVisible;
    list.addEventListener('scroll', renderVisible, { passive: true });
    renderVisible();
}

function renderQueue() {
    updateQueueRestoreButton();
    renderContinuousPlaybackControls();
    normalizeHiddenPlayingEntry();
    currentIndex = queue.findIndex(s => s._qid === currentPlayingQid);
    window.dispatchEvent(new Event('nowarfy:queue-updated'));
    const list = document.getElementById('queueList');
    const sub = document.getElementById('queueSub');
    const badge = document.getElementById('queueCountBadge');
    if (!list) return;

    const entries = queueVisibleEntries();
    if (badge) { badge.textContent = String(entries.length); badge.classList.toggle('show', entries.length > 0); }
    const queueModeLabel = queuePlaybackMode === 'prebuilt_playlist'
        ? `playlist de YouTube${queuePlaylistContext?.title ? ` · ${queuePlaylistContext.title}` : ''}`
        : 'radio automática';
    if (sub) sub.textContent = entries.length
        ? `${entries.length} ${entries.length === 1 ? 'canción' : 'canciones'} · ${queueModeLabel} · ${continuousPlayback ? 'reproducción continua' : 'se detiene al terminar'}`
        : `La Playlist está vacía · ${continuousPlayback ? 'continua lista' : 'una pista por vez'}`;

    const previousRender = list._nowarfyVirtualRender;
    if (previousRender) list.removeEventListener('scroll', previousRender);
    list._nowarfyVirtualRender = null;
    list.classList.remove('queue-list-virtual');
    list.innerHTML = '';
    if (entries.length === 0) {
        list.innerHTML = `<div class="queue-empty"><i class="fas fa-compact-disc"></i><p>Elegí una canción para armar tu Playlist automática: 20 del mismo artista y después más de artistas similares.</p></div>`;
        document.getElementById('queueTrash').classList.remove('show');
        return;
    }

    if (entries.length >= QUEUE_VIRTUAL_THRESHOLD) renderVirtualQueue(list, entries);
    else entries.forEach(({ song, index }, position) => list.appendChild(createQueueRow(song, index, false, position)));
}

function getVideoSuggestions(song) {
    const currentId = String(song?.url || '');
    const candidates = [...currentList, ...homeVideos]
        .filter(item => item && (item.type === 'yt' || item.resourceKind === 'youtube#video'))
        .filter(item => String(item.url || '') && String(item.url || '') !== currentId);
    const seen = new Set();
    const unique = candidates.filter(item => {
        const id = String(item.url || '');
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
    const sameChannel = song?.channelId ? unique.filter(item => item.channelId === song.channelId) : [];
    const otherVideos = unique.filter(item => !song?.channelId || item.channelId !== song.channelId);
    return [...sameChannel, ...otherVideos].slice(0, 8);
}

function renderContinuousPlaybackControls() {
    const playerButton = document.getElementById('continuousPlayerToggle');
    const queueButton = document.getElementById('continuousQueueToggle');
    [playerButton, queueButton].filter(Boolean).forEach(button => {
        button.classList.toggle('on', continuousPlayback);
        button.setAttribute('aria-pressed', String(continuousPlayback));
        button.title = continuousPlayback ? 'Reproducción continua activada' : 'Reproducción continua desactivada';
    });
    if (queueButton) queueButton.innerHTML = `<i class="fas fa-infinity"></i> ${continuousPlayback ? 'Continua' : 'Una pista'}`;
}

function toggleContinuousPlayback() {
    continuousPlayback = !continuousPlayback;
    localStorage.setItem(CONTINUOUS_PLAYBACK_STORAGE_KEY, String(continuousPlayback));
    if (!continuousPlayback) {
        clearAutomaticAdvance();
        cancelDirectCrossfade();
    }
    renderContinuousPlaybackControls();
    renderQueue();
    const detail = 'mediaSession' in navigator
        ? 'Los controles del sistema y auriculares siguen disponibles'
        : 'El navegador puede limitar controles de pantalla bloqueada';
    showToast(continuousPlayback ? `Reproducción continua activada · ${detail}` : 'Reproducción continua desactivada: la pista actual se detendrá al terminar', continuousPlayback ? 'fa-infinity' : 'fa-stop');
}

function renderVideoAutoplayToggle() {
    const button = document.getElementById('videoAutoplayToggle');
    if (!button) return;
    button.classList.toggle('on', videoAutoplay);
    button.setAttribute('aria-pressed', String(videoAutoplay));
    button.innerHTML = `<i class="fas fa-forward"></i> ${videoAutoplay ? 'Sugerencias auto' : 'Solo cola'}`;
}

function toggleVideoAutoplay() {
    videoAutoplay = !videoAutoplay;
    localStorage.setItem(VIDEO_AUTOPLAY_STORAGE_KEY, String(videoAutoplay));
    renderVideoAutoplayToggle();
    showToast(videoAutoplay ? 'Sugerencias automáticas activadas' : 'Sugerencias pausadas; la cola sigue sonando', 'fa-forward');
}

function renderVideoSuggestions(song) {
    const wrapper = document.getElementById('videoSuggestions');
    const list = document.getElementById('videoSuggestionsList');
    const context = document.getElementById('videoSuggestionsContext');
    if (song?.type === 'freevideo') {
        list.innerHTML = '';
        wrapper.classList.remove('visible');
        return;
    }
    const suggestions = getVideoSuggestions(song);
    list.innerHTML = '';
    if (!suggestions.length) {
        wrapper.classList.remove('visible');
        return;
    }
    const fromSameChannel = suggestions.filter(item => song?.channelId && item.channelId === song.channelId).length;
    context.textContent = fromSameChannel ? `Incluye ${fromSameChannel} del mismo canal` : 'Selección relacionada';
    suggestions.forEach(item => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'video-suggestion';
        button.innerHTML = `<span class="video-suggestion-thumb"><img src="${escapeHtml(item.img || '')}" alt="" loading="lazy" onerror="this.closest('button').remove();"><i class="fas fa-play"></i></span><span><span class="video-suggestion-title">${escapeHtml(item.title || 'Video')}</span><span class="video-suggestion-artist">${escapeHtml(item.channelTitle || item.artist || 'YouTube')}</span></span>`;
        button.onclick = () => selectSong(item, item.sourceIndex ?? 0);
        list.appendChild(button);
    });
    wrapper.classList.add('visible');
    renderVideoAutoplayToggle();
}

function continueVideoAutoplay() {
    const current = queue[currentIndex];
    if (!current || current.type !== 'yt') return false;
    const currentQueueIndex = queue.findIndex(item => item._qid === currentPlayingQid);
    if (currentQueueIndex >= 0 && currentQueueIndex + 1 < queue.length) {
        playQueueAt(currentQueueIndex + 1);
        return true;
    }
    return false;
}

function clearAutomaticAdvance() {
    if (automaticAdvanceTimer) window.clearTimeout(automaticAdvanceTimer);
    automaticAdvanceTimer = null;
    automaticAdvanceTargetQid = null;
}

function appendAutomaticFallback(song) {
    if (!song?.url) return false;
    const key = songKey(song);
    if (queueSeenKeys.has(key)) return false;
    const queued = withQid(song);
    queueSeenKeys.add(key);
    queue.push(queued);
    persistQueue();
    renderQueue();
    playQueueAt(queue.length - 1, { sourceIdx: song.sourceIndex ?? null });
    return true;
}

function findAutomaticFallback(current) {
    const currentId = String(current?.url || '');
    const candidates = [...currentList, ...homeMusic, ...homeMusicVideos, ...homeVideos]
        .filter(item => item?.url && String(item.url) !== currentId && isAutomaticQueueCandidate(item, current));
    return candidates.find(item => !queueSeenKeys.has(songKey(item))) || null;
}

async function recoverAutomaticQueue(targetQid) {
    if (playbackStoppedByUser || currentPlayingQid !== targetQid) return false;
    if (automaticQueueRecoveryPromise) {
        return automaticQueueRecoveryTargetQid === targetQid
            ? automaticQueueRecoveryPromise
            : false;
    }
    automaticQueueRecoveryTargetQid = targetQid;
    automaticQueueRecoveryPromise = (async () => {
        try {
            const current = currentQueueSong();
            await growQueueIfNeeded();
            if (playbackStoppedByUser || currentPlayingQid !== targetQid) return false;
            const currentQueueIndex = queue.findIndex(item => item._qid === targetQid);
            if (currentQueueIndex >= 0 && currentQueueIndex + 1 < queue.length) {
                playQueueAt(currentQueueIndex + 1);
                return true;
            }
            const immediateFallback = findAutomaticFallback(current);
            return appendAutomaticFallback(immediateFallback);
        } catch (error) {
            console.warn('[Nowarfy] No se pudo recuperar la cola automática', error);
            return false;
        } finally {
            automaticQueueRecoveryPromise = null;
            automaticQueueRecoveryTargetQid = null;
        }
    })();
    return automaticQueueRecoveryPromise;
}

function queueAutomaticAdvance(reason = 'ended') {
    const targetQid = currentPlayingQid;
    if (!targetQid || playbackStoppedByUser || automaticAdvanceTargetQid === targetQid) return;
    // Avisa al visualizador para que se apague suave al terminar la pista.
    try { window.dispatchEvent(new CustomEvent('nowarfy:track-ended', { detail: { reason } })); } catch (_) {}
    const skipUnplayableYouTubeTrack = reason === 'youtube-error';
    if (!continuousPlayback && !skipUnplayableYouTubeTrack) {
        isPlaying = false;
        clearAutomaticAdvance();
        updateIcon();
        updatePlaybackState();
        persistVideoResumeSession(true);
        stopSilentLoop();
        return;
    }
    automaticAdvanceTargetQid = targetQid;
    const advance = async () => {
        automaticAdvanceTimer = null;
        if (playbackStoppedByUser || currentPlayingQid !== targetQid) return;
        if (queuePlaybackMode === 'prebuilt_playlist') {
            if (nextSong(false)) return;
        } else {
            const currentQueueIndex = queue.findIndex(item => item._qid === targetQid);
            if (currentQueueIndex >= 0 && currentQueueIndex + 1 < queue.length) {
                playQueueAt(currentQueueIndex + 1);
                return;
            }
        }
        if (await recoverAutomaticQueue(targetQid)) return;
        isPlaying = false;
        stopSilentLoop();
        updateIcon();
        updatePlaybackState();
        if (reason.endsWith('error')) showToast('No encontramos otra pista reproducible en este momento', 'fa-triangle-exclamation');
    };
    if (document.visibilityState === 'hidden') Promise.resolve().then(advance);
    else automaticAdvanceTimer = window.setTimeout(advance, 180);
}
