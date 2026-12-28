// --- COLA DE REPRODUCCIÓN PERSISTENTE (radio automática) ---
const QUEUE_BATCH = 20;
let queue = [];
let queueSeenKeys = new Set();
let queueIdCounter = 0;
let currentPlayingQid = null;
// Tras "Vaciar", la pista que suena sigue dentro de `queue` (la lógica de reproducción
// depende de ella) pero se oculta de la lista hasta que la reproducción pase a otra pista.
let hiddenPlayingQid = null;
let currentSourceIdx = null;
let queueRound = 0;
let queueFetching = false;
let queueGrowthPromise = null;
let dragSrcQid = null;
let searchQuery = "";
let currentMood = null;
let searchTimeout = null;
let activeSearchPagination = null;
let searchMoreObserver = null;
let activeSearchController = null;
let activeSearchRequestId = 0;
let knowledgeMoreObserver = null;
let ytPlayer = null;
let ytStartupTimer = null;
let ytApiLoadTimer = null;
let ytPlaybackIntent = false;
let ytPlayCommandAt = 0;
let ytApiReady = false;
let pendingYTRequest = null;
let progressInterval = null;
let youtubeQuotaBlockedUntil = 0;
let youtubeQuotaNoticeShown = false;
let shuffleMode = false;
let isSeeking = false;
let lastVolume = 0.8;
const VIDEO_AUTOPLAY_STORAGE_KEY = 'youtoo_video_autoplay_v1';
const CONTINUOUS_PLAYBACK_STORAGE_KEY = 'nowarfy_continuous_playback_v1';
const QUEUE_MODE_STORAGE_KEY = 'nowarfy_queue_mode_v1';
const QUEUE_PLAYLIST_STORAGE_KEY = 'nowarfy_queue_playlist_v1';
const VIDEO_RESUME_STORAGE_KEY = 'nowarfy_video_resume_v1';
const VIDEO_RESUME_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
let videoAutoplay = localStorage.getItem(VIDEO_AUTOPLAY_STORAGE_KEY) !== 'false';
let continuousPlayback = localStorage.getItem(CONTINUOUS_PLAYBACK_STORAGE_KEY) !== 'false';
let queuePlaybackMode = localStorage.getItem(QUEUE_MODE_STORAGE_KEY) === 'prebuilt_playlist' ? 'prebuilt_playlist' : 'radio';
let queuePlaylistContext = null;
let videoStageObserver = null;
let videoStageMinimized = false;
let pendingVideoResumeSession = null;
let restoreVideoMinimizedAfterReady = false;
let lastVideoResumeSaveAt = 0;
let playbackStoppedByUser = false;
let externalAudioFocusInterrupted = false;
let externalAudioFocusResumePending = false;
let externalAudioFocusLastState = '';
let externalAudioFocusRecoveryTimer = null;
let externalAudioFocusResumeCheckTimer = null;
let externalAudioFocusResumeAttempting = false;
let externalAudioFocusRecoveryAttempts = 0;
let externalAudioFocusFadeTimer = null;
let externalAudioFocusVolume = null;
let videoStageManualMinimized = false;
let youtubeCompactWindow = null;
let youtubeEmbedFallbackUrl = '';
let mediaTransitionInProgress = false;
let automaticAdvanceTimer = null;
let automaticAdvanceTargetQid = null;
let automaticQueueRecoveryInFlight = false;
let automaticQueueRecoveryPromise = null;
let automaticQueueRecoveryTargetQid = null;
const PLAYBACK_CONTINUITY_CHECK_MS = 9000;
const EXTERNAL_AUDIO_RESUME_DELAY_MS = 900;
const EXTERNAL_AUDIO_RESUME_RETRY_MS = 2500;
const NOWARFY_AUDIO_PRIORITY_MODE = true;
const YT_PLAY_RETRY_THROTTLE_MS = 750;
const YT_END_EARLY_TOLERANCE_SECONDS = 1.5;
let channelFilter = null;
let activeBrowseMode = 'home';
let globalPlaylistCatalogState = null;
let globalChannelCatalogState = null;
let globalCatalogMineOnly = false;
let homeFeedLoaded = false;
let homeFeedLoading = false;
let initialRadioQueueReady = false;
const FEATURED_ROTATION_STORAGE_KEY = 'nowarfy_featured_rotation_v1';
const FEATURED_EDITION_SIZE = 5;
const FEATURED_THEMES = ['violet', 'aqua', 'ember', 'electric'];
const HOME_RECOMMENDATION_HISTORY_KEY = 'nowarfy_home_recommendation_history_v1';
const HOME_RECOMMENDATION_HISTORY_LIMIT = 48;
let homeVideos = [];
let homeMusicVideos = [];
let homeChannels = [];
let homePlaylists = [];
let homeMusic = [];
let homeRecommended = [];
let ambientArtworkIndex = 0;
let ambientArtworkRotationTimer = null;
let ambientArtworkLockedToCurrent = false;
let activeChannelCatalog = null;
let activePlaylistCatalog = null;
let nowarfyRestoringHistory = false;
let nowarfyLastHistoryState = null;
let knowledgeBaseState = null;
let knowledgeBaseSearchTimer = null;
const LYRICS_CACHE_KEY = 'nowarfy_verified_lyrics_v1';
const LYRICS_CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const LYRICS_CACHE_MAX_ITEMS = 80;
let lyricsRequestToken = 0;
let lyricsZoom = 1;
let currentLyrics = null;
let lyricsLoadingKey = '';
let videoStageAutoHiddenReason = '';
const TASTE_STORAGE_KEY = 'youtoo_taste_v1';
const NOWARFY_TASTE_TABLE = 'nowarfy_user_taste';
let nowarfyTasteSyncTimer = null;
let nowarfyTasteSyncInFlight = false;
const EMPTY_TASTE = Object.freeze({ version: 3, personalization: true, searches: [], plays: [], channels: [], playlists: [], blockedArtists: [] });

// Son `let` porque el visualizador puede necesitar reemplazar el elemento cuando
// una pista sin CORS quedaría en silencio al pasar por Web Audio.
let audioEl = document.getElementById('audio-element');
let nextAudioEl = document.getElementById('audio-element-next');
let freeVideoEl = document.getElementById('freeVideoPlayer');
let activeAudioEl = audioEl;

// Un <audio> conectado a Web Audio queda ruteado para siempre. Si después llega
// una pista de otro origen sin CORS, el navegador la reproduce en silencio y no
// hay forma de deshacerlo. Reemplazar el elemento devuelve la reproducción normal.
function nowarfyRebuildMediaElement(media) {
    if (!media || !media.parentNode) return media;
    const fresh = document.createElement(media.tagName.toLowerCase());
    Array.from(media.attributes).forEach(attr => {
        if (attr.name === 'src' || attr.name === 'crossorigin') return;
        if (attr.name.startsWith('data-')) return;
        fresh.setAttribute(attr.name, attr.value);
    });
    fresh.volume = media.volume;
    fresh.muted = media.muted;
    try { media.pause(); } catch (_) {}
    media.removeAttribute('src');
    try { media.load(); } catch (_) {}
    media.replaceWith(fresh);
    if (media === audioEl) audioEl = fresh;
    if (media === nextAudioEl) nextAudioEl = fresh;
    if (media === freeVideoEl) freeVideoEl = fresh;
    if (media === activeAudioEl) activeAudioEl = fresh;
    document.dispatchEvent(new CustomEvent('nowarfy:media-rebuilt', { detail: { media: fresh, previous: media } }));
    return fresh;
}
let mediaSessionHandlersReady = false;
let mediaSessionSongKey = '';
let crossfadeInProgress = false;
let crossfadeTimer = null;
const CROSSFADE_SECONDS = 3;
const playerBar = document.getElementById('playerBar');
const pipBtn = document.getElementById('pipBtn');
const progressTrack = document.getElementById('progressTrack');
const progFill = document.getElementById('progFill');
const progThumb = document.getElementById('progThumb');
const currTimeEl = document.getElementById('currTime');
const totalTimeEl = document.getElementById('totalTime');
const searchInput = document.getElementById('searchInput');
const searchClearBtn = document.getElementById('searchClear');
const silentAudioLoop = document.getElementById('silent-audio-loop');

void hydrateTasteFromIndexedDB();
let nowarfyHomeInitialized = false;
const initializeNowarfyHome = () => {
    if (nowarfyHomeInitialized || !window.nowarfyModulesReady || typeof resetView !== 'function') return;
    nowarfyHomeInitialized = true;
    initNowarfyHistory();
    initVolume();
    setupProgressDrag();
    setupBackgroundPlaybackSupport();
    if (typeof setupHardwareVolumeSync === 'function') setupHardwareVolumeSync();
    setupKeyboardShortcuts();
    restoreQueueFromStorage();
    void hydrateQueueFromIndexedDB().finally(() => {
        window.nowarfyQueueReady = true;
        if (typeof startNowarfyQueuePolling === 'function') startNowarfyQueuePolling();
        if (typeof scheduleNowarfyQueueSync === 'function') scheduleNowarfyQueueSync(0);
    });
    setupQueueTrashDropzone();
    setupVideoStageObserver();
    setupVideoStageVisibilityAwareness();
    setupBackgroundPersistence();
    setupPlaybackContinuity();
    setupInstallableApp();
    renderQueue();
    void resetView();
};
window.addEventListener('nowarfy:modules-ready', initializeNowarfyHome, { once: true });
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeNowarfyHome, { once: true });
} else if (window.nowarfyModulesReady) {
    queueMicrotask(initializeNowarfyHome);
}
window.onerror = function(msg, url, lineNo, columnNo, error) {
    if (msg && msg.includes('postMessage') && msg.includes('youtube')) return true;
    if (msg && msg.includes('Slow network')) return true;
    return false;
};

function normalizeSourceText(value) {
    let text = value == null ? '' : String(value);
    const decoder = document.createElement('textarea');
    for (let pass = 0; pass < 2; pass += 1) {
        decoder.innerHTML = text;
        const decoded = decoder.value;
        if (decoded === text) break;
        text = decoded;
    }
    return text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function descriptionExcerpt(value, maxLength = 118) {
    const clean = normalizeSourceText(value);
    if (!clean) return '';
    return clean.length > maxLength ? `${clean.slice(0, maxLength).trimEnd()}…` : clean;
}

function hasUsablePlaylistItems(item) {
    if (!(item?.resourceKind === 'youtube#playlist' || item?.type === 'playlist' || item?.isPlaylist)) return true;
    if (item.itemCount === null || item.itemCount === undefined || item.itemCount === '') return true;
    const count = Number(item.itemCount);
    return Number.isFinite(count) ? count > 0 : true;
}

function videoStatsLabel(item) {
    if (!(item?.resourceKind === 'youtube#video' || item?.type === 'yt')) return '';
    const parts = [];
    const views = Number(item.viewCount);
    const likes = Number(item.likeCount);
    const comments = Number(item.commentCount);
    if (Number.isFinite(views)) parts.push(`${formatCompactNumber(views)} vistas`);
    if (Number.isFinite(likes)) parts.push(`${formatCompactNumber(likes)} likes`);
    if (Number.isFinite(comments)) parts.push(`${formatCompactNumber(comments)} comentarios`);
    if (item.definition) parts.push(String(item.definition).toUpperCase());
    return parts.join(' · ');
}

function contentMetaLabel(item) {
    if (item?.resourceKind === 'youtube#playlist') {
        const count = Number(item.itemCount);
        return Number.isFinite(count) && count > 0 ? `${count} videos · Lista de reproducción` : 'Lista de reproducción';
    }
    if (item?.resourceKind === 'youtube#channel') return 'Canal de YouTube';
    if (item?.resourceKind === 'youtube#video' || item?.type === 'yt') {
        const duration = formatContentDuration(item.duration);
        return duration === '—' ? 'Video de YouTube' : `Video · ${duration}`;
    }
    if (item?.type === 'freevideo' || item?.resourceKind === 'commons#video') {
        const duration = formatContentDuration(item.duration);
        const source = item.license ? `Video libre · ${item.license}` : 'Video libre';
        return duration === '—' ? source : `${source} · ${duration}`;
    }
    return item?.license ? `Audio libre · ${item.license}` : 'Audio';
}

// Escapa texto para usarlo tanto en nodos de texto como dentro de atributos entre comillas.
// (textContent->innerHTML no escapa " ni ', lo que permitia salirse de un atributo.)
function escapeHtml(str) {
    return normalizeSourceText(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function hasValidArtwork(item) {
    const source = String(item?.img || item?.thumbnail || '').trim();
    if (!source) return false;
    if (/^(?:\/?assets\/|\/favicon\.ico$)/i.test(source)) return true;
    if (!/^https:\/\//i.test(source)) return false;
    try {
        const parsed = new URL(source);
        return !!parsed.hostname && !/^(?:data|blob):/i.test(parsed.protocol);
    } catch (e) {
        return false;
    }
}

function itemsWithArtwork(items) {
    return (items || []).filter(hasValidArtwork);
}

function removeCardForMissingArtwork(image) {
    const card = image?.closest?.('.card');
    if (!card) return;
    const parent = card.parentElement;
    card.remove();
    if (!parent?.querySelector?.('.card')) {
        const librarySection = parent.closest?.('.library-rail-section');
        if (librarySection) librarySection.remove();
        else parent.parentElement?.remove();
    }
}

function readTaste() {
    try {
        const saved = JSON.parse(localStorage.getItem(TASTE_STORAGE_KEY));
        return {
            version: 3,
            personalization: saved?.personalization !== false,
            searches: Array.isArray(saved?.searches) ? saved.searches.filter(item => typeof item === 'string') : [],
            plays: Array.isArray(saved?.plays) ? saved.plays.filter(item => item && typeof item.title === 'string') : [],
            channels: Array.isArray(saved?.channels) ? saved.channels.filter(item => item && typeof item.id === 'string') : [],
            playlists: Array.isArray(saved?.playlists) ? saved.playlists.filter(item => item && typeof item.id === 'string') : [],
            blockedArtists: Array.isArray(saved?.blockedArtists) ? saved.blockedArtists.filter(item => item && (item.key || item.name)) : []
        };
    } catch { return { ...EMPTY_TASTE, searches: [], plays: [], channels: [], playlists: [], blockedArtists: [] }; }
}

function writeTaste(taste) {
    const payload = { ...taste, version: 3, updatedAt: Date.now() };
    localStorage.setItem(TASTE_STORAGE_KEY, JSON.stringify(payload));
    if (window.nowarfyStorage) void window.nowarfyStorage.set(TASTE_STORAGE_KEY, payload);
    scheduleNowarfyTasteSync();
}

async function hydrateTasteFromIndexedDB() {
    if (!window.nowarfyStorage?.supported?.()) return;
    const legacySnapshot = localStorage.getItem(TASTE_STORAGE_KEY);
    const [stored, storedFavorites] = await Promise.all([
        window.nowarfyStorage.get(TASTE_STORAGE_KEY, null),
        window.nowarfyStorage.get('nowarfy_favs', null)
    ]);
    if (!stored || typeof stored !== 'object') return;
    // Si hubo una escritura mientras abríamos IndexedDB, esa escritura local gana y
    // queda respaldada por writeTaste en la siguiente operación.
    if (localStorage.getItem(TASTE_STORAGE_KEY) !== legacySnapshot) return;
    try {
        localStorage.setItem(TASTE_STORAGE_KEY, JSON.stringify(stored));
        if (Array.isArray(storedFavorites)) {
            favorites = storedFavorites;
            localStorage.setItem('nowarfy_favs', JSON.stringify(favorites));
        }
        renderTasteChips(searchQuery);
        if (activeBrowseMode === 'history') renderPlaybackHistory();
        else if (activeBrowseMode === 'home' && homeFeedLoaded && typeof renderHomeFeed === 'function') renderHomeFeed();
    } catch (_) {}
}

function scheduleNowarfyTasteSync() {
    if (!nowarfySupabase || !nowarfyAuthUser) return;
    clearTimeout(nowarfyTasteSyncTimer);
    nowarfyTasteSyncTimer = setTimeout(() => {
        void syncNowarfyTaste();
    }, 800);
}

async function syncNowarfyTaste() {
    if (nowarfyTasteSyncInFlight || !nowarfySupabase || !nowarfyAuthUser) return;
    nowarfyTasteSyncInFlight = true;
    try {
        const taste = readTaste();
        const basePayload = {
            user_id: nowarfyAuthUser.id,
            plays: taste.plays || [],
            searches: taste.searches || [],
            channels: taste.channels || [],
            playlists: taste.playlists || [],
            favorites: favorites || [],
            updated_at: new Date().toISOString()
        };
        let { error } = await nowarfySupabase
            .from(NOWARFY_TASTE_TABLE)
            .upsert({ ...basePayload, blocked_artists: taste.blockedArtists || [] }, { onConflict: 'user_id' });
        // Si la columna todavía no existe en Supabase, se reintenta sin ella para no romper el resto de la sincronización.
        if (error && /blocked_artists|schema cache/i.test(String(error.message || ''))) {
            ({ error } = await nowarfySupabase
                .from(NOWARFY_TASTE_TABLE)
                .upsert(basePayload, { onConflict: 'user_id' }));
        }
        if (error) console.error('Error sincronizando historial:', error);
    } finally {
        nowarfyTasteSyncInFlight = false;
    }
}

async function loadNowarfyTaste() {
    if (!nowarfySupabase || !nowarfyAuthUser) return;
    try {
        const { data, error } = await nowarfySupabase
            .from(NOWARFY_TASTE_TABLE)
            .select('plays, searches, channels, playlists, favorites')
            .eq('user_id', nowarfyAuthUser.id)
            .maybeSingle();

        if (error) {
            console.error('Error cargando historial:', error);
            return;
        }

        if (!data) {
            await syncNowarfyTaste();
            return;
        }

        const localTaste = readTaste();
        const uniquePlays = mergeRecentTasteEntries(localTaste.plays, data.plays);

        // Los artistas bloqueados se leen en una consulta aparte: si la columna
        // todavía no existe, el resto del historial igual carga.
        let remoteBlockedArtists = [];
        try {
            const { data: blockedData } = await nowarfySupabase
                .from(NOWARFY_TASTE_TABLE)
                .select('blocked_artists')
                .eq('user_id', nowarfyAuthUser.id)
                .maybeSingle();
            if (Array.isArray(blockedData?.blocked_artists)) remoteBlockedArtists = blockedData.blocked_artists;
        } catch (_) {}
        const mergedBlockedArtists = Array.from(new Map(
            [...(localTaste.blockedArtists || []), ...remoteBlockedArtists]
                .filter(item => item && (item.key || item.name))
                .map(item => [normalizeBlockedArtistKey(item.key || item.name), item])
        ).values());

        const mergedTaste = {
            ...localTaste,
            plays: uniquePlays,
            searches: Array.from(new Set([...(localTaste.searches || []), ...(data.searches || [])])).slice(0, 12),
            channels: Array.from(new Map([...(localTaste.channels || []), ...(data.channels || [])].map(item => [item.id, item])).values()),
            playlists: Array.from(new Map([...(localTaste.playlists || []), ...(data.playlists || [])].map(item => [item.id, item])).values()),
            blockedArtists: mergedBlockedArtists
        };

        const mergedFavorites = Array.from(new Map([...(favorites || []), ...(data.favorites || [])].map(item => [item.url || `${item.title}|${item.artist}`, item])).values());

        favorites = mergedFavorites;
        localStorage.setItem('nowarfy_favs', JSON.stringify(favorites));
        if (typeof updateFavButton === 'function' && typeof currentQueueSong === 'function') {
            try { updateFavButton(currentQueueSong()); } catch (e) {}
        }

        writeTaste(mergedTaste);
        await syncNowarfyTaste();

        if (activeBrowseMode && typeof showSection === 'function') {
            if (activeBrowseMode === 'home') {
                if (typeof renderHomeFeed === 'function') renderHomeFeed();
            } else if (['favorites', 'history', 'taste', 'playlists', 'channels'].includes(activeBrowseMode)) {
                showSection(activeBrowseMode, { silent: true });
            } else if (activeBrowseMode === 'blocked') {
                showSection('blocked', { silent: true });
            }
        }
    } catch (error) {
        console.error('Error cargando historial:', error);
    }
}

function rememberUnique(list, entry, getKey, max = Infinity) {
    const key = getKey(entry);
    const merged = [entry, ...list.filter(item => getKey(item) !== key)];
    return Number.isFinite(max) ? merged.slice(0, max) : merged;
}

function mergeRecentTasteEntries(...lists) {
    const entries = lists.flatMap(list => Array.isArray(list) ? list : []);
    const byKey = new Map();
    entries.forEach((item, index) => {
        if (!item || typeof item !== 'object') return;
        const key = item.url || `${item.title || ''}|${item.artist || ''}`;
        if (!key) return;
        const previous = byKey.get(key);
        if (!previous || Number(item.at || 0) > Number(previous.item.at || 0)) byKey.set(key, { item, index });
    });
    return Array.from(byKey.values())
        .sort((a, b) => {
            const timeDelta = Number(b.item.at || 0) - Number(a.item.at || 0);
            return timeDelta || a.index - b.index;
        })
        .map(({ item }) => item);
}

function rememberSearch(query) {
    const normalized = String(query || '').trim();
    if (!normalized) return;
    const taste = readTaste();
    if (!taste.personalization) return;
    taste.searches = [normalized, ...taste.searches.filter(item => item.toLowerCase() !== normalized.toLowerCase())].slice(0, 12);
    writeTaste(taste);
    renderTasteChips(searchQuery || normalized);
}

function rememberPlay(song) {
    if (!song?.title) return;
    const taste = readTaste();
    if (!taste.personalization) return;
    const entry = {
        title: song.title,
        artist: song.artist || '',
        channelId: song.channelId || '',
        channelTitle: song.channelTitle || song.artist || '',
        url: song.url || '',
        type: song.type || '',
        img: song.img || '',
        duration: song.duration || null,
        resourceKind: song.resourceKind || '',
        isPlaylist: !!song.isPlaylist,
        at: Date.now()
    };
    taste.plays = rememberUnique(taste.plays, entry, item => item.url || `${item.title}|${item.artist}`);
    writeTaste(taste);
    renderTasteChips(searchQuery);
}

function rememberChannel(channelId, title, details = {}) {
    if (!channelId) return;
    const taste = readTaste();
    if (!taste.personalization) return;
    const entry = {
        id: String(channelId), title: String(title || 'Canal de YouTube'),
        img: details.img || details.thumbnails?.medium?.url || details.thumbnails?.default?.url || '',
        description: details.description || '',
        at: Date.now()
    };
    taste.channels = rememberUnique(taste.channels, entry, item => item.id);
    writeTaste(taste);
    renderTasteChips(searchQuery);
}

function rememberPlaylist(playlist) {
    if (!playlist?.url) return;
    const taste = readTaste();
    if (!taste.personalization) return;
    const entry = {
        id: String(playlist.url), title: String(playlist.title || 'Lista de reproducción'),
        artist: String(playlist.artist || playlist.channelTitle || 'YouTube'), img: playlist.img || '',
        description: playlist.description || '', channelId: playlist.channelId || '', itemCount: playlist.itemCount ?? null, at: Date.now()
    };
    taste.playlists = rememberUnique(taste.playlists, entry, item => item.id);
    writeTaste(taste);
}

// --- Artistas bloqueados: no se reproducen en automático, pero nunca se borran de las listas ---
function normalizeBlockedArtistKey(value) {
    return String(value || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

function blockedArtistIdentity(song) {
    const name = String(song?.artist || song?.channelTitle || '').trim();
    const key = normalizeBlockedArtistKey(name);
    if (!key) return null;
    return { key, name, channelId: String(song?.channelId || '') };
}

function blockedArtistKeyOf(entry) {
    return normalizeBlockedArtistKey(entry?.key || entry?.name || '');
}

function getBlockedArtists() {
    return (readTaste().blockedArtists || []).filter(item => item && (item.key || item.name));
}

function isSongArtistBlocked(song) {
    const identity = blockedArtistIdentity(song);
    if (!identity) return false;
    return getBlockedArtists().some(item => {
        if (item.channelId && identity.channelId && String(item.channelId) === identity.channelId) return true;
        return blockedArtistKeyOf(item) === identity.key;
    });
}

function blockArtistFromSong(song) {
    const identity = blockedArtistIdentity(song);
    if (!identity) { showToast('No encontramos el artista de esta canción', 'fa-triangle-exclamation'); return false; }
    const taste = readTaste();
    taste.blockedArtists = Array.isArray(taste.blockedArtists) ? taste.blockedArtists : [];
    const already = taste.blockedArtists.some(item => blockedArtistKeyOf(item) === identity.key
        || (item.channelId && identity.channelId && String(item.channelId) === identity.channelId));
    if (!already) taste.blockedArtists.unshift({ ...identity, at: Date.now() });
    writeTaste(taste);
    // Con la playlist nativa de YouTube el avance lo maneja el propio reproductor:
    // al bloquear un artista pasamos a controlarla desde acá para poder saltear.
    if (typeof queuePlaybackMode !== 'undefined' && queuePlaybackMode === 'prebuilt_playlist' && typeof queuePlaylistContext !== 'undefined' && queuePlaylistContext) {
        queuePlaylistContext.nativePlayback = false;
        if (typeof persistQueueMode === 'function') persistQueueMode();
    }
    showToast(`No voy a reproducir más a ${identity.name}; sus canciones siguen en tus listas`, 'fa-ban');
    return true;
}

function unblockArtist(keyOrEntry) {
    const key = typeof keyOrEntry === 'string' ? normalizeBlockedArtistKey(keyOrEntry) : blockedArtistKeyOf(keyOrEntry);
    const channelId = typeof keyOrEntry === 'object' ? String(keyOrEntry?.channelId || '') : '';
    if (!key && !channelId) return false;
    const taste = readTaste();
    taste.blockedArtists = (taste.blockedArtists || []).filter(item =>
        blockedArtistKeyOf(item) !== key && !(channelId && String(item.channelId || '') === channelId));
    writeTaste(taste);
    showToast('Artista desbloqueado: vuelve a reproducirse', 'fa-circle-check');
    return true;
}

function syncBlockedArtistControl(control, song) {
    if (!control || !song) return;
    const identity = blockedArtistIdentity(song);
    const active = isSongArtistBlocked(song);
    control.classList.toggle('active', active);
    control.setAttribute('aria-pressed', String(active));
    const label = active ? `Permitir a ${identity?.name || 'este artista'}` : `No reproducir a ${identity?.name || 'este artista'}`;
    control.title = label;
    control.setAttribute('aria-label', label);
    if (identity) control.dataset.blockArtistKey = identity.key;
    const icon = control.querySelector('i');
    if (icon) icon.className = active ? 'fas fa-ban' : 'fas fa-ban';
}

function refreshBlockedArtistControls(song) {
    const identity = blockedArtistIdentity(song);
    if (identity) {
        try {
            document.querySelectorAll(`[data-block-artist-key="${CSS.escape(identity.key)}"]`)
                .forEach(control => syncBlockedArtistControl(control, song));
        } catch (_) {}
    }
    if (typeof updateBlockedArtistButton === 'function') {
        updateBlockedArtistButton(typeof currentQueueSong === 'function' ? currentQueueSong() : song);
    }
}

function toggleArtistBlock(song, control = null) {
    if (!song) return false;
    const wasBlocked = isSongArtistBlocked(song);
    if (wasBlocked) unblockArtist(blockedArtistIdentity(song));
    else if (!blockArtistFromSong(song)) return false;
    refreshBlockedArtistControls(song);
    if (control && !control.isConnected) syncBlockedArtistControl(control, song);
    if (!wasBlocked && typeof currentQueueSong === 'function' && typeof nextSong === 'function') {
        const current = currentQueueSong();
        const identity = blockedArtistIdentity(song);
        const sameArtist = !!current && !!identity && (
            blockedArtistIdentity(current)?.key === identity.key
            || (!!current.channelId && !!song.channelId && String(current.channelId) === String(song.channelId)));
        if (sameArtist) {
            const remoteControl = typeof nowarfyAuthUser !== 'undefined' && !!nowarfyAuthUser
                && typeof nowarfyRemoteSession !== 'undefined' && !!nowarfyRemoteSession && !nowarfyRemoteIsPlayer;
            const advanced = nextSong(remoteControl);
            if (!advanced && !remoteControl && typeof recoverAutomaticQueue === 'function' && typeof currentPlayingQid !== 'undefined' && currentPlayingQid != null) {
                void recoverAutomaticQueue(currentPlayingQid);
            }
        }
    }
    if (typeof activeBrowseMode !== 'undefined' && activeBrowseMode === 'blocked' && typeof showSection === 'function') {
        showSection('blocked', { silent: true });
    }
    return !wasBlocked;
}

function updateBlockedArtistButton(song) {
    const button = document.getElementById('blockArtistBtn');
    if (!button) return;
    button.disabled = !song;
    if (!song) {
        button.classList.remove('active');
        button.setAttribute('aria-pressed', 'false');
        return;
    }
    syncBlockedArtistControl(button, song);
}

function toggleBlockCurrentArtist() {
    const song = typeof currentQueueSong === 'function' ? currentQueueSong() : null;
    if (!song) { showToast('No hay una canción sonando', 'fa-ban'); return; }
    toggleArtistBlock(song, document.getElementById('blockArtistBtn'));
}

function renderBlockedArtists() {
    const blocked = getBlockedArtists();
    navigateWithTransition(() => {
        const container = document.getElementById('dynamicSections');
        currentList = [];
        document.getElementById('loader').style.display = 'none';
        const rows = blocked.map(item => `
            <div class="blocked-artist-row">
                <span class="blocked-artist-icon"><i class="fas fa-ban"></i></span>
                <span class="blocked-artist-copy">
                    <strong>${escapeHtml(item.name || item.key)}</strong>
                    <span>No se reproduce en automático · sigue visible en tus listas e historial</span>
                </span>
                <button type="button" class="taste-action" data-unblock-artist="${escapeHtml(blockedArtistKeyOf(item))}" aria-label="Desbloquear ${escapeHtml(item.name || item.key)}">Desbloquear</button>
            </div>`).join('');
        container.innerHTML = `
            <section class="taste-data-panel blocked-artists-panel" aria-label="Artistas bloqueados">
                <h2>Artistas bloqueados</h2>
                <p>Estos artistas no suenan cuando la reproducción avanza sola, en radio, aleatorio o con el DJ. Sus canciones no se borran: siguen en tu Playlist, favoritos e historial, y si tocás una canción suya a mano, suena igual. Desbloqueá uno cuando quieras volver a escucharlo.</p>
                ${blocked.length ? `<div class="blocked-artists-list">${rows}</div>` : `<div class="blocked-artists-empty"><i class="fas fa-circle-check"></i><span>No tenés artistas bloqueados. Desde cualquier canción, el botón de prohibido (🚫) te deja bloquear a su artista.</span></div>`}
            </section>`;
        container.querySelectorAll('[data-unblock-artist]').forEach(button => {
            button.onclick = () => { unblockArtist(button.dataset.unblockArtist); renderBlockedArtists(); };
        });
    });
}

function getTasteSeed() {
    const taste = readTaste();
    if (!taste.personalization) return '';
    return taste.searches[0] || taste.plays[0]?.artist || taste.channels[0]?.title || taste.plays[0]?.title || '';
}

function getTasteDiscoveryQueries(excludeQuery = '') {
    const taste = readTaste();
    if (!taste.personalization) return [];
    const excluded = String(excludeQuery || '').trim().toLocaleLowerCase();
    const seen = new Set(excluded ? [excluded] : []);
    const queries = [];
    const add = value => {
        const query = String(value || '').trim();
        const key = query.toLocaleLowerCase();
        if (!query || seen.has(key)) return;
        seen.add(key);
        queries.push(query);
    };
    taste.searches.forEach(add);
    taste.plays.slice(0, 12).forEach(item => add([item.artist, item.title].filter(Boolean).join(' ')));
    taste.channels.slice(0, 6).forEach(item => add(item.title));
    taste.playlists.slice(0, 6).forEach(item => add([item.artist, item.title].filter(Boolean).join(' ')));
    return queries.slice(0, 4);
}

function getTasteTopics() {
    const taste = readTaste();
    const topics = [{ label: 'Todo', query: '', kind: 'home' }];
    const seen = new Set(['todo']);
    const add = (label, query, personalized = true) => {
        const cleanLabel = String(label || '').trim();
        const cleanQuery = String(query || '').trim();
        const key = cleanQuery.toLocaleLowerCase();
        if (!cleanLabel || !cleanQuery || seen.has(key)) return;
        seen.add(key);
        topics.push({ label: cleanLabel.slice(0, 34), query: cleanQuery.slice(0, 80), personalized });
    };
    if (taste.personalization) {
        taste.searches.forEach(value => add(value, value));
        taste.plays.forEach(item => add(item.artist || item.title, item.artist || item.title));
        taste.channels.forEach(item => add(item.title, item.title));
    }
    [
        ['Música', 'música'],
        ['Álbumes', 'álbum completo'],
        ['Videos en vivo', 'música en vivo']
    ].forEach(([label, query]) => add(label, query, false));
    return topics.slice(0, 10);
}

function renderTasteChips(activeQuery = '') {
    const container = document.getElementById('tasteChips');
    if (!container) return;
    const normalizedActive = String(activeQuery || '').trim().toLocaleLowerCase();
    container.innerHTML = '';
    getTasteTopics().forEach(topic => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `taste-chip${(topic.kind === 'home' && !normalizedActive) || topic.query.toLocaleLowerCase() === normalizedActive ? ' active' : ''}`;
        button.innerHTML = `${topic.personalized ? '<i class="fas fa-sparkles"></i>' : ''}${escapeHtml(topic.label)}`;
        button.onclick = () => selectTasteTopic(topic);
        container.appendChild(button);
    });
    setTimeout(initRailDragScroll, 20);
}

function selectTasteTopic(topic) {
    if (topic.kind === 'home') { resetView(); return; }
    searchInput.value = topic.query;
    searchClearBtn.classList.add('show');
    performSmartSearch(topic.query);
}

function renderPersonalizedNote() {}

function setPersonalization(enabled) {
    const taste = readTaste();
    taste.personalization = !!enabled;
    writeTaste(taste);
    homeFeedLoaded = false;
    renderTasteChips();
    renderPersonalizedNote();
    if (activeBrowseMode === 'home') resetView(); else renderTasteData();
    showToast(enabled ? 'Personalización local activada' : 'Personalización local pausada', 'fa-shield-halved');
}

function clearTasteData() {
    localStorage.removeItem(TASTE_STORAGE_KEY);
    localStorage.removeItem(HOME_RECOMMENDATION_HISTORY_KEY);
    if (window.nowarfyStorage) void window.nowarfyStorage.remove(TASTE_STORAGE_KEY);
    homeFeedLoaded = false;
    renderTasteChips();
    renderPersonalizedNote();
    renderTasteData();
    showToast('Se borraron tus datos locales de descubrimiento', 'fa-trash');
}

function renderTasteData() {
    const taste = readTaste();
    navigateWithTransition(() => {
        const container = document.getElementById('dynamicSections');
        currentList = [];
        document.getElementById('loader').style.display = 'none';
        container.innerHTML = `
            <section class="taste-data-panel" aria-label="Datos de descubrimiento">
                <h2>Tus datos de descubrimiento</h2>
                <p>Tu historial, favoritos y personalización se conservan localmente en este dispositivo. En paralelo, las URLs y metadatos descubiertos alimentan una base global compartida; podés auditarla desde el botón de abajo sin borrar tu actividad personal.</p>
                <div class="taste-data-status">
                    <div><strong>${taste.personalization ? 'Personalización local activada' : 'Personalización local pausada'}</strong><span>${taste.personalization ? 'La portada y las categorías pueden usar tus señales guardadas.' : 'Se conserva el historial, pero no se usa ni se agregan nuevas señales.'}</span></div>
                    <button class="taste-action primary" type="button" id="tasteToggle">${taste.personalization ? 'Pausar' : 'Activar'}</button>
                </div>
                <div class="taste-stats">
                    <div class="taste-stat"><b>${taste.searches.length}</b><span>Búsquedas guardadas</span></div>
                    <div class="taste-stat"><b>${taste.plays.length}</b><span>Reproducciones recordadas</span></div>
                    <div class="taste-stat"><b>${taste.channels.length + taste.playlists.length}</b><span>Canales y listas abiertas</span></div>
                </div>
                <div class="taste-actions">
                    <button class="taste-action" type="button" id="knowledgeBaseBtn"><i class="fas fa-database"></i> Base de conocimiento global</button>
                    <button class="taste-action" type="button" id="blockedArtistsBtn"><i class="fas fa-ban"></i> Artistas bloqueados (${getBlockedArtists().length})</button>
                    <button class="taste-action danger" type="button" id="tasteClear"><i class="fas fa-trash"></i> Borrar datos locales</button>
                </div>
            </section>`;
        document.getElementById('tasteToggle').onclick = () => setPersonalization(!taste.personalization);
        document.getElementById('tasteClear').onclick = clearTasteData;
        document.getElementById('blockedArtistsBtn').onclick = () => showSection('blocked');
        document.getElementById('knowledgeBaseBtn').onclick = renderKnowledgeBase;
    });
}
