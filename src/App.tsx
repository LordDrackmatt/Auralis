import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  Compass,
  Copy,
  Download,
  ExternalLink,
  FolderArchive,
  Heart,
  Home,
  Library,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  Search,
  Shuffle,
  Trash2,
  X,
} from 'lucide-react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, googleProvider } from './firebase';
import { audioEngine, EQ_PRESETS, type EqBands } from './audio/audioEngine';
import { BUNDLED_COVERS, GENRE_CARDS } from './data/catalog';
import {
  deleteFavoriteRadioFromFirestore,
  deletePlaylistFromFirestore,
  ensureUserProfile,
  loadUserLibrary,
  recordHistoryToFirestore,
  saveFavoriteRadioToFirestore,
  savePlaylistToFirestore,
  saveTrackToFirestore,
  updateUserPreferences,
} from './lib/firestoreLibrary';
import {
  apiUrl,
  fetchAlbumCatalog,
  fetchArtistCatalog,
  fetchArtistInfo,
  fetchLyrics,
  fetchNewReleases,
  fetchPlaylistCatalog,
  fetchPodcastDetail,
  fetchRecommendedStyles,
  hasBackendServer,
  isNativeApp,
  resolveRadioStreamUrl,
  searchCatalog,
  searchPodcastsFallback,
  searchRadioFallback,
  type NewReleaseItem,
  type RecommendedStyleGroup,
  type SearchPlaylistResult,
} from './lib/apkFallback';
import {
  formatDurationMs,
  formatTotalPlaylistDuration,
  getSpanishGreeting,
} from './lib/formatters';
import type {
  ArtistBioMetadata,
  AudioQuality,
  EqualizerPreset,
  FollowedArtistRef,
  HistoryItem,
  LyricLine,
  Playlist,
  PodcastEpisode,
  PodcastShow,
  RadioStation,
  ReleaseType,
  RepeatMode,
  Track,
  ViewMode,
} from './types/music';

function normalizePrimaryArtistName(raw?: string): string {
  const cleaned = (raw || '').split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0]?.trim() || '';
  return cleaned;
}

const GENERIC_ARTIST_NAMES = new Set([
  '',
  'artista',
  'artista importado',
  'artista guardado',
  'desconocido',
  'varios artistas',
  'various artists',
]);

function formatMonthlyListeners(count?: number): string {
  if (!count || count <= 0) return 'Artista en Auralis';
  return `${new Intl.NumberFormat('es-ES').format(count)} oyentes mensuales`;
}

function formatReleaseTypeLabel(rt?: ReleaseType): string {
  switch (rt) {
    case 'compile':
      return 'Recopilatorio';
    case 'single':
      return 'Sencillo';
    case 'ep':
      return 'EP';
    case 'live':
      return 'En directo';
    case 'soundtrack':
      return 'Banda sonora';
    case 'remix':
      return 'Instrumental / Remix';
    default:
      return 'Álbum';
  }
}
import { CoverImage } from './components/CoverImage';
import { FullscreenPlayer } from './components/FullscreenPlayer';
import { PlayerBar, type RightDrawerTab } from './components/PlayerBar';
import { PlaylistModal } from './components/PlaylistModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { RightPanel } from './components/RightPanel';
import { SpotifyImporter } from './components/SpotifyImporter';
import { TrackTable } from './components/TrackTable';

const LOCAL_STORAGE_KEY = 'sonora_library_v2';
const LEGACY_DEFAULT_PLAYLIST_IDS = new Set([
  'pl_noche_synth',
  'pl_cafe_latino',
  'pl_enfoque_total',
  'pl_ciudad_nocturna',
  'pl_costa_solar',
  'pl_rock_ensayo',
]);

const STYLE_KEYWORD_RULES: Array<{ styleId: string; regex: RegExp }> = [
  { styleId: 'rock', regex: /\b(rock|punk|grunge|britpop|garage|post-punk|ska|hardcore|blues\s?rock|psychedelic)\b/i },
  { styleId: 'pop', regex: /\b(pop|synthpop|electropop|balada|cantautor|europop|dance[\s-]?pop|hits|[eé]xitos)\b/i },
  { styleId: 'urbano', regex: /\b(rap|hip[\s-]?hop|trap|urban[oa]?|drill|boom[\s-]?bap|r&b|rnb|freestyle)\b/i },
  { styleId: 'indie', regex: /\b(indie|alternativ[eoa]?|shoegaze|dream[\s-]?pop|lo-?fi|new\s?wave|alt[\s-]?rock)\b/i },
  { styleId: 'electronica', regex: /\b(electr[oó]n|dance|techno|house|edm|trance|dubstep|ambient|synthwave|club|disco)\b/i },
  { styleId: 'latino', regex: /\b(latin[oa]?|reggaet[oó]n|salsa|bachata|cumbia|flamenco|rumba|mestiz)\b/i },
  { styleId: 'metal', regex: /\b(metal|heavy|thrash|death|doom|power\s?metal|metalcore|nu[\s-]?metal|hard\s?rock)\b/i },
  { styleId: 'acustico', regex: /\b(ac[uú]stic|acoustic|folk|jazz|soul|chill|relax|bossa|classical|cl[aá]sic|blues|country|trova)\b/i },
];

function accumulateStyleScores(
  text: string | undefined,
  weight: number,
  scores: Map<string, number>,
) {
  if (!text) return;
  const clean = text.trim();
  if (!clean || /^(catálogo|importado|music|spotify|sencillo)$/i.test(clean)) return;
  for (const rule of STYLE_KEYWORD_RULES) {
    if (rule.regex.test(clean)) {
      scores.set(rule.styleId, (scores.get(rule.styleId) ?? 0) + weight);
    }
  }
}

interface LocalSnapshot {
  customTracks: Track[];
  playlists: Playlist[];
  favoriteIds: string[];
  favoriteRadios?: RadioStation[];
  followedArtists?: string[];
  followedArtistMeta?: Record<string, FollowedArtistRef>;
  history: HistoryItem[];
}

function loadLocalSnapshot(): LocalSnapshot | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalSnapshot;
    return {
      customTracks: (parsed.customTracks ?? []).filter(
        (t) => t.source !== 'catalog' && !t.id.startsWith('cat_'),
      ),
      playlists: (parsed.playlists ?? []).filter((p) => !LEGACY_DEFAULT_PLAYLIST_IDS.has(p.id)),
      favoriteIds: (parsed.favoriteIds ?? []).filter((id) => !id.startsWith('cat_')),
      favoriteRadios: parsed.favoriteRadios ?? [],
      followedArtists: Array.isArray(parsed.followedArtists) ? parsed.followedArtists : [],
      followedArtistMeta:
        parsed.followedArtistMeta && typeof parsed.followedArtistMeta === 'object'
          ? parsed.followedArtistMeta
          : {},
      history: (parsed.history ?? []).filter((h) => !h.trackId.startsWith('cat_')),
    };
  } catch {
    return null;
  }
}

export default function App() {
  const initialSnapshot = useMemo(() => loadLocalSnapshot(), []);

  const [tracksById, setTracksById] = useState<Record<string, Track>>(() => {
    const map: Record<string, Track> = {};
    for (const t of initialSnapshot?.customTracks ?? []) map[t.id] = t;
    return map;
  });

  const [playlists, setPlaylists] = useState<Playlist[]>(
    () => initialSnapshot?.playlists ?? [],
  );
  const [favoriteIds, setFavoriteIds] = useState<string[]>(
    () => initialSnapshot?.favoriteIds ?? [],
  );
  const [favoriteRadios, setFavoriteRadios] = useState<RadioStation[]>(
    () => initialSnapshot?.favoriteRadios ?? [],
  );
  const [followedArtists, setFollowedArtists] = useState<string[]>(
    () => initialSnapshot?.followedArtists ?? [],
  );
  const [followedArtistMeta, setFollowedArtistMeta] = useState<Record<string, FollowedArtistRef>>(
    () => initialSnapshot?.followedArtistMeta ?? {},
  );
  const [history, setHistory] = useState<HistoryItem[]>(
    () => initialSnapshot?.history ?? [],
  );

  // Navigation stack
  const [navStack, setNavStack] = useState<ViewMode[]>([{ type: 'home' }]);
  const [navIndex, setNavIndex] = useState(0);
  const currentView = navStack[navIndex] ?? { type: 'home' };

  const navigateTo = useCallback(
    (view: ViewMode) => {
      setNavStack((prev) => [...prev.slice(0, navIndex + 1), view]);
      setNavIndex((prev) => prev + 1);
    },
    [navIndex],
  );

  const canGoBack = navIndex > 0;
  const canGoForward = navIndex < navStack.length - 1;

  // Sidebar & Filters
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileLibraryOpen, setMobileLibraryOpen] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState<'all' | 'playlists' | 'artists'>('all');
  const [librarySearch, setLibrarySearch] = useState('');
  const [librarySort, setLibrarySort] = useState<'recent' | 'alpha'>('recent');
  const [homeChip, setHomeChip] = useState<'all' | 'music' | 'playlists'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGenre, setSelectedGenre] = useState<string | null>(null);
  const [playlistFilterText, setPlaylistFilterText] = useState('');

  // Remote live catalog search & dynamic album hydration
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pageSearchInputRef = useRef<HTMLInputElement>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [remoteSearch, setRemoteSearch] = useState<{
    query: string;
    tracks: Track[];
    artists: Array<{ id: string; name: string; coverUrl: string; monthlyListeners: number; genre?: string }>;
    albums: Array<{
      id: string;
      name: string;
      artist: string;
      coverUrl: string;
      year?: number;
      reissueYear?: number;
      recordType?: ReleaseType;
      releaseDate?: string;
    }>;
    playlists: Array<{ id: string; name: string; owner: string; coverUrl: string; trackCount: number }>;
  }>({ query: '', tracks: [], artists: [], albums: [], playlists: [] });
  const [lyricsByTrackId, setLyricsByTrackId] = useState<
    Record<
      string,
      { loading?: boolean; synced?: boolean; lines: LyricLine[]; plainLines: string[] }
    >
  >({});
  const [dynamicAlbums, setDynamicAlbums] = useState<
    Record<
      string,
      {
        id?: string;
        name: string;
        artist: string;
        coverUrl: string;
        year?: number;
        reissueYear?: number;
        releaseDate?: string;
        recordType?: ReleaseType;
        label?: string;
        genres?: string[];
        copyright?: string;
        tracks: Track[];
      }
    >
  >({});
  const [dynamicArtists, setDynamicArtists] = useState<
    Record<
      string,
      {
        id?: string;
        name: string;
        coverUrl: string;
        monthlyListeners: number;
        bio?: string;
        description?: string;
        genres?: string[];
        wikiUrl?: string;
        tracks: Track[];
        albums: Array<{
          id: string;
          name: string;
          artist: string;
          coverUrl: string;
          year?: number;
          reissueYear?: number;
          recordType?: ReleaseType;
          releaseDate?: string;
        }>;
        playlists?: SearchPlaylistResult[];
      }
    >
  >({});
  const [artistDiscogFilter, setArtistDiscogFilter] = useState<
    'all' | 'album' | 'single_ep' | 'live' | 'compile'
  >('all');
  const [artistInfoByName, setArtistInfoByName] = useState<Record<string, ArtistBioMetadata>>({});
  const [recommendedStyles, setRecommendedStyles] = useState<RecommendedStyleGroup[]>([]);
  const [loadingRecommendedStyles, setLoadingRecommendedStyles] = useState(false);
  const [extraStyleFilter, setExtraStyleFilter] = useState<string>('');
  const [newReleases, setNewReleases] = useState<NewReleaseItem[]>([]);
  const [loadingNewReleases, setLoadingNewReleases] = useState(false);
  const [loadingEntity, setLoadingEntity] = useState(false);

  // Radio Stations State
  const [radioStations, setRadioStations] = useState<RadioStation[]>([]);
  const [loadingRadio, setLoadingRadio] = useState(false);
  const [radioQuery, setRadioQuery] = useState('');
  const [radioTag, setRadioTag] = useState('all');
  const [radioCountry, setRadioCountry] = useState<'ES' | 'ALL' | 'FAV'>('ES');
  const radioSearchInputRef = useRef<HTMLInputElement>(null);

  // Podcasts State
  const [podcasts, setPodcasts] = useState<PodcastShow[]>([]);
  const [loadingPodcasts, setLoadingPodcasts] = useState(false);
  const [podcastQuery, setPodcastQuery] = useState('');
  const [podcastGenre, setPodcastGenre] = useState('all');
  const podcastSearchInputRef = useRef<HTMLInputElement>(null);
  const [podcastDetails, setPodcastDetails] = useState<
    Record<string, { podcast: PodcastShow; episodes: PodcastEpisode[] }>
  >({});
  const [loadingPodcastDetail, setLoadingPodcastDetail] = useState(false);

  // Playback State
  const [currentTrackId, setCurrentTrackId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [volume, setVolume] = useState(0.78);
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [playbackContext, setPlaybackContext] = useState<Track[]>([]);
  const [queue, setQueue] = useState<Track[]>([]);
  const [audioQuality, setAudioQuality] = useState<AudioQuality>('high');
  const [sleepMinutesLeft, setSleepMinutesLeft] = useState<number | null>(null);

  // Right Drawer, Equalizer, Fullscreen & Modals
  const [activeDrawer, setActiveDrawer] = useState<RightDrawerTab>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 1280 ? 'nowPlaying' : null,
  );
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [eqPreset, setEqPreset] = useState<EqualizerPreset>('flat');
  const [eqBands, setEqBands] = useState<EqBands>(EQ_PRESETS.flat.bands);
  const [playlistModal, setPlaylistModal] = useState<
    { mode: 'create' } | { mode: 'edit'; playlist: Playlist } | null
  >(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [githubZipModalOpen, setGithubZipModalOpen] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [githubZipError, setGithubZipError] = useState<string | null>(null);
  const [zipBlobUrl, setZipBlobUrl] = useState<string | null>(null);
  const [zipSizeMb, setZipSizeMb] = useState<string | null>(null);
  const [zipLinkCopied, setZipLinkCopied] = useState(false);

  // Firebase Auth
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [cloudSynced, setCloudSynced] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 3000);
  }, []);

  useEffect(() => {
    return () => {
      if (zipBlobUrl) {
        URL.revokeObjectURL(zipBlobUrl);
      }
    };
  }, [zipBlobUrl]);

  const triggerBlobDownload = useCallback((url: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = 'auralis-github.zip';
    link.rel = 'noopener noreferrer';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    window.setTimeout(() => {
      if (link.parentNode) {
        link.parentNode.removeChild(link);
      }
    }, 1000);
  }, []);

  const handleDownloadGithubZip = useCallback(async () => {
    setDownloadingZip(true);
    setGithubZipError(null);
    try {
      const response = await fetch(apiUrl('/api/export/github-zip'), { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`No se pudo generar el ZIP (${response.status})`);
      }
      const blob = await response.blob();
      if (!blob || blob.size === 0) {
        throw new Error('El archivo ZIP recibido está vacío');
      }
      const url = URL.createObjectURL(blob);
      setZipBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      setZipSizeMb((blob.size / (1024 * 1024)).toFixed(1));
      triggerBlobDownload(url);
      showToast('ZIP preparado: auralis-github.zip');
    } catch (err) {
      setGithubZipError(
        err instanceof Error
          ? err.message
          : 'El navegador bloqueó la descarga automática. Usa el enlace directo de abajo.',
      );
    } finally {
      setDownloadingZip(false);
    }
  }, [showToast, triggerBlobDownload]);

  const handleOpenGithubZipModal = useCallback(() => {
    setGithubZipModalOpen(true);
    setZipLinkCopied(false);
    void handleDownloadGithubZip();
  }, [handleDownloadGithubZip]);

  const handleCopyZipLink = useCallback(async () => {
    const directUrl =
      typeof window !== 'undefined'
        ? `${window.location.origin}/api/export/github-zip`
        : '/api/export/github-zip';
    try {
      await navigator.clipboard.writeText(directUrl);
      setZipLinkCopied(true);
      showToast('Enlace de descarga copiado');
      window.setTimeout(() => setZipLinkCopied(false), 2500);
    } catch {
      showToast('Selecciona y copia el enlace manualmente');
    }
  }, [showToast]);

  // Local persistence
  useEffect(() => {
    try {
      const customTracks = Object.values(tracksById).filter(
        (t) => t.source !== 'catalog' && !t.id.startsWith('cat_'),
      );
      window.localStorage.setItem(
        LOCAL_STORAGE_KEY,
        JSON.stringify({
          customTracks,
          playlists,
          favoriteIds,
          favoriteRadios,
          followedArtists,
          followedArtistMeta,
          history: history.slice(0, 40),
        } satisfies LocalSnapshot),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [tracksById, playlists, favoriteIds, favoriteRadios, followedArtists, followedArtistMeta, history]);

  // Sleep timer countdown
  useEffect(() => {
    if (sleepMinutesLeft === null) return;
    const id = window.setInterval(() => {
      setSleepMinutesLeft((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          audioEngine.pause();
          setIsPlaying(false);
          showToast('Temporizador finalizado — reproducción pausada');
          return null;
        }
        return prev - 1;
      });
    }, 60000);
    return () => window.clearInterval(id);
  }, [sleepMinutesLeft, showToast]);

  // Firebase Auth & Firestore Hydration
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFbUser(user);
      setAuthReady(true);
      if (!user) {
        setCloudSynced(false);
        return;
      }

      try {
        const prefs = await ensureUserProfile(user.uid, user.displayName || user.email || 'Oyente');
        if (prefs) {
          setVolume(prefs.volume);
          audioEngine.setVolume(prefs.volume);
          setShuffle(prefs.shuffle);
          setRepeatMode(prefs.repeatMode);
        }

        const cloud = await loadUserLibrary(user.uid);
        if (cloud.savedTracks.length > 0) {
          setTracksById((prev) => {
            const next = { ...prev };
            for (const t of cloud.savedTracks) next[t.id] = t;
            return next;
          });
        }
        if (cloud.playlists.length > 0) {
          setPlaylists((prev) => {
            const merged = new Map<string, Playlist>();
            for (const p of prev) merged.set(p.id, p);
            for (const p of cloud.playlists) merged.set(p.id, p);
            return Array.from(merged.values());
          });
        }
        if (cloud.favoriteIds.length > 0) {
          setFavoriteIds((prev) => Array.from(new Set([...prev, ...cloud.favoriteIds])));
        }
        if (cloud.favoriteRadios.length > 0) {
          setFavoriteRadios((prev) => {
            const merged = new Map<string, RadioStation>();
            for (const s of prev) merged.set(s.id, s);
            for (const s of cloud.favoriteRadios) merged.set(s.id, s);
            return Array.from(merged.values());
          });
        }
        if (cloud.history.length > 0) {
          setHistory(cloud.history);
        }
        setCloudSynced(true);
      } catch (err) {
        console.error('Error hydrating Firestore library:', err);
      }
    });
    return unsub;
  }, []);

  const currentTrack = currentTrackId ? tracksById[currentTrackId] ?? null : null;
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const followedArtistsSet = useMemo(() => new Set(followedArtists), [followedArtists]);

  const fetchedLyricsIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!currentTrack || currentTrack.source === 'radio' || currentTrack.source === 'podcast') {
      return;
    }
    const trackId = currentTrack.id;
    if (currentTrack.lyrics && currentTrack.lyrics.length > 0) return;
    if (fetchedLyricsIdsRef.current.has(trackId)) return;

    fetchedLyricsIdsRef.current.add(trackId);
    setLyricsByTrackId((prev) => ({
      ...prev,
      [trackId]: { loading: true, synced: false, lines: [], plainLines: [] },
    }));

    const durSec =
      currentTrack.durationMs > 0 ? Math.round(currentTrack.durationMs / 1000) : undefined;
    fetchLyrics(currentTrack.title, currentTrack.artist, currentTrack.album, durSec)
      .then((data) => {
        setLyricsByTrackId((prev) => ({
          ...prev,
          [trackId]: {
            loading: false,
            synced: Boolean(data.synced),
            lines: data.lines,
            plainLines: data.plainLines,
          },
        }));
      })
      .catch(() => {
        setLyricsByTrackId((prev) => ({
          ...prev,
          [trackId]: { loading: false, synced: false, lines: [], plainLines: [] },
        }));
      });
  }, [currentTrack?.id]);

  // Hydrate artist bio/artwork for RightPanel About the Artist card
  useEffect(() => {
    if (!currentTrack || currentTrack.source === 'radio' || currentTrack.source === 'podcast') {
      return;
    }
    const artistName = normalizePrimaryArtistName(currentTrack.artist);
    if (!artistName || GENERIC_ARTIST_NAMES.has(artistName.toLowerCase())) return;
    if (artistInfoByName[artistName]) return;

    let cancelled = false;
    fetchArtistInfo(artistName)
      .then((info) => {
        if (!cancelled && info) {
          setArtistInfoByName((prev) => ({ ...prev, [artistName]: info }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, artistInfoByName]);

  const favoriteTracks = useMemo(
    () => favoriteIds.map((id) => tracksById[id]).filter((t): t is Track => Boolean(t)),
    [favoriteIds, tracksById],
  );

  const playbackRef = useRef({
    currentTrackId,
    playbackContext,
    queue,
    shuffle,
    repeatMode,
    fbUser,
  });
  playbackRef.current = {
    currentTrackId,
    playbackContext,
    queue,
    shuffle,
    repeatMode,
    fbUser,
  };

  const playTrackNow = useCallback((track: Track, contextList?: Track[]) => {
    setTracksById((prev) => (prev[track.id] ? prev : { ...prev, [track.id]: track }));
    if (contextList && contextList.length > 0) {
      setPlaybackContext(contextList);
    }
    setCurrentTrackId(track.id);
    setIsPlaying(true);
    setPositionSec(0);
    setDurationSec(track.isLive ? 0 : Math.max(10, Math.round(track.durationMs / 1000)));
    void audioEngine.playTrack(track);

    const entry: HistoryItem = {
      id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      coverUrl: track.coverUrl,
      playedAtMs: Date.now(),
    };
    setHistory((prev) => [entry, ...prev].slice(0, 40));
    if (playbackRef.current.fbUser) {
      void recordHistoryToFirestore(playbackRef.current.fbUser.uid, entry);
    }
  }, []);

  const handleNextTrack = useCallback(() => {
    const state = playbackRef.current;
    if (state.repeatMode === 'one' && state.currentTrackId) {
      const curr = tracksById[state.currentTrackId];
      if (curr) {
        playTrackNow(curr, state.playbackContext);
        return;
      }
    }

    if (state.queue.length > 0) {
      const [nextFromQueue, ...restQueue] = state.queue;
      setQueue(restQueue);
      playTrackNow(nextFromQueue, state.playbackContext);
      return;
    }

    const list = state.playbackContext;
    if (list.length === 0) {
      setIsPlaying(false);
      return;
    }

    if (state.shuffle) {
      const candidates = list.filter((t) => t.id !== state.currentTrackId);
      const pool = candidates.length > 0 ? candidates : list;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      if (pick) playTrackNow(pick, list);
      return;
    }

    const idx = list.findIndex((t) => t.id === state.currentTrackId);
    const nextIdx = idx + 1;
    if (nextIdx < list.length) {
      playTrackNow(list[nextIdx], list);
    } else if (state.repeatMode === 'all') {
      playTrackNow(list[0], list);
    } else {
      setIsPlaying(false);
    }
  }, [playTrackNow, tracksById]);

  const handlePrevTrack = useCallback(() => {
    if (!currentTrack?.isLive && positionSec > 4) {
      audioEngine.seek(0);
      setPositionSec(0);
      return;
    }
    const list = playbackContext;
    if (list.length === 0) return;
    const idx = list.findIndex((t) => t.id === currentTrackId);
    const prevIdx = idx > 0 ? idx - 1 : list.length - 1;
    playTrackNow(list[prevIdx], list);
  }, [currentTrack?.isLive, positionSec, playbackContext, currentTrackId, playTrackNow]);

  useEffect(() => {
    audioEngine.setCallbacks(
      (pos, dur) => {
        setPositionSec(pos);
        setDurationSec(dur);
      },
      () => {
        handleNextTrack();
      },
      (msg) => {
        setIsPlaying(false);
        showToast(msg);
      },
    );
  }, [handleNextTrack, showToast]);

  const handleTogglePlay = useCallback(() => {
    if (!currentTrack) return;
    if (isPlaying) {
      audioEngine.pause();
      setIsPlaying(false);
    } else {
      if (audioEngine.hasLoadedTrack(currentTrack.id)) {
        audioEngine.resume(currentTrack, positionSec);
      } else {
        void audioEngine.playTrack(currentTrack, positionSec);
      }
      setIsPlaying(true);
    }
  }, [currentTrack, isPlaying, positionSec]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.code === 'Escape' && fullscreenOpen) {
        setFullscreenOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleTogglePlay, fullscreenOpen]);

  const mediaControlsRef = useRef({
    currentTrack,
    isPlaying,
    positionSec,
    durationSec,
    playTrackNow,
    handleTogglePlay,
    handleNextTrack,
    handlePrevTrack,
  });
  mediaControlsRef.current = {
    currentTrack,
    isPlaying,
    positionSec,
    durationSec,
    playTrackNow,
    handleTogglePlay,
    handleNextTrack,
    handlePrevTrack,
  };

  // Lock-screen & background OS Media Session controls + metadata
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    if (!currentTrack) {
      ms.metadata = null;
      ms.playbackState = 'none';
      return;
    }

    const resolveArtworkUrl = (raw?: string) => {
      try {
        return new URL(raw || '/pwa-512x512.png', window.location.origin).href;
      } catch {
        return `${window.location.origin}/pwa-512x512.png`;
      }
    };

    const artUrl = resolveArtworkUrl(currentTrack.coverUrl);
    if (typeof MediaMetadata !== 'undefined') {
      ms.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album || 'Auralis',
        artwork: [
          { src: artUrl, sizes: '512x512', type: 'image/jpeg' },
          { src: `${window.location.origin}/pwa-192x192.png`, sizes: '192x192', type: 'image/png' },
        ],
      });
    }
    ms.playbackState = isPlaying ? 'playing' : 'paused';

    const safeSetAction = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Ignore unsupported actions on specific browsers
      }
    };

    safeSetAction('play', () => {
      const s = mediaControlsRef.current;
      if (!s.currentTrack) return;
      if (audioEngine.hasLoadedTrack(s.currentTrack.id)) {
        audioEngine.resume(s.currentTrack, s.positionSec);
      } else {
        void audioEngine.playTrack(s.currentTrack, s.positionSec);
      }
      setIsPlaying(true);
    });
    safeSetAction('pause', () => {
      audioEngine.pause();
      setIsPlaying(false);
    });
    safeSetAction('stop', () => {
      audioEngine.pause();
      setIsPlaying(false);
    });
    safeSetAction('previoustrack', () => {
      mediaControlsRef.current.handlePrevTrack();
    });
    safeSetAction('nexttrack', () => {
      mediaControlsRef.current.handleNextTrack();
    });
    safeSetAction('seekto', (details) => {
      const s = mediaControlsRef.current;
      if (!s.currentTrack || s.currentTrack.isLive || details.seekTime === undefined) return;
      audioEngine.seek(details.seekTime);
      setPositionSec(details.seekTime);
    });
    safeSetAction('seekbackward', (details) => {
      const s = mediaControlsRef.current;
      if (!s.currentTrack || s.currentTrack.isLive) return;
      const nextPos = Math.max(0, s.positionSec - (details.seekOffset || 10));
      audioEngine.seek(nextPos);
      setPositionSec(nextPos);
    });
    safeSetAction('seekforward', (details) => {
      const s = mediaControlsRef.current;
      if (!s.currentTrack || s.currentTrack.isLive) return;
      const nextPos = Math.min(s.durationSec, s.positionSec + (details.seekOffset || 10));
      audioEngine.seek(nextPos);
      setPositionSec(nextPos);
    });
  }, [currentTrack, isPlaying]);

  // Bridge native Android media notification buttons to React playback controls
  useEffect(() => {
    const win = window as unknown as {
      __sonoraMediaAction?: (action: string) => void;
    };
    win.__sonoraMediaAction = (action: string) => {
      const s = mediaControlsRef.current;
      if (action === 'toggle') {
        s.handleTogglePlay();
      } else if (action === 'play') {
        if (!s.isPlaying) s.handleTogglePlay();
      } else if (action === 'pause') {
        if (s.isPlaying) s.handleTogglePlay();
      } else if (action === 'next') {
        s.handleNextTrack();
      } else if (action === 'prev') {
        s.handlePrevTrack();
      }
    };
    return () => {
      delete win.__sonoraMediaAction;
    };
  }, []);

  useEffect(() => {
    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof navigator.mediaSession.setPositionState !== 'function'
    ) {
      return;
    }
    if (!currentTrack || currentTrack.isLive || durationSec <= 0) {
      try {
        navigator.mediaSession.setPositionState();
      } catch {
        // Ignore
      }
      return;
    }
    try {
      navigator.mediaSession.setPositionState({
        duration: Math.max(1, durationSec),
        playbackRate: isPlaying ? 1 : 0,
        position: Math.max(0, Math.min(durationSec, positionSec)),
      });
    } catch {
      // Ignore invalid position state on transitional frames
    }
  }, [currentTrack, isPlaying, durationSec, Math.floor(positionSec)]);

  const favoriteRadioSet = useMemo(
    () => new Set(favoriteRadios.map((s) => s.id)),
    [favoriteRadios],
  );

  const handleToggleFavoriteRadio = useCallback(
    (station: RadioStation) => {
      const exists = favoriteRadioSet.has(station.id);
      setFavoriteRadios((prev) =>
        exists
          ? prev.filter((s) => s.id !== station.id)
          : [station, ...prev.filter((s) => s.id !== station.id)],
      );
      showToast(
        exists
          ? `${station.name} quitada de emisoras favoritas`
          : `${station.name} guardada en emisoras favoritas`,
      );
      if (fbUser) {
        if (exists) void deleteFavoriteRadioFromFirestore(fbUser.uid, station.id);
        else void saveFavoriteRadioToFirestore(fbUser.uid, station);
      }
    },
    [favoriteRadioSet, fbUser, showToast],
  );

  const handleToggleFavorite = useCallback(
    (track: Track) => {
      if (track.source === 'radio') {
        const matched =
          favoriteRadios.find((s) => s.id === track.id) ||
          radioStations.find((s) => s.id === track.id);
        if (matched) {
          handleToggleFavoriteRadio(matched);
          return;
        }
        let rawStream = track.previewUrl || '';
        try {
          if (rawStream.includes('/api/radio/stream?url=')) {
            const u = new URL(rawStream, window.location.origin);
            rawStream = u.searchParams.get('url') || rawStream;
          }
        } catch {
          // Keep raw previewUrl
        }
        handleToggleFavoriteRadio({
          id: track.id,
          name: track.title,
          streamUrl: rawStream,
          coverUrl: track.coverUrl,
          country: track.artist.split(' · ')[0] || 'España',
          countryCode: 'ES',
          tags: [track.genre || 'Radio'],
          bitrate: 128,
          codec: 'MP3',
          dialLabel: track.subtitle?.split(' · ').slice(0, 3).join(' · '),
        });
        return;
      }

      setTracksById((prev) => (prev[track.id] ? prev : { ...prev, [track.id]: track }));
      const nextLiked = !favoriteSet.has(track.id);
      setFavoriteIds((prev) =>
        nextLiked
          ? [track.id, ...prev.filter((id) => id !== track.id)]
          : prev.filter((id) => id !== track.id),
      );
      showToast(
        nextLiked
          ? `Añadida a Canciones que te gustan`
          : `Quitada de Canciones que te gustan`,
      );
      if (fbUser) void saveTrackToFirestore(fbUser.uid, track, nextLiked);
    },
    [favoriteSet, favoriteRadios, radioStations, handleToggleFavoriteRadio, fbUser, showToast],
  );

  const handleToggleFollowArtist = useCallback(
    (artistName: string) => {
      const clean = normalizePrimaryArtistName(artistName);
      if (!clean || GENERIC_ARTIST_NAMES.has(clean.toLowerCase())) return;
      const key = clean.toLowerCase();
      const exists = followedArtistsSet.has(clean);
      setFollowedArtists((prev) =>
        exists ? prev.filter((a) => a !== clean) : [clean, ...prev.filter((a) => a !== clean)],
      );

      if (exists) {
        setFollowedArtistMeta((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      } else {
        const dyn = dynamicArtists[clean];
        const info = artistInfoByName[clean];
        const matchingTracks = Object.values(tracksById).filter(
          (t) =>
            t.source !== 'radio' &&
            t.source !== 'podcast' &&
            normalizePrimaryArtistName(t.artist).toLowerCase() === key,
        );
        const viewId =
          currentView.type === 'artist' &&
          normalizePrimaryArtistName(currentView.artistName).toLowerCase() === key
            ? currentView.artistId
            : undefined;
        const resolvedId = dyn?.id || viewId;
        const genres = Array.from(
          new Set([
            ...(dyn?.genres ?? []),
            ...(info?.genres ?? []),
            ...matchingTracks
              .map((t) => t.genre)
              .filter((g) => g && g !== 'Catálogo' && g !== 'Importado'),
          ]),
        ).slice(0, 5);
        const knownTitles = Array.from(
          new Set(
            [
              ...(dyn?.tracks.slice(0, 6).map((t) => t.title) ?? []),
              ...(dyn?.albums.slice(0, 4).map((a) => a.name) ?? []),
              ...matchingTracks.slice(0, 6).flatMap((t) => [t.title, t.album]),
            ].filter((s) => s && s.trim().length > 1 && s !== 'Sencillo'),
          ),
        ).slice(0, 12);

        setFollowedArtistMeta((prev) => ({
          ...prev,
          [key]: {
            name: clean,
            id: resolvedId || prev[key]?.id,
            genres: genres.length > 0 ? genres : prev[key]?.genres,
            knownTitles: knownTitles.length > 0 ? knownTitles : prev[key]?.knownTitles,
          },
        }));
      }

      showToast(
        exists ? `Dejaste de seguir a ${clean}` : `Siguiendo a ${clean}`,
      );
    },
    [followedArtistsSet, dynamicArtists, artistInfoByName, tracksById, currentView, showToast],
  );

  const handleAddToQueue = useCallback(
    (track: Track) => {
      setTracksById((prev) => (prev[track.id] ? prev : { ...prev, [track.id]: track }));
      setQueue((prev) => [...prev, track]);
      showToast(`Añadida a la cola`);
    },
    [showToast],
  );

  const handleMoveQueueItem = useCallback((fromIdx: number, toIdx: number) => {
    setQueue((prev) => {
      if (toIdx < 0 || toIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, item);
      return copy;
    });
  }, []);

  const handleAddToPlaylist = useCallback(
    (playlistId: string, track: Track) => {
      setTracksById((prev) => (prev[track.id] ? prev : { ...prev, [track.id]: track }));
      let updatedPl: Playlist | null = null;
      setPlaylists((prev) =>
        prev.map((pl) => {
          if (pl.id !== playlistId) return pl;
          if (pl.trackIds.includes(track.id)) return pl;
          updatedPl = { ...pl, trackIds: [...pl.trackIds, track.id] };
          return updatedPl;
        }),
      );
      showToast(`Añadida a la playlist`);
      if (fbUser) {
        void saveTrackToFirestore(fbUser.uid, track, favoriteSet.has(track.id));
        if (updatedPl) void savePlaylistToFirestore(fbUser.uid, updatedPl);
      }
    },
    [fbUser, favoriteSet, showToast],
  );

  const handleRemoveFromPlaylist = useCallback(
    (playlistId: string, trackId: string) => {
      let updatedPl: Playlist | null = null;
      setPlaylists((prev) =>
        prev.map((pl) => {
          if (pl.id !== playlistId) return pl;
          updatedPl = { ...pl, trackIds: pl.trackIds.filter((id) => id !== trackId) };
          return updatedPl;
        }),
      );
      if (fbUser && updatedPl) void savePlaylistToFirestore(fbUser.uid, updatedPl);
    },
    [fbUser],
  );

  const handleSavePlaylistModal = useCallback(
    (name: string, description: string) => {
      if (!playlistModal) return;
      if (playlistModal.mode === 'create') {
        const newPl: Playlist = {
          id: `pl_${Date.now()}`,
          name,
          description: description || 'Playlist personalizada creada en Auralis.',
          coverUrl: BUNDLED_COVERS[playlists.length % BUNDLED_COVERS.length] || '',
          source: 'local',
          trackIds: [],
          createdAtMs: Date.now(),
        };
        setPlaylists((prev) => [newPl, ...prev]);
        navigateTo({ type: 'playlist', playlistId: newPl.id });
        showToast(`Playlist "${name}" creada`);
        if (fbUser) void savePlaylistToFirestore(fbUser.uid, newPl);
      } else {
        const updated: Playlist = {
          ...playlistModal.playlist,
          name,
          description,
        };
        setPlaylists((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
        showToast(`Playlist "${name}" actualizada`);
        if (fbUser) void savePlaylistToFirestore(fbUser.uid, updated);
      }
      setPlaylistModal(null);
    },
    [playlistModal, playlists.length, navigateTo, showToast, fbUser],
  );

  const handleDeletePlaylist = useCallback(
    (playlistId: string) => {
      setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
      navigateTo({ type: 'home' });
      showToast('Playlist eliminada');
      if (fbUser) void deletePlaylistFromFirestore(fbUser.uid, playlistId);
    },
    [navigateTo, showToast, fbUser],
  );

  const handleImportComplete = useCallback(
    async ({
      playlists: importedPlaylists,
      likedTracks,
      allTracks,
    }: {
      playlists: Playlist[];
      likedTracks: Track[];
      allTracks: Track[];
    }) => {
      setTracksById((prev) => {
        const next = { ...prev };
        for (const t of allTracks) next[t.id] = t;
        for (const t of likedTracks) next[t.id] = t;
        return next;
      });

      if (importedPlaylists.length > 0) {
        setPlaylists((prev) => {
          const map = new Map<string, Playlist>();
          for (const p of importedPlaylists) map.set(p.id, p);
          for (const p of prev) if (!map.has(p.id)) map.set(p.id, p);
          return Array.from(map.values());
        });
      }

      if (likedTracks.length > 0) {
        const likedIds = likedTracks.map((t) => t.id);
        setFavoriteIds((prev) => Array.from(new Set([...likedIds, ...prev])));
      }

      if (fbUser) {
        const likedSet = new Set(likedTracks.map((t) => t.id));
        for (const pl of importedPlaylists) {
          await savePlaylistToFirestore(fbUser.uid, pl);
        }
        for (const t of allTracks.slice(0, 120)) {
          await saveTrackToFirestore(
            fbUser.uid,
            t,
            likedSet.has(t.id) || favoriteSet.has(t.id),
          );
        }
      }

      showToast(
        `Biblioteca actualizada: ${importedPlaylists.length} listas y ${likedTracks.length} favoritos añadidos.`,
      );
    },
    [fbUser, favoriteSet, showToast],
  );

  const handleGoogleSignIn = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
      showToast('Sesión sincronizada en la nube');
    } catch (err) {
      console.error('Google Sign-In failed:', err);
    }
  };

  const handleGoogleSignOut = async () => {
    await signOut(auth);
    showToast('Sesión en la nube cerrada');
  };

  // Derived data
  const allKnownTracks = useMemo(() => Object.values(tracksById), [tracksById]);

  const albumsMap = useMemo(() => {
    const map = new Map<
      string,
      { name: string; artist: string; coverUrl: string; year?: number; tracks: Track[] }
    >();
    for (const t of allKnownTracks) {
      const existing = map.get(t.album);
      if (existing) {
        existing.tracks.push(t);
        if (!existing.year && t.year) existing.year = t.year;
      } else {
        map.set(t.album, {
          name: t.album,
          artist: t.artist,
          coverUrl: t.coverUrl,
          year: t.year,
          tracks: [t],
        });
      }
    }
    return map;
  }, [allKnownTracks]);

  const libraryArtists = useMemo(() => {
    const map = new Map<
      string,
      { name: string; coverUrl: string; isFollowed: boolean; trackCount: number }
    >();

    for (const raw of followedArtists) {
      const name = normalizePrimaryArtistName(raw);
      const key = name.toLowerCase();
      if (!name || GENERIC_ARTIST_NAMES.has(key) || map.has(key)) continue;
      const trackCover = Object.values(tracksById).find(
        (t) =>
          t.source !== 'radio' &&
          t.source !== 'podcast' &&
          normalizePrimaryArtistName(t.artist).toLowerCase() === key &&
          t.coverUrl,
      )?.coverUrl;
      const cachedCover =
        dynamicArtists[name]?.coverUrl || artistInfoByName[name]?.coverUrl || trackCover || '';
      map.set(key, {
        name,
        coverUrl: cachedCover,
        isFollowed: true,
        trackCount: 0,
      });
    }

    return Array.from(map.values());
  }, [followedArtists, tracksById, dynamicArtists, artistInfoByName]);

  const sidebarPlaylists = useMemo(() => {
    let list = playlists;
    const q = librarySearch.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.spotifyOwner || '').toLowerCase().includes(q),
      );
    }
    if (librarySort === 'alpha') {
      return [...list].sort((a, b) => a.name.localeCompare(b.name, 'es'));
    }
    return list;
  }, [playlists, librarySearch, librarySort]);

  const sidebarArtists = useMemo(() => {
    let list = libraryArtists;
    const q = librarySearch.trim().toLowerCase();
    if (q) {
      list = list.filter((a) => a.name.toLowerCase().includes(q));
    }
    if (librarySort === 'alpha') {
      return [...list].sort((a, b) => a.name.localeCompare(b.name, 'es'));
    }
    return list;
  }, [libraryArtists, librarySearch, librarySort]);

  // Load recommended playlists by musical style for Home
  useEffect(() => {
    let cancelled = false;
    setLoadingRecommendedStyles(true);
    fetchRecommendedStyles()
      .then((styles) => {
        if (!cancelled) setRecommendedStyles(styles);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingRecommendedStyles(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep followedArtistMeta enriched with exact IDs, genres & known titles to disambiguate homonyms
  useEffect(() => {
    if (followedArtists.length === 0) return;
    setFollowedArtistMeta((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const raw of followedArtists) {
        const clean = normalizePrimaryArtistName(raw) || raw.trim();
        const key = clean.toLowerCase();
        if (!clean || !key) continue;
        const dyn = dynamicArtists[clean];
        const info = artistInfoByName[clean];
        const existing = prev[key];
        const nextId = dyn?.id || existing?.id;
        const nextGenres =
          (dyn?.genres?.length ? dyn.genres : info?.genres) || existing?.genres;
        const dynTitles = dyn
          ? [
              ...dyn.tracks.slice(0, 6).map((t) => t.title),
              ...dyn.albums.slice(0, 4).map((a) => a.name),
            ].filter((s) => s && s.trim().length > 1)
          : [];
        const nextTitles = dynTitles.length > 0 ? dynTitles : existing?.knownTitles;

        if (
          !existing ||
          (nextId && existing.id !== nextId) ||
          ((nextGenres?.length ?? 0) > (existing.genres?.length ?? 0)) ||
          ((nextTitles?.length ?? 0) > (existing.knownTitles?.length ?? 0))
        ) {
          next[key] = {
            name: clean,
            id: nextId,
            genres: nextGenres?.slice(0, 5),
            knownTitles: nextTitles?.slice(0, 12),
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [followedArtists, dynamicArtists, artistInfoByName]);

  const releaseArtistRefs = useMemo<FollowedArtistRef[]>(() => {
    return followedArtists
      .slice(0, 10)
      .map((raw) => normalizePrimaryArtistName(raw) || raw.trim())
      .filter(Boolean)
      .map((clean) => {
        const key = clean.toLowerCase();
        const meta = followedArtistMeta[key];
        const dyn = dynamicArtists[clean];
        const info = artistInfoByName[clean];
        const localTracks = allKnownTracks.filter(
          (t) =>
            t.source !== 'radio' &&
            t.source !== 'podcast' &&
            normalizePrimaryArtistName(t.artist).toLowerCase() === key,
        );
        const genres = Array.from(
          new Set([
            ...(meta?.genres ?? []),
            ...(dyn?.genres ?? []),
            ...(info?.genres ?? []),
            ...localTracks
              .map((t) => t.genre)
              .filter((g) => g && g !== 'Catálogo' && g !== 'Importado'),
          ]),
        ).slice(0, 5);
        const knownTitles = Array.from(
          new Set(
            [
              ...(meta?.knownTitles ?? []),
              ...(dyn?.tracks.slice(0, 6).map((t) => t.title) ?? []),
              ...(dyn?.albums.slice(0, 4).map((a) => a.name) ?? []),
              ...localTracks.slice(0, 6).flatMap((t) => [t.title, t.album]),
            ].filter((s) => s && s.trim().length > 1 && s !== 'Sencillo'),
          ),
        ).slice(0, 12);
        return {
          name: clean,
          id: dyn?.id || meta?.id,
          genres,
          knownTitles,
        };
      });
  }, [followedArtists, followedArtistMeta, dynamicArtists, artistInfoByName, allKnownTracks]);

  // Load New Releases for Home strictly from explicitly followed artists
  const releaseSeedArtistsKey = useMemo(
    () =>
      releaseArtistRefs
        .map(
          (r) =>
            `${r.name}#${r.id || ''}:${(r.knownTitles || []).slice(0, 3).join(',')}`,
        )
        .join('|'),
    [releaseArtistRefs],
  );

  const releaseArtistRefsRef = useRef<FollowedArtistRef[]>(releaseArtistRefs);
  releaseArtistRefsRef.current = releaseArtistRefs;

  useEffect(() => {
    const refs = releaseArtistRefsRef.current;
    if (refs.length === 0) {
      setNewReleases([]);
      setLoadingNewReleases(false);
      return;
    }
    const controller = new AbortController();
    setLoadingNewReleases(true);
    fetchNewReleases(
      refs.map((r) => r.name),
      [],
      controller.signal,
      refs,
    )
      .then((items) => {
        if (!controller.signal.aborted) {
          setNewReleases(items);
        }
      })
      .catch((err) => {
        if ((err as Error)?.name !== 'AbortError' && !controller.signal.aborted) {
          setNewReleases([]);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingNewReleases(false);
        }
      });
    return () => {
      controller.abort();
    };
  }, [releaseSeedArtistsKey]);

  const activeSearchTerm = (searchQuery.trim() || selectedGenre || '').trim();

  useEffect(() => {
    if (!activeSearchTerm) {
      setIsSearching(false);
      setRemoteSearch({ query: '', tracks: [], artists: [], albums: [], playlists: [] });
      return;
    }

    const controller = new AbortController();
    setIsSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const data = await searchCatalog(activeSearchTerm, controller.signal);
        const fetchedTracks = data.tracks;
        const fetchedArtists = data.artists;
        const fetchedAlbums = data.albums;
        const fetchedPlaylists = data.playlists;

        if (fetchedTracks.length > 0) {
          setTracksById((prev) => {
            const next = { ...prev };
            for (const t of fetchedTracks) {
              if (!next[t.id]) next[t.id] = t;
            }
            return next;
          });
        }
        setRemoteSearch({
          query: activeSearchTerm,
          tracks: fetchedTracks,
          artists: fetchedArtists,
          albums: fetchedAlbums,
          playlists: fetchedPlaylists,
        });
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setRemoteSearch({
            query: activeSearchTerm,
            tracks: [],
            artists: [],
            albums: [],
            playlists: [],
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsSearching(false);
        }
      }
    }, 280);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [activeSearchTerm]);

  const searchTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const localMatches = allKnownTracks.filter((t) => {
      const matchesGenre = !selectedGenre || t.genre.toLowerCase() === selectedGenre.toLowerCase();
      if (!q) return matchesGenre;
      return (
        matchesGenre &&
        (t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          t.album.toLowerCase().includes(q) ||
          t.genre.toLowerCase().includes(q))
      );
    });
    if (remoteSearch.query.toLowerCase() !== activeSearchTerm.toLowerCase()) {
      return localMatches;
    }
    const seen = new Set(localMatches.map((t) => t.id));
    const merged = [...localMatches];
    for (const rt of remoteSearch.tracks) {
      if (!seen.has(rt.id)) {
        seen.add(rt.id);
        merged.push(rt);
      }
    }
    return merged;
  }, [allKnownTracks, searchQuery, selectedGenre, remoteSearch, activeSearchTerm]);

  const searchAlbums = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q && !selectedGenre) return [];
    const local = q
      ? Array.from(albumsMap.values()).filter(
          (al) => al.name.toLowerCase().includes(q) || al.artist.toLowerCase().includes(q),
        )
      : [];
    const remote =
      remoteSearch.query.toLowerCase() === activeSearchTerm.toLowerCase()
        ? remoteSearch.albums
        : [];
    const seen = new Set(local.map((al) => al.name.toLowerCase()));
    return [
      ...local,
      ...remote.filter((ra) => !seen.has(ra.name.toLowerCase())),
    ];
  }, [albumsMap, searchQuery, selectedGenre, remoteSearch, activeSearchTerm]);

  const searchPlaylists = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q && !selectedGenre) return [];
    const local = q ? playlists.filter((p) => p.name.toLowerCase().includes(q)) : [];
    return local;
  }, [playlists, searchQuery, selectedGenre]);

  const remoteSearchPlaylists = useMemo(() => {
    if (remoteSearch.query.toLowerCase() !== activeSearchTerm.toLowerCase()) return [];
    return remoteSearch.playlists;
  }, [remoteSearch, activeSearchTerm]);

  const searchArtists = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q && !selectedGenre) return [];
    const local = q
      ? libraryArtists
          .filter((a) => a.name.toLowerCase().includes(q))
          .map((a) => ({
            id: a.name,
            name: a.name,
            coverUrl: a.coverUrl,
            monthlyListeners: 0,
          }))
      : [];
    const remote =
      remoteSearch.query.toLowerCase() === activeSearchTerm.toLowerCase()
        ? remoteSearch.artists
        : [];
    const seen = new Set(local.map((a) => a.name.toLowerCase()));
    return [
      ...local,
      ...remote.filter((ra) => !seen.has(ra.name.toLowerCase())),
    ];
  }, [libraryArtists, searchQuery, selectedGenre, remoteSearch, activeSearchTerm]);

  const activePlaylist =
    currentView.type === 'playlist'
      ? playlists.find((p) => p.id === currentView.playlistId) ?? null
      : null;

  const activePlaylistTracks = useMemo(() => {
    if (!activePlaylist) return [];
    const tracks = activePlaylist.trackIds
      .map((id) => tracksById[id])
      .filter((t): t is Track => Boolean(t));
    const q = playlistFilterText.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q),
    );
  }, [activePlaylist, tracksById, playlistFilterText]);

  const upcomingContext = useMemo(() => {
    const idx = playbackContext.findIndex((t) => t.id === currentTrackId);
    if (idx === -1) return playbackContext;
    return playbackContext.slice(idx + 1);
  }, [playbackContext, currentTrackId]);

  useEffect(() => {
    if (!isPlaying) return;
    const nextTrack = queue[0] ?? upcomingContext[0];
    if (
      nextTrack &&
      nextTrack.source !== 'catalog' &&
      nextTrack.source !== 'radio' &&
      nextTrack.source !== 'podcast'
    ) {
      audioEngine.prefetchTrack(nextTrack);
    }
  }, [isPlaying, queue, upcomingContext]);

  // Radio stations loader
  useEffect(() => {
    if (currentView.type !== 'radio' || radioCountry === 'FAV') {
      setLoadingRadio(false);
      return;
    }
    const controller = new AbortController();
    setLoadingRadio(true);
    const timer = window.setTimeout(async () => {
      try {
        if (hasBackendServer()) {
          const params = new URLSearchParams({ country: radioCountry });
          if (radioQuery.trim()) params.set('q', radioQuery.trim());
          if (radioTag !== 'all') params.set('tag', radioTag);
          const resp = await fetch(apiUrl(`/api/radio/stations?${params.toString()}`), {
            signal: controller.signal,
          });
          if (resp.ok) {
            const data = (await resp.json()) as { stations?: RadioStation[] };
            setRadioStations(data.stations ?? []);
            return;
          }
        }
        const stations = await searchRadioFallback(radioCountry, radioQuery, radioTag, controller.signal);
        setRadioStations(stations);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          const stations = await searchRadioFallback(radioCountry, radioQuery, radioTag).catch(() => []);
          setRadioStations(stations);
        }
      } finally {
        if (!controller.signal.aborted) setLoadingRadio(false);
      }
    }, 220);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [currentView.type, radioQuery, radioTag, radioCountry]);

  const displayedRadioStations = useMemo(() => {
    if (radioCountry !== 'FAV') return radioStations;
    const q = radioQuery.trim().toLowerCase().replace(/(\d+),(\d+)/g, '$1.$2');
    return favoriteRadios.filter((st) => {
      if (radioTag !== 'all') {
        const tagMatch = st.tags.some((t) => t.toLowerCase().includes(radioTag.toLowerCase()));
        if (!tagMatch) return false;
      }
      if (!q) return true;
      const haystack = [
        st.name,
        st.country,
        st.dialLabel || '',
        ...(st.dials?.map((d) => `${d.freq} ${d.city}`) ?? []),
        ...st.tags,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [radioCountry, radioStations, favoriteRadios, radioQuery, radioTag]);

  // Podcasts catalog loader
  useEffect(() => {
    if (currentView.type !== 'podcasts') return;
    const controller = new AbortController();
    setLoadingPodcasts(true);
    const timer = window.setTimeout(async () => {
      try {
        if (hasBackendServer()) {
          const params = new URLSearchParams();
          if (podcastQuery.trim()) params.set('q', podcastQuery.trim());
          if (podcastGenre !== 'all') params.set('genre', podcastGenre);
          const resp = await fetch(apiUrl(`/api/podcasts/search?${params.toString()}`), {
            signal: controller.signal,
          });
          if (resp.ok) {
            const data = (await resp.json()) as { podcasts?: PodcastShow[] };
            setPodcasts(data.podcasts ?? []);
            return;
          }
        }
        const shows = await searchPodcastsFallback(podcastQuery, podcastGenre, controller.signal);
        setPodcasts(shows);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          const shows = await searchPodcastsFallback(podcastQuery, podcastGenre).catch(() => []);
          setPodcasts(shows);
        }
      } finally {
        if (!controller.signal.aborted) setLoadingPodcasts(false);
      }
    }, 240);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [currentView.type, podcastQuery, podcastGenre]);

  const stationToTrack = useCallback(
    (s: RadioStation): Track => ({
      id: s.id,
      title: s.name,
      artist: s.dialLabel
        ? `${s.country || 'España'} · ${s.dialLabel.split(' · ')[0]}`
        : s.country || 'Radio en directo',
      album: 'Emisoras de radio',
      durationMs: 0,
      coverUrl: s.coverUrl,
      previewUrl: resolveRadioStreamUrl(s.streamUrl),
      genre: s.tags[0] || 'Radio',
      source: 'radio',
      isLive: true,
      subtitle: [s.dialLabel, s.country, ...s.tags, s.bitrate ? `${s.bitrate} kbps` : '']
        .filter(Boolean)
        .join(' · '),
      bpm: 100,
      keyIndex: 0,
    }),
    [],
  );

  const episodeToTrack = useCallback(
    (ep: PodcastEpisode): Track => ({
      id: ep.id,
      title: ep.title,
      artist: ep.author || ep.podcastTitle,
      album: ep.podcastTitle,
      albumId: ep.podcastId,
      durationMs: ep.durationMs || 1800000,
      coverUrl: ep.coverUrl,
      previewUrl: ep.audioUrl.startsWith('http://')
        ? resolveRadioStreamUrl(ep.audioUrl)
        : ep.audioUrl,
      genre: ep.genre || 'Podcast',
      source: 'podcast',
      subtitle: ep.description || ep.podcastTitle,
      bpm: 95,
      keyIndex: 0,
    }),
    [],
  );

  const openPodcast = useCallback(
    async (podcastId: string, title?: string, author?: string, coverUrl?: string) => {
      if (!podcastId) return;
      setMobileLibraryOpen(false);
      navigateTo({ type: 'podcast', podcastId, title, author, coverUrl });
      if (podcastDetails[podcastId]) return;
      setLoadingPodcastDetail(true);
      try {
        const data = await fetchPodcastDetail(podcastId);
        if (data.podcast) {
          const eps = data.episodes ?? [];
          setPodcastDetails((prev) => ({
            ...prev,
            [podcastId]: { podcast: data.podcast!, episodes: eps },
          }));
          if (eps.length > 0) {
            setTracksById((prev) => {
              const next = { ...prev };
              for (const ep of eps) next[ep.id] = episodeToTrack(ep);
              return next;
            });
          }
        }
      } catch {
        // Keep loading fallback clean
      } finally {
        setLoadingPodcastDetail(false);
      }
    },
    [episodeToTrack, navigateTo, podcastDetails],
  );

  const handleVolumeChange = (vol: number) => {
    setVolume(vol);
    setMuted(vol === 0);
    audioEngine.setMuted(vol === 0);
    audioEngine.setVolume(vol);
    if (fbUser) void updateUserPreferences(fbUser.uid, { volume: vol });
  };

  const handleToggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    audioEngine.setMuted(nextMuted);
  };

  const handleToggleShuffle = () => {
    const next = !shuffle;
    setShuffle(next);
    if (fbUser) void updateUserPreferences(fbUser.uid, { shuffle: next });
  };

  const handleCycleRepeat = () => {
    const next: RepeatMode =
      repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
    setRepeatMode(next);
    if (fbUser) void updateUserPreferences(fbUser.uid, { repeatMode: next });
  };

  const handleSelectEqPreset = (preset: EqualizerPreset) => {
    setEqPreset(preset);
    const bands = EQ_PRESETS[preset].bands;
    setEqBands(bands);
    audioEngine.setEqBands(bands);
  };

  const handleUpdateEqBand = (band: keyof EqBands, value: number) => {
    const next = { ...eqBands, [band]: value };
    setEqPreset('custom');
    setEqBands(next);
    audioEngine.setEqBands(next);
  };

  const handleChangeQuality = (q: AudioQuality) => {
    setAudioQuality(q);
    showToast(
      `Calidad de audio: ${q === 'lossless' ? 'Estudio' : q === 'high' ? 'Alta' : 'Normal'}`,
    );
  };

  const styleRecommendationSplit = useMemo(() => {
    if (recommendedStyles.length === 0) {
      return {
        primary: [] as RecommendedStyleGroup[],
        others: [] as RecommendedStyleGroup[],
      };
    }

    const scores = new Map<string, number>();

    for (const pl of playlists) {
      accumulateStyleScores(pl.name, 3, scores);
      accumulateStyleScores(pl.description, 2, scores);
      for (const tid of pl.trackIds.slice(0, 40)) {
        const tr = tracksById[tid];
        if (tr) accumulateStyleScores(tr.genre, 1, scores);
      }
    }

    for (const raw of followedArtists) {
      const clean = normalizePrimaryArtistName(raw) || raw.trim();
      const key = clean.toLowerCase();
      if (!key) continue;
      const genres = [
        ...(followedArtistMeta[key]?.genres ?? []),
        ...(dynamicArtists[clean]?.genres ?? []),
        ...(artistInfoByName[clean]?.genres ?? []),
      ];
      for (const g of genres) accumulateStyleScores(g, 4, scores);
      for (const t of allKnownTracks) {
        if (
          t.source !== 'radio' &&
          t.source !== 'podcast' &&
          normalizePrimaryArtistName(t.artist).toLowerCase() === key
        ) {
          accumulateStyleScores(t.genre, 1.5, scores);
        }
      }
    }

    for (const fid of favoriteIds.slice(0, 40)) {
      const tr = tracksById[fid];
      if (tr) accumulateStyleScores(tr.genre, 0.5, scores);
    }

    const byId = new Map(recommendedStyles.map((s) => [s.id, s]));
    const matched = Array.from(scores.entries())
      .filter(([id, val]) => val > 0 && byId.has(id))
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => byId.get(id)!);

    const primary: RecommendedStyleGroup[] = [];
    const usedIds = new Set<string>();
    for (const group of matched) {
      if (usedIds.has(group.id)) continue;
      usedIds.add(group.id);
      primary.push(group);
      if (primary.length >= 2) break;
    }
    for (const group of recommendedStyles) {
      if (primary.length >= 2) break;
      if (usedIds.has(group.id)) continue;
      usedIds.add(group.id);
      primary.push(group);
    }

    const others = recommendedStyles.filter((g) => !usedIds.has(g.id));
    return { primary, others };
  }, [
    recommendedStyles,
    playlists,
    tracksById,
    followedArtists,
    followedArtistMeta,
    dynamicArtists,
    artistInfoByName,
    allKnownTracks,
    favoriteIds,
  ]);

  const openArtist = useCallback(
    async (rawArtistName: string, artistId?: string) => {
      const cleanName = normalizePrimaryArtistName(rawArtistName) || rawArtistName.trim();
      if (!cleanName || GENERIC_ARTIST_NAMES.has(cleanName.toLowerCase())) return;
      setMobileLibraryOpen(false);
      setArtistDiscogFilter('all');
      navigateTo({ type: 'artist', artistName: cleanName, artistId });

      const cachedDyn = dynamicArtists[cleanName];
      if (cachedDyn && (!artistId || !cachedDyn.id || cachedDyn.id === artistId)) return;

      setLoadingEntity(true);
      try {
        const [catalogData, infoData] = await Promise.all([
          fetchArtistCatalog(cleanName, artistId),
          artistInfoByName[cleanName]
            ? Promise.resolve(artistInfoByName[cleanName])
            : fetchArtistInfo(cleanName),
        ]);

        if (catalogData.tracks.length > 0) {
          setTracksById((prev) => {
            const next = { ...prev };
            for (const t of catalogData.tracks) next[t.id] = t;
            return next;
          });
        }

        const mergedBio = infoData ?? (catalogData.artist || undefined);
        if (mergedBio) {
          setArtistInfoByName((prev) => ({ ...prev, [cleanName]: mergedBio }));
        }

        const localFallbackCover =
          allKnownTracks.find(
            (t) => normalizePrimaryArtistName(t.artist).toLowerCase() === cleanName.toLowerCase(),
          )?.coverUrl || '';

        setDynamicArtists((prev) => ({
          ...prev,
          [cleanName]: {
            id: catalogData.artist?.id || artistId,
            name: catalogData.artist?.name || cleanName,
            coverUrl:
              catalogData.artist?.coverUrl ||
              infoData?.coverUrl ||
              catalogData.tracks[0]?.coverUrl ||
              localFallbackCover,
            monthlyListeners:
              catalogData.artist?.monthlyListeners || infoData?.monthlyListeners || 0,
            bio: infoData?.bio || catalogData.artist?.bio,
            description: infoData?.description || catalogData.artist?.description,
            genres: infoData?.genres || catalogData.artist?.genres,
            wikiUrl: infoData?.wikiUrl || catalogData.artist?.wikiUrl,
            tracks: catalogData.tracks,
            albums: catalogData.albums,
            playlists: catalogData.playlists ?? [],
          },
        }));
      } catch {
        // Fallback to local artist tracks if offline
      } finally {
        setLoadingEntity(false);
      }
    },
    [navigateTo, dynamicArtists, artistInfoByName, allKnownTracks],
  );

  const openAlbum = async (albumName: string, artistHint?: string, albumId?: string) => {
    setMobileLibraryOpen(false);
    const cacheKey = albumId || albumName;
    navigateTo({ type: 'album', albumName, albumId });
    const existing = albumsMap.get(albumName);
    const isLocalCatalogAlbum =
      !albumId && existing && existing.tracks.some((t) => t.source === 'catalog');
    if (isLocalCatalogAlbum) return;

    if (!dynamicAlbums[cacheKey]) {
      setLoadingEntity(true);
      try {
        const data = await fetchAlbumCatalog(albumName, artistHint, albumId);
        if (data.tracks?.length) {
          setTracksById((prev) => {
            const next = { ...prev };
            for (const t of data.tracks) next[t.id] = t;
            return next;
          });
          const resolved = {
            id: data.album?.id,
            name: data.album?.name || albumName,
            artist: data.album?.artist || artistHint || 'Álbum',
            coverUrl: data.album?.coverUrl || data.tracks[0]?.coverUrl || '',
            year: data.album?.year,
            reissueYear: data.album?.reissueYear,
            releaseDate: data.album?.releaseDate,
            recordType: data.album?.recordType,
            label: data.album?.label,
            genres: data.album?.genres,
            copyright: data.album?.copyright,
            tracks: data.tracks,
          };
          setDynamicAlbums((prev) => ({
            ...prev,
            [cacheKey]: resolved,
            ...(data.album?.id ? { [data.album.id]: resolved } : {}),
          }));
        }
      } catch {
        // Fallback to local album tracks
      } finally {
        setLoadingEntity(false);
      }
    }
  };

  const playAlbumDirectly = async (albumName: string, artistHint?: string, albumId?: string) => {
    const cacheKey = albumId || albumName;
    const cached = dynamicAlbums[cacheKey] || (albumId ? dynamicAlbums[albumId] : undefined);
    if (cached?.tracks?.length) {
      playTrackNow(cached.tracks[0], cached.tracks);
      return;
    }
    const existing = albumsMap.get(albumName);
    if (!albumId && existing?.tracks?.length) {
      playTrackNow(existing.tracks[0], existing.tracks);
      return;
    }
    setLoadingEntity(true);
    try {
      const data = await fetchAlbumCatalog(albumName, artistHint, albumId);
      if (data.tracks?.length) {
        setTracksById((prev) => {
          const next = { ...prev };
          for (const t of data.tracks) next[t.id] = t;
          return next;
        });
        const resolved = {
          id: data.album?.id,
          name: data.album?.name || albumName,
          artist: data.album?.artist || artistHint || 'Artista',
          coverUrl: data.album?.coverUrl || data.tracks[0]?.coverUrl || '',
          year: data.album?.year,
          reissueYear: data.album?.reissueYear,
          releaseDate: data.album?.releaseDate,
          recordType: data.album?.recordType,
          label: data.album?.label,
          genres: data.album?.genres,
          copyright: data.album?.copyright,
          tracks: data.tracks,
        };
        setDynamicAlbums((prev) => ({
          ...prev,
          [cacheKey]: resolved,
          ...(data.album?.id ? { [data.album.id]: resolved } : {}),
        }));
        playTrackNow(data.tracks[0], data.tracks);
      } else {
        showToast('No se encontraron canciones para este lanzamiento');
      }
    } catch {
      showToast('No se pudo reproducir este lanzamiento');
    } finally {
      setLoadingEntity(false);
    }
  };

  const openRemotePlaylist = async (plId: string, autoPlay = false) => {
    const existing = playlists.find((p) => p.id === plId);
    if (existing) {
      if (autoPlay) {
        const plTracks = existing.trackIds
          .map((id) => tracksById[id])
          .filter((t): t is Track => Boolean(t));
        if (plTracks[0]) {
          playTrackNow(plTracks[0], plTracks);
          return;
        }
      } else {
        navigateTo({ type: 'playlist', playlistId: existing.id });
        return;
      }
    }
    setLoadingEntity(true);
    try {
      const pl = await fetchPlaylistCatalog(plId);
      if (!pl) throw new Error('No se pudo cargar');
      if (pl.tracks) {
        setTracksById((prev) => {
          const next = { ...prev };
          for (const t of pl.tracks) next[t.id] = t;
          return next;
        });
        const newPl: Playlist = {
          id: pl.id,
          name: pl.name,
          description: pl.description,
          coverUrl: pl.coverUrl,
          spotifyOwner: pl.spotifyOwner,
          source: 'spotify',
          trackIds: pl.tracks.map((t) => t.id),
          createdAtMs: Date.now(),
        };
        setPlaylists((prev) => (prev.some((p) => p.id === newPl.id) ? prev : [newPl, ...prev]));
        if (autoPlay && pl.tracks[0]) {
          playTrackNow(pl.tracks[0], pl.tracks);
        } else {
          navigateTo({ type: 'playlist', playlistId: newPl.id });
        }
      }
    } catch {
      showToast('No se pudo abrir esa playlist');
    } finally {
      setLoadingEntity(false);
    }
  };

  const openSearchView = () => {
    setMobileLibraryOpen(false);
    if (currentView.type !== 'search') {
      navigateTo({ type: 'search' });
    }
  };

  const homeVisiblePlaylists = playlists;

  return (
    <div className="h-[100dvh] w-screen bg-black text-zinc-100 flex flex-col overflow-hidden select-none">
      {/* Top Global Bar */}
      <header className="min-h-14 px-3 md:px-4 bg-black flex items-center justify-between gap-4 shrink-0">
        {/* Left: Brand + Back/Forward */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => navigateTo({ type: 'home' })}
            className="flex items-center gap-2 pr-2"
          >
            <img
              src="/icon.svg"
              alt="Auralis"
              className="w-7 h-7 rounded-md shadow-md shrink-0"
            />
            <span className="hidden sm:inline text-sm font-bold tracking-tight text-white">
              Auralis
            </span>
          </button>

          <button
            type="button"
            onClick={() => canGoBack && setNavIndex((i) => i - 1)}
            disabled={!canGoBack}
            aria-label="Atrás"
            className="w-8 h-8 rounded-full bg-[#121212] hover:bg-[#1f1f1f] flex items-center justify-center text-zinc-300 hover:text-white disabled:opacity-35 transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => canGoForward && setNavIndex((i) => i + 1)}
            disabled={!canGoForward}
            aria-label="Adelante"
            className="w-8 h-8 rounded-full bg-[#121212] hover:bg-[#1f1f1f] flex items-center justify-center text-zinc-300 hover:text-white disabled:opacity-35 transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {/* Center: Home Icon + Spotify Search Pill */}
        <div className="flex-1 max-w-xl flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigateTo({ type: 'home' })}
            title="Inicio"
            aria-label="Inicio"
            className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-colors ${
              currentView.type === 'home'
                ? 'bg-[#282828] text-white'
                : 'bg-[#1f1f1f] text-zinc-300 hover:text-white hover:scale-105'
            }`}
          >
            <Home className="w-5 h-5" />
          </button>

          <form
            action="."
            onSubmit={(e) => {
              e.preventDefault();
              searchInputRef.current?.blur();
              pageSearchInputRef.current?.blur();
              (document.activeElement as HTMLElement | null)?.blur?.();
              if (currentView.type !== 'search') navigateTo({ type: 'search' });
            }}
            className="flex-1 relative flex items-center"
          >
            <button
              type="button"
              onClick={openSearchView}
              aria-label="Buscar"
              className="absolute left-3.5 text-zinc-400 hover:text-white"
            >
              <Search className="w-4 h-4" />
            </button>
            <input
              ref={searchInputRef}
              type="search"
              enterKeyHint="search"
              value={searchQuery}
              onFocus={() => {
                if (currentView.type !== 'search') navigateTo({ type: 'search' });
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                  (document.activeElement as HTMLElement | null)?.blur?.();
                }
              }}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (currentView.type !== 'search') navigateTo({ type: 'search' });
              }}
              placeholder="¿Qué quieres reproducir?"
              className="w-full h-10 pl-10 pr-20 text-sm bg-[#1f1f1f] hover:bg-[#2a2a2a] focus:bg-[#242424] border border-transparent focus:border-white/30 rounded-full text-white placeholder-zinc-400 focus:outline-none transition-colors [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                }}
                aria-label="Limpiar búsqueda"
                className="absolute right-10 text-zinc-400 hover:text-white p-1"
              >
                <X className="w-4 h-4" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedGenre(null);
                openSearchView();
              }}
              title="Explorar todo"
              aria-label="Explorar todo"
              className="absolute right-3 pl-2 border-l border-white/15 text-zinc-400 hover:text-white"
            >
              <Compass className="w-4 h-4" />
            </button>
          </form>
        </div>

        {/* Right: PWA Install, GitHub ZIP, Import & Cloud Account */}
        <div className="flex items-center gap-2 shrink-0">
          {!isNativeApp() && <PWAInstallButton />}
          {!isNativeApp() && (
            <button
              type="button"
              onClick={handleOpenGithubZipModal}
              title="Descargar código completo en ZIP con instrucciones LEEME.md para GitHub"
              className="px-3 py-2 text-xs font-semibold bg-[#1f1f1f] hover:bg-[#2a2a2a] text-zinc-100 rounded-full flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <FolderArchive className="w-3.5 h-3.5 text-[#1db954]" />
              <span className="sm:hidden">ZIP</span>
              <span className="hidden sm:inline">ZIP GitHub</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => navigateTo({ type: 'import' })}
            className="px-3.5 py-2 text-xs font-bold bg-white hover:scale-[1.03] text-black rounded-full flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-transform"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Importar listas</span>
          </button>

          {authReady && (
            fbUser ? (
              <button
                type="button"
                onClick={handleGoogleSignOut}
                title={`Sincronizado como ${fbUser.email || fbUser.displayName}. Clic para salir.`}
                className="w-9 h-9 rounded-full bg-[#1f1f1f] hover:bg-[#2a2a2a] flex items-center justify-center text-zinc-200 transition-colors"
              >
                <Cloud className={`w-4 h-4 ${cloudSynced ? 'text-[#1db954]' : 'text-zinc-400'}`} />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleGoogleSignIn}
                title="Guardar tu biblioteca en la nube"
                className="px-3 py-2 text-xs font-semibold bg-[#1f1f1f] hover:bg-[#2a2a2a] text-zinc-200 rounded-full flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <CloudOff className="w-3.5 h-3.5 text-zinc-400" />
                <span className="hidden lg:inline">Guardar nube</span>
              </button>
            )
          )}
        </div>
      </header>

      {/* Main 3-Panel Bento Row */}
      <div className="flex-1 flex gap-2 px-2 min-h-0 overflow-hidden relative">
        {/* Left Sidebar: Tu Biblioteca (docked on md+, slide-over drawer on mobile) */}
        {mobileLibraryOpen && (
          <div
            onClick={() => setMobileLibraryOpen(false)}
            className="fixed inset-0 bg-black/70 z-30 md:hidden"
          />
        )}
        <aside
          className={`${
            mobileLibraryOpen
              ? 'fixed left-2 top-14 bottom-20 w-[min(300px,calc(100vw-24px))] z-40 flex shadow-2xl border border-white/10'
              : 'hidden md:flex'
          } bg-[#121212] rounded-lg flex-col shrink-0 transition-all duration-200 overflow-hidden ${
            sidebarCollapsed && !mobileLibraryOpen ? 'md:w-[76px]' : 'md:w-64 lg:w-72'
          }`}
        >
          {/* Quick Spaces: Radio & Podcasts */}
          <div className="px-3.5 pt-3 pb-1 flex flex-col gap-1 border-b border-white/10">
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'radio' });
              }}
              title="Emisoras de radio"
              className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-md text-left transition-colors ${
                currentView.type === 'radio'
                  ? 'bg-[#1db954]/15 text-[#1db954] font-bold'
                  : 'text-zinc-300 hover:text-white hover:bg-white/[0.06] font-semibold'
              }`}
            >
              <Radio className={`w-4 h-4 shrink-0 ${sidebarCollapsed && !mobileLibraryOpen ? 'mx-auto' : ''}`} />
              {(!sidebarCollapsed || mobileLibraryOpen) && (
                <span className="text-xs truncate flex-1">Emisoras de radio</span>
              )}
              {(!sidebarCollapsed || mobileLibraryOpen) && favoriteRadios.length > 0 && (
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-white/10 text-[#1db954]">
                  {favoriteRadios.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'podcasts' });
              }}
              title="Podcasts"
              className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-md text-left transition-colors ${
                currentView.type === 'podcasts' || currentView.type === 'podcast'
                  ? 'bg-[#1db954]/15 text-[#1db954] font-bold'
                  : 'text-zinc-300 hover:text-white hover:bg-white/[0.06] font-semibold'
              }`}
            >
              <Mic className={`w-4 h-4 shrink-0 ${sidebarCollapsed && !mobileLibraryOpen ? 'mx-auto' : ''}`} />
              {(!sidebarCollapsed || mobileLibraryOpen) && (
                <span className="text-xs truncate">Podcasts</span>
              )}
            </button>
          </div>

          {/* Header */}
          <div className="p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setSidebarCollapsed((c) => !c)}
                title={sidebarCollapsed ? 'Expandir Tu Biblioteca' : 'Contraer Tu Biblioteca'}
                className="flex items-center gap-2.5 text-zinc-400 hover:text-white transition-colors"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="w-5 h-5 mx-auto" />
                ) : (
                  <>
                    <Library className="w-5 h-5" />
                    <span className="text-sm font-bold">Tu Biblioteca</span>
                  </>
                )}
              </button>

              {(!sidebarCollapsed || mobileLibraryOpen) && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileLibraryOpen(false);
                      setPlaylistModal({ mode: 'create' });
                    }}
                    title="Crear una nueva playlist"
                    aria-label="Crear una nueva playlist"
                    className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-[#1f1f1f] transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                  {mobileLibraryOpen ? (
                    <button
                      type="button"
                      onClick={() => setMobileLibraryOpen(false)}
                      title="Cerrar biblioteca"
                      aria-label="Cerrar biblioteca"
                      className="md:hidden p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-[#1f1f1f] transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setSidebarCollapsed(true)}
                    title="Contraer biblioteca"
                    className="hidden md:inline-flex p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-[#1f1f1f] transition-colors"
                  >
                    <PanelLeftClose className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>

            {!sidebarCollapsed && (
              <>
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {(
                    [
                      { id: 'all', label: 'Todo' },
                      { id: 'playlists', label: 'Playlists' },
                      { id: 'artists', label: 'Artistas' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setLibraryFilter(tab.id)}
                      className={`px-3 py-1 text-xs font-medium rounded-full transition-colors whitespace-nowrap shrink-0 ${
                        libraryFilter === tab.id
                          ? 'bg-white text-black'
                          : 'bg-[#232323] text-zinc-200 hover:bg-[#2e2e2e]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={librarySearch}
                      onChange={(e) => setLibrarySearch(e.target.value)}
                      placeholder="Buscar en Tu Biblioteca"
                      className="w-full pl-8 pr-2 py-1 text-xs bg-[#1f1f1f] rounded text-zinc-200 placeholder-zinc-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setLibrarySort((s) => (s === 'recent' ? 'alpha' : 'recent'))
                    }
                    className="text-[11px] font-medium text-zinc-400 hover:text-white whitespace-nowrap shrink-0"
                  >
                    {librarySort === 'recent' ? 'Recientes' : 'A–Z'}
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Library Items */}
          <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
            {libraryFilter !== 'artists' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setMobileLibraryOpen(false);
                    navigateTo({ type: 'favorites' });
                  }}
                  className={`w-full flex items-center gap-2.5 p-1.5 rounded-md text-left transition-colors ${
                    currentView.type === 'favorites' ? 'bg-white/10' : 'hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="w-10 h-10 rounded bg-gradient-to-br from-[#450af5] via-[#6b4df9] to-[#c4efd9] flex items-center justify-center shrink-0">
                    <Heart className="w-4 h-4 text-white fill-white" />
                  </div>
                  {(!sidebarCollapsed || mobileLibraryOpen) && (
                    <div className="min-w-0 flex-1">
                      <p
                        className={`text-xs font-semibold truncate ${
                          currentView.type === 'favorites' ? 'text-[#1db954]' : 'text-white'
                        }`}
                      >
                        Canciones que te gustan
                      </p>
                      <p className="text-[11px] text-zinc-400 truncate">
                        Playlist · <span className="font-mono-tabular">{favoriteTracks.length}</span> canciones
                      </p>
                    </div>
                  )}
                </button>

                {sidebarPlaylists.map((pl) => {
                  const active =
                    currentView.type === 'playlist' && currentView.playlistId === pl.id;
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => {
                        setMobileLibraryOpen(false);
                        setPlaylistFilterText('');
                        navigateTo({ type: 'playlist', playlistId: pl.id });
                      }}
                      className={`w-full flex items-center gap-2.5 p-1.5 rounded-md text-left transition-colors ${
                        active ? 'bg-white/10' : 'hover:bg-white/[0.06]'
                      }`}
                    >
                      <CoverImage
                        src={pl.coverUrl}
                        alt={pl.name}
                        sizeClass="w-10 h-10"
                        className="rounded"
                      />
                      {(!sidebarCollapsed || mobileLibraryOpen) && (
                        <div className="min-w-0 flex-1">
                          <p className={`text-xs font-semibold truncate ${active ? 'text-[#1db954]' : 'text-white'}`}>
                            {pl.name}
                          </p>
                          <p className="text-[11px] text-zinc-400 truncate">
                            Playlist ·{' '}
                            <span className="font-mono-tabular">{pl.trackIds.length}</span> canciones
                          </p>
                        </div>
                      )}
                    </button>
                  );
                })}
              </>
            )}

            {(libraryFilter === 'all' || libraryFilter === 'artists') &&
              sidebarArtists.map((art) => {
                const active =
                  currentView.type === 'artist' &&
                  currentView.artistName.toLowerCase() === art.name.toLowerCase();
                return (
                  <div
                    key={`lib_art_${art.name}`}
                    className={`group w-full flex items-center gap-2.5 p-1.5 rounded-md text-left transition-colors ${
                      active ? 'bg-white/10' : 'hover:bg-white/[0.06]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void openArtist(art.name)}
                      className="flex items-center gap-2.5 flex-1 min-w-0 text-left"
                    >
                      <CoverImage
                        src={art.coverUrl}
                        alt={art.name}
                        sizeClass="w-10 h-10"
                        className="rounded-full"
                      />
                      {(!sidebarCollapsed || mobileLibraryOpen) && (
                        <div className="min-w-0 flex-1">
                          <p className={`text-xs font-semibold truncate ${active ? 'text-[#1db954]' : 'text-white'}`}>
                            {art.name}
                          </p>
                          <p className="text-[11px] text-zinc-400 truncate">Artista</p>
                        </div>
                      )}
                    </button>
                    {(!sidebarCollapsed || mobileLibraryOpen) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleFollowArtist(art.name);
                        }}
                        title={`Dejar de seguir a ${art.name}`}
                        aria-label={`Dejar de seguir a ${art.name}`}
                        className="p-1 text-zinc-500 hover:text-white opacity-70 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}

            {libraryFilter === 'artists' && sidebarArtists.length === 0 && (!sidebarCollapsed || mobileLibraryOpen) && (
              <p className="text-xs text-zinc-500 px-3 py-4 text-center">
                Pulsa «Seguir» en el perfil de tus artistas favoritos para verlos aquí.
              </p>
            )}

            {(!sidebarCollapsed || mobileLibraryOpen) && (
              <button
                type="button"
                onClick={() => {
                  setMobileLibraryOpen(false);
                  navigateTo({ type: 'history' });
                }}
                className={`w-full flex items-center gap-2.5 p-1.5 rounded-md text-left transition-colors ${
                  currentView.type === 'history' ? 'bg-white/10' : 'hover:bg-white/[0.06]'
                }`}
              >
                <div className="w-10 h-10 rounded bg-[#232323] flex items-center justify-center shrink-0">
                  <Clock className="w-4 h-4 text-zinc-300" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-white truncate">Escuchado recientemente</p>
                  <p className="text-[11px] text-zinc-400 truncate">Historial</p>
                </div>
              </button>
            )}
          </div>
        </aside>

        {/* Center Viewport */}
        <main className="flex-1 bg-[#121212] rounded-lg overflow-y-auto min-w-0">
          {/* Mobile Sub-nav */}
          <div className="flex md:hidden items-center justify-around gap-2 overflow-x-auto border-b border-white/10 py-2.5 px-2 text-xs sticky top-0 bg-[#121212]/95 backdrop-blur z-20">
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'home' });
              }}
              className={`whitespace-nowrap shrink-0 ${currentView.type === 'home' ? 'text-white font-bold' : 'text-zinc-400'}`}
            >
              Inicio
            </button>
            <button
              type="button"
              onClick={openSearchView}
              className={`whitespace-nowrap shrink-0 ${currentView.type === 'search' ? 'text-white font-bold' : 'text-zinc-400'}`}
            >
              Buscar
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'radio' });
              }}
              className={`whitespace-nowrap shrink-0 ${currentView.type === 'radio' ? 'text-[#1db954] font-bold' : 'text-zinc-400'}`}
            >
              Radio
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'podcasts' });
              }}
              className={`whitespace-nowrap shrink-0 ${
                currentView.type === 'podcasts' || currentView.type === 'podcast'
                  ? 'text-[#1db954] font-bold'
                  : 'text-zinc-400'
              }`}
            >
              Podcasts
            </button>
            <button
              type="button"
              onClick={() => setMobileLibraryOpen((o) => !o)}
              className={`whitespace-nowrap shrink-0 ${mobileLibraryOpen ? 'text-[#1db954] font-bold' : 'text-zinc-400'}`}
            >
              Biblioteca
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileLibraryOpen(false);
                navigateTo({ type: 'import' });
              }}
              className={`whitespace-nowrap shrink-0 ${currentView.type === 'import' ? 'text-[#1db954] font-bold' : 'text-zinc-400'}`}
            >
              Importar
            </button>
          </div>

          {/* HOME VIEW */}
          {currentView.type === 'home' && (
            <div className="bg-gradient-to-b from-[#1f2933]/70 via-[#121212] to-[#121212] px-4 md:px-6 py-4 space-y-6 pb-10">
              {/* Filter Chips */}
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                  {(
                    [
                      { id: 'all', label: 'Todo' },
                      { id: 'music', label: 'Música' },
                      { id: 'playlists', label: 'Playlists' },
                    ] as const
                  ).map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setHomeChip(chip.id)}
                      className={`px-3 py-1 text-xs font-semibold rounded-full transition-colors whitespace-nowrap shrink-0 ${
                        homeChip === chip.id
                          ? 'bg-white text-black'
                          : 'bg-white/10 text-white hover:bg-white/15'
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => navigateTo({ type: 'radio' })}
                    className="px-3 py-1 text-xs font-semibold rounded-full bg-white/10 text-white hover:bg-white/15 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                  >
                    <Radio className="w-3.5 h-3.5 text-[#1db954]" />
                    Radio
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo({ type: 'podcasts' })}
                    className="px-3 py-1 text-xs font-semibold rounded-full bg-white/10 text-white hover:bg-white/15 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                  >
                    <Mic className="w-3.5 h-3.5 text-[#1db954]" />
                    Podcasts
                  </button>
                </div>
                <span className="hidden sm:block text-xs font-medium text-zinc-400">
                  {getSpanishGreeting()}
                </span>
              </div>

              {/* 1. Mis playlists */}
              {(homeChip === 'all' || homeChip === 'music' || homeChip === 'playlists') && (
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-lg font-bold text-white tracking-tight">Mis playlists</h2>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => navigateTo({ type: 'import' })}
                        className="text-xs font-bold text-zinc-400 hover:text-white hover:underline"
                      >
                        Importar listas
                      </button>
                      <button
                        type="button"
                        onClick={() => setPlaylistModal({ mode: 'create' })}
                        className="text-xs font-bold text-[#1db954] hover:underline"
                      >
                        Crear playlist
                      </button>
                    </div>
                  </div>

                  <div className="flex gap-2.5 overflow-x-auto pb-2">
                    {/* Canciones que te gustan compact card */}
                    <div
                      onClick={() => navigateTo({ type: 'favorites' })}
                      className="group w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-1.5"
                    >
                      <div className="relative aspect-square w-full rounded overflow-hidden shadow-md bg-gradient-to-br from-[#450af5] via-[#6b4df9] to-[#c4efd9] flex items-center justify-center">
                        <Heart className="w-8 h-8 text-white fill-white" />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (favoriteTracks[0]) playTrackNow(favoriteTracks[0], favoriteTracks);
                          }}
                          aria-label="Reproducir Canciones que te gustan"
                          className="absolute bottom-1.5 right-1.5 w-7 h-7 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-xl"
                        >
                          <Play className="w-3 h-3 fill-black ml-0.5" />
                        </button>
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-[12px] font-bold text-white truncate">
                          Canciones que te gustan
                        </p>
                        <p className="text-[10px] text-zinc-400 truncate">
                          {favoriteTracks.length} canciones
                        </p>
                      </div>
                    </div>

                    {homeVisiblePlaylists.map((pl) => {
                      const plTracks = pl.trackIds
                        .map((id) => tracksById[id])
                        .filter((t): t is Track => Boolean(t));
                      return (
                        <div
                          key={pl.id}
                          onClick={() => navigateTo({ type: 'playlist', playlistId: pl.id })}
                          className="group w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-1.5"
                        >
                          <div className="relative aspect-square w-full rounded overflow-hidden shadow-md">
                            <CoverImage src={pl.coverUrl} alt={pl.name} sizeClass="w-full h-full" />
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (plTracks[0]) playTrackNow(plTracks[0], plTracks);
                              }}
                              aria-label={`Reproducir ${pl.name}`}
                              className="absolute bottom-1.5 right-1.5 w-7 h-7 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-xl"
                            >
                              <Play className="w-3 h-3 fill-black ml-0.5" />
                            </button>
                          </div>
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-[12px] font-bold text-white truncate">{pl.name}</p>
                            <p className="text-[10px] text-zinc-400 truncate">
                              {pl.trackIds.length} canciones
                            </p>
                          </div>
                        </div>
                      );
                    })}

                    {homeVisiblePlaylists.length === 0 && (
                      <div className="flex-1 min-w-[220px] bg-[#181818] border border-white/10 rounded-md p-3 flex flex-col justify-center gap-2">
                        <p className="text-xs font-bold text-white">Añade tus listas</p>
                        <p className="text-[11px] text-zinc-400">
                          Crea una playlist propia o importa tus listas públicas.
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPlaylistModal({ mode: 'create' })}
                            className="px-3 py-1 rounded-full bg-[#1db954] hover:bg-[#1ed760] text-black text-[11px] font-bold transition-colors"
                          >
                            Crear
                          </button>
                          <button
                            type="button"
                            onClick={() => navigateTo({ type: 'import' })}
                            className="px-3 py-1 rounded-full bg-white/10 hover:bg-white/20 text-white text-[11px] font-semibold transition-colors"
                          >
                            Importar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* 2. Novedades de tus artistas */}
              {(homeChip === 'all' || homeChip === 'music') && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-lg font-bold text-white tracking-tight">
                      Novedades de tus artistas
                    </h2>
                    {followedArtists.length > 0 && (
                      <span className="text-[11px] text-zinc-400">
                        Solo artistas que sigues
                      </span>
                    )}
                  </div>

                  {followedArtists.length === 0 ? (
                    <div className="bg-[#181818] border border-white/10 rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs text-zinc-400">
                        Pulsa <span className="text-white font-semibold">Seguir</span> en el perfil de tus artistas favoritos para ver aquí sus últimos lanzamientos.
                      </p>
                      <button
                        type="button"
                        onClick={openSearchView}
                        className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-[11px] font-semibold transition-colors shrink-0"
                      >
                        Buscar artistas
                      </button>
                    </div>
                  ) : loadingNewReleases && newReleases.length === 0 ? (
                    <div className="flex gap-2.5 overflow-x-auto pb-2">
                      {Array.from({ length: 6 }).map((_, idx) => (
                        <div key={idx} className="w-28 sm:w-32 shrink-0 bg-[#181818] rounded-md p-2 space-y-2 animate-pulse">
                          <div className="aspect-square w-full rounded bg-white/10" />
                          <div className="h-3 bg-white/10 rounded w-4/5" />
                          <div className="h-2.5 bg-white/10 rounded w-3/5" />
                        </div>
                      ))}
                    </div>
                  ) : newReleases.length > 0 ? (
                    <div className="flex gap-2.5 overflow-x-auto pb-2">
                      {newReleases.slice(0, 16).map((item) => (
                        <div
                          key={`nr_${item.id}`}
                          onClick={() => void openAlbum(item.title, item.artist, item.id)}
                          className="group w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-1.5"
                        >
                          <div className="relative aspect-square w-full rounded overflow-hidden shadow-md">
                            <CoverImage src={item.coverUrl} alt={item.title} sizeClass="w-full h-full" />
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void playAlbumDirectly(item.title, item.artist, item.id);
                              }}
                              aria-label={`Reproducir ${item.title}`}
                              className="absolute bottom-1.5 right-1.5 w-7 h-7 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-xl"
                            >
                              <Play className="w-3 h-3 fill-black ml-0.5" />
                            </button>
                          </div>
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-[12px] font-bold text-white truncate">{item.title}</p>
                            <p className="text-[10px] text-zinc-400 truncate">
                              {item.year ? `${item.year} · ` : ''}
                              {item.artist}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-zinc-500">
                      No se encontraron lanzamientos recientes para los artistas que sigues.
                    </p>
                  )}
                </section>
              )}

              {/* 3. Listas recomendadas por estilos (2 personalizadas + desplegable para otros estilos) */}
              {(homeChip === 'all' || homeChip === 'music' || homeChip === 'playlists') && (
                <section className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-lg font-bold text-white tracking-tight">
                      Listas recomendadas por estilos
                    </h2>

                    {styleRecommendationSplit.others.length > 0 && (
                      <div className="relative shrink-0">
                        <select
                          aria-label="Ver otros estilos"
                          value={extraStyleFilter}
                          onChange={(e) => setExtraStyleFilter(e.target.value)}
                          className="appearance-none bg-[#242424] hover:bg-[#2c2c2c] border border-white/10 text-zinc-200 text-xs font-semibold rounded-full pl-3.5 pr-8 py-1.5 focus:outline-none focus:border-white/30 cursor-pointer"
                        >
                          <option value="">Otros estilos</option>
                          {styleRecommendationSplit.others.map((sg) => (
                            <option key={sg.id} value={sg.id}>
                              {sg.label}
                            </option>
                          ))}
                          <option value="__all__">Ver todos los estilos</option>
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-zinc-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                      </div>
                    )}
                  </div>

                  {loadingRecommendedStyles && recommendedStyles.length === 0 ? (
                    <div className="flex gap-2.5 overflow-x-auto pb-2">
                      {Array.from({ length: 6 }).map((_, idx) => (
                        <div key={idx} className="w-28 sm:w-32 shrink-0 bg-[#181818] rounded-md p-2 space-y-2 animate-pulse">
                          <div className="aspect-square w-full rounded bg-white/10" />
                          <div className="h-3 bg-white/10 rounded w-4/5" />
                          <div className="h-2.5 bg-white/10 rounded w-3/5" />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="space-y-5">
                      {[
                        ...styleRecommendationSplit.primary,
                        ...(extraStyleFilter === '__all__'
                          ? styleRecommendationSplit.others
                          : styleRecommendationSplit.others.filter((g) => g.id === extraStyleFilter)),
                      ].map((styleGroup) => (
                        <div key={styleGroup.id} className="space-y-2.5">
                          <div className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-[#1db954] shrink-0" />
                            <h3 className="text-sm font-bold text-white">{styleGroup.label}</h3>
                          </div>
                          <div className="flex gap-2.5 overflow-x-auto pb-2">
                            {styleGroup.playlists.map((pl) => (
                              <div
                                key={pl.id}
                                onClick={() => void openRemotePlaylist(pl.id)}
                                className="group w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-1.5"
                              >
                                <div className="relative aspect-square w-full rounded overflow-hidden shadow-md">
                                  <CoverImage
                                    src={pl.coverUrl}
                                    alt={pl.name}
                                    sizeClass="w-full h-full"
                                  />
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void openRemotePlaylist(pl.id, true);
                                    }}
                                    aria-label={`Reproducir ${pl.name}`}
                                    className="absolute bottom-1.5 right-1.5 w-7 h-7 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-xl"
                                  >
                                    <Play className="w-3 h-3 fill-black ml-0.5" />
                                  </button>
                                </div>
                                <div className="min-w-0 space-y-0.5">
                                  <p className="text-[12px] font-bold text-white truncate">{pl.name}</p>
                                  <p className="text-[10px] text-zinc-400 truncate">
                                    {pl.trackCount} canciones
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}

          {/* SEARCH VIEW */}
          {currentView.type === 'search' && (
            <div className="px-5 md:px-6 py-6 space-y-6 pb-10">
              {/* Inline Search Box inside Search page (keyboard opens only when tapped, closes on Ir/Enter) */}
              <form
                action="."
                onSubmit={(e) => {
                  e.preventDefault();
                  pageSearchInputRef.current?.blur();
                  searchInputRef.current?.blur();
                  (document.activeElement as HTMLElement | null)?.blur?.();
                }}
                className="flex items-center gap-2 max-w-xl"
              >
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={pageSearchInputRef}
                    type="search"
                    enterKeyHint="search"
                    value={searchQuery}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                        (document.activeElement as HTMLElement | null)?.blur?.();
                      }
                    }}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Busca canciones, artistas, álbumes o enlace de Spotify..."
                    className="w-full h-11 pl-10 pr-9 text-sm bg-[#242424] border border-white/10 focus:border-white/40 rounded-full text-white placeholder-zinc-400 focus:outline-none [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Borrar búsqueda"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </form>

              {!searchQuery.trim() && !selectedGenre ? (
                <section className="space-y-4">
                  <h1 className="text-2xl font-bold text-white">Explorar todo</h1>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                    {GENRE_CARDS.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => {
                          pageSearchInputRef.current?.blur();
                          searchInputRef.current?.blur();
                          setSelectedGenre(g.id);
                        }}
                        className="relative h-32 rounded-lg overflow-hidden text-left p-4 transition-transform hover:scale-[1.01]"
                        style={{ backgroundColor: g.accent }}
                      >
                        <span className="relative z-10 text-lg font-bold text-white drop-shadow">
                          {g.label}
                        </span>
                        <img
                          src={g.cover}
                          alt={g.label}
                          referrerPolicy="no-referrer"
                          className="absolute -right-3 -bottom-2 w-24 h-24 object-cover rounded-md rotate-20 shadow-xl"
                        />
                      </button>
                    ))}
                  </div>
                </section>
              ) : (
                <div className="space-y-8">
                  <div className="flex items-center justify-between gap-3">
                    <h1 className="text-xl font-bold text-white">
                      {selectedGenre ? `Estilo: ${selectedGenre}` : `Resultados para "${searchQuery}"`}
                    </h1>
                    {selectedGenre && (
                      <button
                        type="button"
                        onClick={() => setSelectedGenre(null)}
                        className="px-3 py-1.5 text-xs font-semibold bg-white/10 hover:bg-white/20 text-white rounded-full"
                      >
                        Quitar filtro ×
                      </button>
                    )}
                  </div>

                  {isSearching && searchTracks.length === 0 && (
                    <div className="py-10 text-center text-sm text-zinc-400">
                      Buscando canciones y álbumes...
                    </div>
                  )}

                  {searchArtists.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-lg font-bold text-white">Artistas</h2>
                      <div className="flex gap-2.5 overflow-x-auto pb-2">
                        {searchArtists.slice(0, 12).map((art) => (
                          <div
                            key={`sr_art_${art.id}_${art.name}`}
                            onClick={() => void openArtist(art.name, art.id !== art.name ? art.id : undefined)}
                            className="w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col items-center text-center gap-1.5"
                          >
                            <CoverImage
                              src={art.coverUrl}
                              alt={art.name}
                              sizeClass="w-full aspect-square"
                              className="rounded-full shadow-lg"
                            />
                            <div className="min-w-0 w-full">
                              <p className="text-[12px] font-bold text-white truncate">{art.name}</p>
                              <p className="text-[10px] text-zinc-400 truncate">Artista</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {searchTracks.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-lg font-bold text-white">Canciones</h2>
                      <TrackTable
                        tracks={searchTracks}
                        currentTrackId={currentTrackId}
                        isPlaying={isPlaying}
                        favoriteIds={favoriteSet}
                        playlists={playlists}
                        onPlayTrack={playTrackNow}
                        onTogglePlay={handleTogglePlay}
                        onToggleFavorite={handleToggleFavorite}
                        onAddToQueue={handleAddToQueue}
                        onAddToPlaylist={handleAddToPlaylist}
                        onOpenArtist={(name) => void openArtist(name)}
                        onOpenAlbum={(name, artistHint, aid) => void openAlbum(name, artistHint, aid)}
                      />
                    </section>
                  )}

                  {searchAlbums.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-lg font-bold text-white">Álbumes y lanzamientos</h2>
                      <div className="flex gap-2.5 overflow-x-auto pb-2">
                        {searchAlbums.map((al) => {
                          const rt = 'recordType' in al ? al.recordType : undefined;
                          const typeLabel = formatReleaseTypeLabel(rt);
                          return (
                            <div
                              key={`${al.name}-${al.artist}-${'id' in al ? al.id : ''}`}
                              onClick={() =>
                                void openAlbum(al.name, al.artist, 'id' in al ? al.id : undefined)
                              }
                              className="w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors space-y-1.5"
                            >
                              <CoverImage
                                src={al.coverUrl}
                                alt={al.name}
                                sizeClass="w-full aspect-square"
                                className="rounded"
                              />
                              <div>
                                <p className="text-[12px] font-bold text-white truncate">{al.name}</p>
                                <p className="text-[10px] text-zinc-400 truncate">
                                  {al.year ? (
                                    <>
                                      <span className="font-mono-tabular">{al.year}</span> ·{' '}
                                    </>
                                  ) : null}
                                  {typeLabel} · {al.artist}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {(searchPlaylists.length > 0 || remoteSearchPlaylists.length > 0) && (
                    <section className="space-y-3">
                      <h2 className="text-lg font-bold text-white">Playlists</h2>
                      <div className="flex gap-2.5 overflow-x-auto pb-2">
                        {searchPlaylists.map((pl) => (
                          <div
                            key={pl.id}
                            onClick={() => navigateTo({ type: 'playlist', playlistId: pl.id })}
                            className="w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors space-y-1.5"
                          >
                            <CoverImage
                              src={pl.coverUrl}
                              alt={pl.name}
                              sizeClass="w-full aspect-square"
                              className="rounded"
                            />
                            <p className="text-[12px] font-bold text-white truncate">{pl.name}</p>
                          </div>
                        ))}
                        {remoteSearchPlaylists.map((pl) => (
                          <div
                            key={pl.id}
                            onClick={() => void openRemotePlaylist(pl.id)}
                            className="w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors space-y-1.5"
                          >
                            <CoverImage
                              src={pl.coverUrl}
                              alt={pl.name}
                              sizeClass="w-full aspect-square"
                              className="rounded"
                            />
                            <div>
                              <p className="text-[12px] font-bold text-white truncate">{pl.name}</p>
                              <p className="text-[10px] text-zinc-400 truncate">
                                {pl.owner} · {pl.trackCount}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {!isSearching &&
                    searchTracks.length === 0 &&
                    searchArtists.length === 0 &&
                    searchAlbums.length === 0 &&
                    searchPlaylists.length === 0 &&
                    remoteSearchPlaylists.length === 0 && (
                    <div className="py-16 text-center space-y-2">
                      <p className="text-base font-bold text-white">
                        No se encontraron resultados para "{activeSearchTerm}"
                      </p>
                      <p className="text-xs text-zinc-400 max-w-md mx-auto">
                        Prueba con el título de la canción, el artista o el nombre del álbum.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* FAVORITES VIEW */}
          {currentView.type === 'favorites' && (
            <div className="pb-10">
              <div className="bg-gradient-to-b from-[#5038a0] via-[#342569]/70 to-[#121212] px-6 pt-8 pb-6 flex flex-col sm:flex-row sm:items-end gap-6">
                <div className="w-40 h-40 sm:w-48 sm:h-48 rounded bg-gradient-to-br from-[#450af5] via-[#6b4df9] to-[#c4efd9] flex items-center justify-center shadow-2xl shrink-0">
                  <Heart className="w-16 h-16 text-white fill-white" />
                </div>
                <div className="space-y-2 min-w-0">
                  <p className="text-xs font-semibold text-white">Playlist</p>
                  <h1 className="text-3xl md:text-6xl font-extrabold text-white tracking-tight">
                    Canciones que te gustan
                  </h1>
                  <p className="text-xs text-zinc-200 pt-1">
                    {fbUser?.displayName || 'Tu biblioteca'}
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{favoriteTracks.length}</span> canciones
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    {formatTotalPlaylistDuration(favoriteTracks.map((t) => t.durationMs))}
                  </p>
                </div>
              </div>

              <div className="px-6 py-5 space-y-5">
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    disabled={favoriteTracks.length === 0}
                    onClick={() => {
                      if (favoriteTracks[0]) playTrackNow(favoriteTracks[0], favoriteTracks);
                    }}
                    aria-label="Reproducir Canciones que te gustan"
                    className="w-14 h-14 rounded-full bg-[#1ed760] hover:scale-105 disabled:opacity-40 text-black flex items-center justify-center transition-transform shadow-xl"
                  >
                    <Play className="w-6 h-6 fill-black ml-0.5" />
                  </button>
                  <button
                    type="button"
                    disabled={favoriteTracks.length === 0}
                    onClick={() => {
                      setShuffle(true);
                      const pick = favoriteTracks[Math.floor(Math.random() * favoriteTracks.length)];
                      if (pick) playTrackNow(pick, favoriteTracks);
                    }}
                    aria-label="Modo aleatorio"
                    className="p-2 text-zinc-400 hover:text-white disabled:opacity-40"
                  >
                    <Shuffle className="w-6 h-6" />
                  </button>
                </div>

                <TrackTable
                  tracks={favoriteTracks}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  favoriteIds={favoriteSet}
                  playlists={playlists}
                  inlineEntityLinks={true}
                  onPlayTrack={playTrackNow}
                  onTogglePlay={handleTogglePlay}
                  onToggleFavorite={handleToggleFavorite}
                  onAddToQueue={handleAddToQueue}
                  onAddToPlaylist={handleAddToPlaylist}
                  onOpenArtist={(name) => void openArtist(name)}
                  onOpenAlbum={openAlbum}
                  emptyMessage="Aún no tienes canciones guardadas. Pulsa + en cualquier canción o importa tus favoritos."
                />
              </div>
            </div>
          )}

          {/* PLAYLIST VIEW */}
          {currentView.type === 'playlist' && activePlaylist && (
            <div className="pb-10">
              <div className="bg-gradient-to-b from-[#2f3b44] via-[#1c2329]/70 to-[#121212] px-6 pt-8 pb-6 flex flex-col sm:flex-row sm:items-end gap-6">
                <CoverImage
                  src={activePlaylist.coverUrl}
                  alt={activePlaylist.name}
                  sizeClass="w-40 h-40 sm:w-48 sm:h-48"
                  className="rounded shadow-2xl"
                />
                <div className="space-y-2 min-w-0 flex-1">
                  <p className="text-xs font-semibold text-white">Playlist</p>
                  <h1 className="text-3xl md:text-6xl font-extrabold text-white tracking-tight break-words">
                    {activePlaylist.name}
                  </h1>
                  {activePlaylist.description && (
                    <p className="text-sm text-zinc-300 max-w-2xl">{activePlaylist.description}</p>
                  )}
                  <p className="text-xs text-zinc-200 pt-1">
                    {activePlaylist.spotifyOwner || fbUser?.displayName || 'Auralis'}
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{activePlaylistTracks.length}</span> canciones
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    {formatTotalPlaylistDuration(activePlaylistTracks.map((t) => t.durationMs))}
                  </p>
                </div>
              </div>

              <div className="px-6 py-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      disabled={activePlaylistTracks.length === 0}
                      onClick={() => {
                        const isPlayingThis =
                          isPlaying && activePlaylistTracks.some((t) => t.id === currentTrackId);
                        if (isPlayingThis) {
                          handleTogglePlay();
                        } else if (activePlaylistTracks[0]) {
                          playTrackNow(activePlaylistTracks[0], activePlaylistTracks);
                        }
                      }}
                      aria-label="Reproducir playlist"
                      className="w-14 h-14 rounded-full bg-[#1ed760] hover:scale-105 disabled:opacity-40 text-black flex items-center justify-center transition-transform shadow-xl"
                    >
                      {isPlaying && activePlaylistTracks.some((t) => t.id === currentTrackId) ? (
                        <Pause className="w-6 h-6 fill-black" />
                      ) : (
                        <Play className="w-6 h-6 fill-black ml-0.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setPlaylistModal({ mode: 'edit', playlist: activePlaylist })}
                      className="px-3.5 py-1.5 bg-white/10 hover:bg-white/20 text-white text-xs font-semibold rounded-full flex items-center gap-1.5 transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Editar</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeletePlaylist(activePlaylist.id)}
                      className="px-3.5 py-1.5 bg-white/10 hover:bg-rose-500/25 hover:text-rose-200 text-zinc-300 text-xs font-semibold rounded-full flex items-center gap-1.5 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Eliminar</span>
                    </button>
                  </div>

                  <input
                    type="text"
                    value={playlistFilterText}
                    onChange={(e) => setPlaylistFilterText(e.target.value)}
                    placeholder="Buscar en esta playlist"
                    className="px-3.5 py-1.5 text-xs bg-[#1f1f1f] rounded-full text-zinc-200 placeholder-zinc-400 focus:outline-none"
                  />
                </div>

                <TrackTable
                  tracks={activePlaylistTracks}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  favoriteIds={favoriteSet}
                  playlists={playlists}
                  inlineEntityLinks={true}
                  onPlayTrack={playTrackNow}
                  onTogglePlay={handleTogglePlay}
                  onToggleFavorite={handleToggleFavorite}
                  onAddToQueue={handleAddToQueue}
                  onAddToPlaylist={handleAddToPlaylist}
                  onRemoveFromPlaylist={(trackId) =>
                    handleRemoveFromPlaylist(activePlaylist.id, trackId)
                  }
                  onOpenArtist={(name) => void openArtist(name)}
                  onOpenAlbum={openAlbum}
                  emptyMessage="Esta playlist está vacía."
                />
              </div>
            </div>
          )}

          {/* ARTIST VIEW */}
          {currentView.type === 'artist' && (() => {
            const targetName = currentView.artistName;
            const dynArtist = dynamicArtists[targetName];
            const cachedInfo = artistInfoByName[targetName];
            const localArtistTracks = allKnownTracks.filter(
              (t) =>
                t.source !== 'radio' &&
                t.source !== 'podcast' &&
                normalizePrimaryArtistName(t.artist).toLowerCase() === targetName.toLowerCase(),
            );
            const artistTracks = dynArtist?.tracks?.length ? dynArtist.tracks : localArtistTracks;
            const artistAlbums = dynArtist?.albums ?? [];
            const filteredAlbums = artistAlbums.filter((al) => {
              if (artistDiscogFilter === 'all') return true;
              if (artistDiscogFilter === 'single_ep') {
                return al.recordType === 'single' || al.recordType === 'ep';
              }
              return al.recordType === artistDiscogFilter;
            });
            const heroCover =
              dynArtist?.coverUrl || cachedInfo?.coverUrl || artistTracks[0]?.coverUrl || '';
            const isFollowing = followedArtistsSet.has(targetName);
            const bioText = dynArtist?.bio || dynArtist?.description || cachedInfo?.bio || cachedInfo?.description;

            return (
              <div className="pb-10">
                <div className="bg-gradient-to-b from-[#1e3a34] via-[#152320]/80 to-[#121212] px-6 pt-8 pb-6 flex flex-col sm:flex-row sm:items-end gap-6">
                  <CoverImage
                    src={heroCover}
                    alt={targetName}
                    sizeClass="w-36 h-36 sm:w-44 sm:h-44"
                    className="rounded-full shadow-2xl shrink-0"
                  />
                  <div className="space-y-2 min-w-0">
                    <p className="text-xs font-bold uppercase tracking-wider text-[#1db954]">
                      Artista
                    </p>
                    <h1 className="text-3xl md:text-6xl font-extrabold text-white tracking-tight break-words">
                      {dynArtist?.name || targetName}
                    </h1>
                    <p className="text-xs text-zinc-300">
                      {formatMonthlyListeners(dynArtist?.monthlyListeners || cachedInfo?.monthlyListeners)}
                      {(dynArtist?.genres?.length || cachedInfo?.genres?.length) ? (
                        <> · {(dynArtist?.genres || cachedInfo?.genres || []).slice(0, 3).join(', ')}</>
                      ) : null}
                    </p>
                  </div>
                </div>

                <div className="px-6 py-5 space-y-8">
                  <div className="flex flex-wrap items-center gap-4">
                    <button
                      type="button"
                      disabled={artistTracks.length === 0}
                      onClick={() => {
                        if (artistTracks[0]) playTrackNow(artistTracks[0], artistTracks);
                      }}
                      aria-label={`Reproducir música de ${targetName}`}
                      className="w-14 h-14 rounded-full bg-[#1ed760] hover:scale-105 disabled:opacity-40 text-black flex items-center justify-center transition-transform shadow-xl"
                    >
                      <Play className="w-6 h-6 fill-black ml-0.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggleFollowArtist(targetName)}
                      className={`px-5 py-2 rounded-full text-xs font-bold border transition-colors ${
                        isFollowing
                          ? 'border-[#1db954] text-[#1db954] bg-[#1db954]/10'
                          : 'border-zinc-500 text-white hover:border-white'
                      }`}
                    >
                      {isFollowing ? 'Siguiendo' : 'Seguir'}
                    </button>
                  </div>

                  {loadingEntity && artistTracks.length === 0 ? (
                    <p className="text-sm text-zinc-400 py-6">Cargando discografía de {targetName}...</p>
                  ) : (
                    <>
                      <section className="space-y-3">
                        <h2 className="text-lg font-bold text-white">Populares</h2>
                        <TrackTable
                          tracks={artistTracks.slice(0, 12)}
                          currentTrackId={currentTrackId}
                          isPlaying={isPlaying}
                          favoriteIds={favoriteSet}
                          playlists={playlists}
                          inlineEntityLinks={true}
                          onPlayTrack={playTrackNow}
                          onTogglePlay={handleTogglePlay}
                          onToggleFavorite={handleToggleFavorite}
                          onAddToQueue={handleAddToQueue}
                          onAddToPlaylist={handleAddToPlaylist}
                          onOpenArtist={(name) => void openArtist(name)}
                          onOpenAlbum={(name, artistHint, aid) =>
                            void openAlbum(name, artistHint || targetName, aid)
                          }
                          emptyMessage="No hay canciones disponibles todavía para este artista."
                        />
                      </section>

                      {artistAlbums.length > 0 && (
                        <section className="space-y-4">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <h2 className="text-lg font-bold text-white">Discografía</h2>
                            <div className="flex items-center gap-1.5 overflow-x-auto">
                              {(
                                [
                                  { id: 'all', label: 'Todo' },
                                  { id: 'album', label: 'Álbumes' },
                                  { id: 'single_ep', label: 'Sencillos y EP' },
                                  { id: 'live', label: 'En directo' },
                                  { id: 'compile', label: 'Recopilatorios' },
                                ] as const
                              ).map((f) => (
                                <button
                                  key={f.id}
                                  type="button"
                                  onClick={() => setArtistDiscogFilter(f.id)}
                                  className={`px-3 py-1 text-xs font-semibold rounded-full whitespace-nowrap transition-colors ${
                                    artistDiscogFilter === f.id
                                      ? 'bg-white text-black'
                                      : 'bg-[#232323] text-zinc-200 hover:bg-[#2e2e2e]'
                                  }`}
                                >
                                  {f.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="flex gap-2.5 overflow-x-auto pb-2">
                            {filteredAlbums.map((al) => (
                              <div
                                key={`art_alb_${al.id}_${al.name}`}
                                onClick={() => void openAlbum(al.name, al.artist || targetName, al.id)}
                                className="group w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-1.5"
                              >
                                <div className="relative aspect-square w-full rounded overflow-hidden shadow-md">
                                  <CoverImage
                                    src={al.coverUrl}
                                    alt={al.name}
                                    sizeClass="w-full h-full"
                                  />
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void playAlbumDirectly(al.name, al.artist || targetName, al.id);
                                    }}
                                    aria-label={`Reproducir ${al.name}`}
                                    className="absolute bottom-1.5 right-1.5 w-7 h-7 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-xl"
                                  >
                                    <Play className="w-3 h-3 fill-black ml-0.5" />
                                  </button>
                                </div>
                                <div className="min-w-0 space-y-0.5">
                                  <p className="text-[12px] font-bold text-white truncate">{al.name}</p>
                                  <p className="text-[10px] text-zinc-400 truncate">
                                    {al.year ? `${al.year} · ` : ''}
                                    {formatReleaseTypeLabel(al.recordType)}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        </section>
                      )}

                      {bioText && (
                        <section className="space-y-2 pt-2 border-t border-white/10">
                          <h2 className="text-base font-bold text-white">Biografía</h2>
                          <p className="text-xs text-zinc-300 leading-relaxed max-w-3xl">
                            {bioText}
                          </p>
                        </section>
                      )}

                      {(() => {
                        const artistCompilations = artistAlbums.filter(
                          (al) => al.recordType === 'compile',
                        );
                        const artistLocalPlaylists = playlists.filter((pl) =>
                          pl.trackIds.some((tid) => {
                            const tr = tracksById[tid];
                            return (
                              tr &&
                              normalizePrimaryArtistName(tr.artist).toLowerCase() ===
                                targetName.toLowerCase()
                            );
                          }),
                        );
                        const artistRemotePlaylists = dynArtist?.playlists ?? [];
                        const hasAppearances =
                          artistLocalPlaylists.length > 0 ||
                          artistRemotePlaylists.length > 0 ||
                          artistCompilations.length > 0;
                        if (!hasAppearances) return null;

                        return (
                          <section className="space-y-3 pt-2 border-t border-white/10">
                            <h2 className="text-lg font-bold text-white">
                              Playlists y recopilatorios en los que aparece
                            </h2>
                            <div className="flex gap-2.5 overflow-x-auto pb-2">
                              {artistLocalPlaylists.map((pl) => (
                                <div
                                  key={`art_loc_pl_${pl.id}`}
                                  onClick={() => navigateTo({ type: 'playlist', playlistId: pl.id })}
                                  className="w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-1.5"
                                >
                                  <CoverImage
                                    src={pl.coverUrl}
                                    alt={pl.name}
                                    sizeClass="w-full aspect-square"
                                    className="rounded"
                                  />
                                  <div className="min-w-0 space-y-0.5">
                                    <p className="text-[12px] font-bold text-white truncate">{pl.name}</p>
                                    <p className="text-[10px] text-zinc-400 truncate">
                                      Tu playlist · {pl.trackIds.length} canciones
                                    </p>
                                  </div>
                                </div>
                              ))}
                              {artistRemotePlaylists.map((pl) => (
                                <div
                                  key={`art_rem_pl_${pl.id}`}
                                  onClick={() => void openRemotePlaylist(pl.id)}
                                  className="group w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-1.5"
                                >
                                  <div className="relative aspect-square w-full rounded overflow-hidden shadow-md">
                                    <CoverImage
                                      src={pl.coverUrl}
                                      alt={pl.name}
                                      sizeClass="w-full h-full"
                                    />
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void openRemotePlaylist(pl.id, true);
                                      }}
                                      aria-label={`Reproducir ${pl.name}`}
                                      className="absolute bottom-1.5 right-1.5 w-7 h-7 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-xl"
                                    >
                                      <Play className="w-3 h-3 fill-black ml-0.5" />
                                    </button>
                                  </div>
                                  <div className="min-w-0 space-y-0.5">
                                    <p className="text-[12px] font-bold text-white truncate">{pl.name}</p>
                                    <p className="text-[10px] text-zinc-400 truncate">
                                      Playlist · {pl.trackCount} canciones
                                    </p>
                                  </div>
                                </div>
                              ))}
                              {artistCompilations.map((al) => (
                                <div
                                  key={`art_comp_${al.id}_${al.name}`}
                                  onClick={() =>
                                    void openAlbum(al.name, al.artist || targetName, al.id)
                                  }
                                  className="group w-28 sm:w-32 shrink-0 bg-[#181818] hover:bg-[#282828] rounded-md p-2 cursor-pointer transition-colors flex flex-col gap-1.5"
                                >
                                  <div className="relative aspect-square w-full rounded overflow-hidden shadow-md">
                                    <CoverImage
                                      src={al.coverUrl}
                                      alt={al.name}
                                      sizeClass="w-full h-full"
                                    />
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void playAlbumDirectly(
                                          al.name,
                                          al.artist || targetName,
                                          al.id,
                                        );
                                      }}
                                      aria-label={`Reproducir ${al.name}`}
                                      className="absolute bottom-1.5 right-1.5 w-7 h-7 rounded-full bg-[#1ed760] text-black flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105 transition-all shadow-xl"
                                    >
                                      <Play className="w-3 h-3 fill-black ml-0.5" />
                                    </button>
                                  </div>
                                  <div className="min-w-0 space-y-0.5">
                                    <p className="text-[12px] font-bold text-white truncate">{al.name}</p>
                                    <p className="text-[10px] text-zinc-400 truncate">
                                      {al.year ? `${al.year} · ` : ''}
                                      Recopilatorio
                                    </p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </section>
                        );
                      })()}
                    </>
                  )}
                </div>
              </div>
            );
          })()}

          {/* ALBUM VIEW */}
          {currentView.type === 'album' && (() => {
            const albumKey = currentView.albumId || currentView.albumName;
            const dynAlbum = dynamicAlbums[albumKey] ?? dynamicAlbums[currentView.albumName];
            const album = dynAlbum ?? albumsMap.get(currentView.albumName);
            const albumTracks = album?.tracks || [];
            const recordLabel = formatReleaseTypeLabel(dynAlbum?.recordType);
            const genresText = dynAlbum?.genres?.length ? dynAlbum.genres.join(' · ') : '';
            const formattedReleaseDate = (() => {
              const raw = dynAlbum?.releaseDate;
              if (!raw) return null;
              const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
              if (!match) return raw;
              const [, y, m, d] = match;
              if (m === '01' && d === '01') return y;
              const parsed = new Date(Number(y), Number(m) - 1, Number(d));
              return Number.isNaN(parsed.getTime())
                ? raw
                : parsed.toLocaleDateString('es-ES', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  });
            })();

            return (
              <div className="pb-10">
                <div className="bg-gradient-to-b from-[#3b2f2f] via-[#1f1a1a]/70 to-[#121212] px-6 pt-8 pb-6 flex flex-col sm:flex-row sm:items-end gap-6">
                  <CoverImage
                    src={album?.coverUrl}
                    alt={album?.name || currentView.albumName}
                    sizeClass="w-40 h-40 sm:w-48 sm:h-48"
                    className="rounded shadow-2xl"
                  />
                  <div className="space-y-2 min-w-0">
                    <p className="text-xs font-semibold text-white">
                      {recordLabel}
                      {genresText ? ` · ${genresText}` : ''}
                    </p>
                    <h1 className="text-3xl md:text-6xl font-extrabold text-white tracking-tight">
                      {album?.name || currentView.albumName}
                    </h1>
                    <p className="text-xs text-zinc-200 pt-1 flex flex-wrap items-center gap-y-1">
                      {album?.artist ? (
                        <button
                          type="button"
                          onClick={() => void openArtist(album.artist)}
                          className="font-bold hover:underline"
                        >
                          {album.artist}
                        </button>
                      ) : (
                        <span className="font-bold">Álbum</span>
                      )}
                      {album?.year ? (
                        <>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span className="font-mono-tabular">
                            {album.year}
                            {dynAlbum?.reissueYear && dynAlbum.reissueYear !== album.year
                              ? ` (Edición ${dynAlbum.reissueYear})`
                              : ''}
                          </span>
                        </>
                      ) : null}
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{albumTracks.length}</span>{' '}
                      <span className="ml-1">{albumTracks.length === 1 ? 'canción' : 'canciones'}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      {formatTotalPlaylistDuration(albumTracks.map((t) => t.durationMs))}
                    </p>
                  </div>
                </div>

                <div className="px-6 py-5 space-y-5">
                  <button
                    type="button"
                    disabled={albumTracks.length === 0}
                    onClick={() => {
                      if (albumTracks[0]) playTrackNow(albumTracks[0], albumTracks);
                    }}
                    className="w-14 h-14 rounded-full bg-[#1ed760] hover:scale-105 disabled:opacity-40 text-black flex items-center justify-center transition-transform shadow-xl"
                  >
                    <Play className="w-6 h-6 fill-black ml-0.5" />
                  </button>

                  {loadingEntity && albumTracks.length === 0 ? (
                    <p className="text-sm text-zinc-400 py-6">Cargando todas las canciones del álbum...</p>
                  ) : (
                    <>
                      <TrackTable
                        tracks={albumTracks}
                        currentTrackId={currentTrackId}
                        isPlaying={isPlaying}
                        favoriteIds={favoriteSet}
                        playlists={playlists}
                        inlineEntityLinks={true}
                        onPlayTrack={playTrackNow}
                        onTogglePlay={handleTogglePlay}
                        onToggleFavorite={handleToggleFavorite}
                        onAddToQueue={handleAddToQueue}
                        onAddToPlaylist={handleAddToPlaylist}
                        onOpenArtist={(name) => void openArtist(name)}
                        onOpenAlbum={(name, artistHint, aid) =>
                          void openAlbum(name, artistHint || album?.artist, aid || currentView.albumId)
                        }
                      />

                      {(formattedReleaseDate || dynAlbum?.label || dynAlbum?.copyright) && (
                        <div className="pt-4 border-t border-white/10 space-y-1 text-xs text-zinc-400">
                          {formattedReleaseDate && (
                            <p>Fecha de lanzamiento: {formattedReleaseDate}</p>
                          )}
                          {dynAlbum?.label && <p>Sello discográfico: {dynAlbum.label}</p>}
                          {dynAlbum?.copyright && <p className="text-[11px] text-zinc-500">{dynAlbum.copyright}</p>}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })()}

          {/* HISTORY VIEW */}
          {currentView.type === 'history' && (
            <div className="px-6 py-6 max-w-4xl space-y-6 pb-10">
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-2xl font-bold text-white">Escuchado recientemente</h1>
                  <p className="text-xs text-zinc-400 mt-1">
                    Historial de reproducción de tu sesión
                  </p>
                </div>
                {history.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHistory([])}
                    className="text-xs font-semibold text-zinc-400 hover:text-white"
                  >
                    Limpiar
                  </button>
                )}
              </div>

              {history.length === 0 ? (
                <div className="py-14 text-center border border-white/10 rounded-lg bg-[#181818]">
                  <Compass className="w-8 h-8 text-zinc-500 mx-auto mb-2" />
                  <p className="text-sm text-zinc-400">
                    Todavía no has reproducido ninguna canción.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-white/5 bg-[#181818] rounded-lg overflow-hidden">
                  {history.map((item) => {
                    const trackObj = tracksById[item.trackId];
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-white/[0.06] transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <CoverImage
                            src={item.coverUrl}
                            alt={item.title}
                            sizeClass="w-10 h-10"
                            className="rounded"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-white truncate">{item.title}</p>
                            <button
                              type="button"
                              onClick={() => void openArtist(item.artist)}
                              className="text-xs text-zinc-400 hover:text-white hover:underline truncate block text-left"
                            >
                              {item.artist}
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="text-xs font-mono-tabular text-zinc-500">
                            {new Date(item.playedAtMs).toLocaleTimeString('es-ES', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          {trackObj && (
                            <button
                              type="button"
                              onClick={() => playTrackNow(trackObj)}
                              aria-label={`Reproducir ${item.title}`}
                              className="p-2 rounded-full bg-[#1ed760] text-black hover:scale-105 transition-transform"
                            >
                              <Play className="w-3.5 h-3.5 fill-black ml-0.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* RADIO STATIONS VIEW */}
          {currentView.type === 'radio' && (
            <div className="bg-gradient-to-b from-[#173026]/80 via-[#121212] to-[#121212] px-5 md:px-6 py-6 space-y-6 pb-10">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-16 h-16 md:w-20 md:h-20 rounded-xl bg-gradient-to-br from-[#1db954] to-emerald-800 flex items-center justify-center shadow-2xl shrink-0">
                    <Radio className="w-8 h-8 md:w-10 md:h-10 text-black" />
                  </div>
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-[#1db954]">
                      En directo
                    </p>
                    <h1 className="text-2xl md:text-4xl font-extrabold text-white tracking-tight">
                      Emisoras de radio
                    </h1>
                    <p className="text-xs text-zinc-300 mt-1">
                      Emisoras en directo de España y el mundo · busca por nombre, ciudad o dial FM
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  {(
                    [
                      { id: 'ES', label: 'España' },
                      { id: 'ALL', label: 'Internacional' },
                      { id: 'FAV', label: `Favoritas (${favoriteRadios.length})` },
                    ] as const
                  ).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setRadioCountry(c.id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-full transition-colors flex items-center gap-1.5 ${
                        radioCountry === c.id
                          ? 'bg-white text-black'
                          : 'bg-white/10 text-zinc-200 hover:bg-white/15'
                      }`}
                    >
                      {c.id === 'FAV' && (
                        <Heart
                          className={`w-3.5 h-3.5 ${
                            radioCountry === 'FAV'
                              ? 'fill-black text-black'
                              : favoriteRadios.length > 0
                                ? 'fill-[#1db954] text-[#1db954]'
                                : ''
                          }`}
                        />
                      )}
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <form
                  action="."
                  onSubmit={(e) => {
                    e.preventDefault();
                    radioSearchInputRef.current?.blur();
                    (document.activeElement as HTMLElement | null)?.blur?.();
                  }}
                  className="relative flex-1 max-w-md"
                >
                  <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={radioSearchInputRef}
                    type="search"
                    enterKeyHint="search"
                    value={radioQuery}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                        (document.activeElement as HTMLElement | null)?.blur?.();
                      }
                    }}
                    onChange={(e) => setRadioQuery(e.target.value)}
                    placeholder="Buscar emisora o dial FM (ej. Rock FM, 101.7, 93.9)..."
                    className="w-full h-10 pl-10 pr-8 text-sm bg-[#242424] border border-white/10 focus:border-white/40 rounded-full text-white placeholder-zinc-400 focus:outline-none [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
                  />
                  {radioQuery && (
                    <button
                      type="button"
                      onClick={() => setRadioQuery('')}
                      aria-label="Limpiar búsqueda de radio"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </form>

                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  {(
                    [
                      { id: 'all', label: 'Destacadas' },
                      { id: 'pop', label: 'Pop' },
                      { id: 'rock', label: 'Rock' },
                      { id: 'indie', label: 'Indie' },
                      { id: 'electronic', label: 'Electrónica' },
                      { id: 'jazz', label: 'Jazz' },
                      { id: '80s', label: '80s' },
                      { id: 'latin', label: 'Latino' },
                      { id: 'news', label: 'Noticias' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setRadioTag(t.id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-full whitespace-nowrap shrink-0 transition-colors ${
                        radioTag === t.id
                          ? 'bg-[#1db954] text-black'
                          : 'bg-[#232323] text-zinc-200 hover:bg-[#2e2e2e]'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {radioCountry !== 'FAV' &&
                favoriteRadios.length > 0 &&
                !radioQuery.trim() &&
                radioTag === 'all' && (
                  <section className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-bold text-white flex items-center gap-2">
                        <Heart className="w-4 h-4 fill-[#1db954] text-[#1db954]" />
                        Tus emisoras favoritas
                      </h2>
                      <button
                        type="button"
                        onClick={() => setRadioCountry('FAV')}
                        className="text-xs font-semibold text-zinc-400 hover:text-white transition-colors"
                      >
                        Ver todas ({favoriteRadios.length})
                      </button>
                    </div>
                    <div className="flex gap-2.5 overflow-x-auto pb-1">
                      {favoriteRadios.map((st) => {
                        const active = currentTrackId === st.id;
                        const favTracks = favoriteRadios.map(stationToTrack);
                        const tr = stationToTrack(st);
                        return (
                          <div
                            key={`fav_strip_${st.id}`}
                            onClick={() => {
                              if (active) handleTogglePlay();
                              else playTrackNow(tr, favTracks);
                            }}
                            className={`group shrink-0 w-44 rounded-lg p-2.5 cursor-pointer transition-colors flex items-center gap-2.5 ${
                              active
                                ? 'bg-[#1db954]/15 border border-[#1db954]/50'
                                : 'bg-[#181818] hover:bg-[#282828] border border-white/5'
                            }`}
                          >
                            <div className="relative w-11 h-11 rounded overflow-hidden bg-black/50 shrink-0">
                              <CoverImage src={st.coverUrl} alt={st.name} sizeClass="w-full h-full" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p
                                className={`text-xs font-bold truncate ${
                                  active ? 'text-[#1db954]' : 'text-white'
                                }`}
                              >
                                {st.name}
                              </p>
                              <p className="text-[10px] text-zinc-400 truncate">
                                {st.dialLabel ? st.dialLabel.split(' · ')[0] : st.tags[0] || st.country}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleFavoriteRadio(st);
                              }}
                              aria-label={`Quitar ${st.name} de favoritas`}
                              className="p-1 text-[#1db954] hover:scale-110 transition-transform shrink-0"
                            >
                              <Heart className="w-3.5 h-3.5 fill-[#1db954]" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

              {loadingRadio && displayedRadioStations.length === 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                  {Array.from({ length: 10 }).map((_, idx) => (
                    <div key={idx} className="bg-[#181818] rounded-lg p-3 space-y-2.5 animate-pulse">
                      <div className="aspect-square w-full rounded bg-white/10" />
                      <div className="h-3.5 bg-white/10 rounded w-3/4" />
                      <div className="h-2.5 bg-white/10 rounded w-1/2" />
                    </div>
                  ))}
                </div>
              ) : displayedRadioStations.length === 0 ? (
                <div className="py-14 text-center border border-white/10 rounded-lg bg-[#181818]">
                  <Radio className="w-8 h-8 text-zinc-500 mx-auto mb-2" />
                  <p className="text-sm text-zinc-300">
                    {radioCountry === 'FAV'
                      ? 'Todavía no tienes emisoras favoritas. Pulsa el corazón en cualquier emisora para guardarla.'
                      : 'No se encontraron emisoras con esos filtros.'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
                  {displayedRadioStations.map((st) => {
                    const active = currentTrackId === st.id;
                    const isFavStation = favoriteRadioSet.has(st.id);
                    const stationTracks = displayedRadioStations.map(stationToTrack);
                    const tr = stationToTrack(st);
                    return (
                      <div
                        key={st.id}
                        onClick={() => {
                          if (active) handleTogglePlay();
                          else playTrackNow(tr, stationTracks);
                        }}
                        className={`group rounded-lg p-3 cursor-pointer transition-colors flex flex-col gap-2.5 ${
                          active
                            ? 'bg-[#1db954]/15 border border-[#1db954]/50'
                            : 'bg-[#181818] hover:bg-[#282828] border border-transparent'
                        }`}
                      >
                        <div className="relative aspect-square w-full rounded-md overflow-hidden bg-black/50 shadow-md">
                          <CoverImage
                            src={st.coverUrl}
                            alt={st.name}
                            sizeClass="w-full h-full"
                          />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleFavoriteRadio(st);
                            }}
                            aria-label={
                              isFavStation
                                ? `Quitar ${st.name} de favoritas`
                                : `Guardar ${st.name} en favoritas`
                            }
                            title={
                              isFavStation ? 'Quitar de favoritas' : 'Guardar emisora en favoritas'
                            }
                            className={`absolute top-2 right-2 w-8 h-8 rounded-full bg-black/70 backdrop-blur-sm flex items-center justify-center transition-all ${
                              isFavStation
                                ? 'text-[#1db954] opacity-100'
                                : 'text-zinc-200 hover:text-white opacity-90 sm:opacity-0 sm:group-hover:opacity-100'
                            }`}
                          >
                            <Heart
                              className={`w-4 h-4 ${isFavStation ? 'fill-[#1db954]' : ''}`}
                            />
                          </button>
                          {active && isPlaying && (
                            <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/80 text-[#1db954] text-[10px] font-bold flex items-center gap-1">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#1db954] animate-pulse" />
                              EN DIRECTO
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (active) handleTogglePlay();
                              else playTrackNow(tr, stationTracks);
                            }}
                            aria-label={active && isPlaying ? `Pausar ${st.name}` : `Escuchar ${st.name}`}
                            className={`absolute bottom-2 right-2 w-9 h-9 rounded-full bg-[#1ed760] text-black flex items-center justify-center shadow-xl transition-all ${
                              active
                                ? 'opacity-100 translate-y-0'
                                : 'opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 hover:scale-105'
                            }`}
                          >
                            {active && isPlaying ? (
                              <Pause className="w-4 h-4 fill-black" />
                            ) : (
                              <Play className="w-4 h-4 fill-black ml-0.5" />
                            )}
                          </button>
                        </div>
                        <div className="min-w-0 space-y-0.5">
                          <p
                            className={`text-xs font-bold truncate ${
                              active ? 'text-[#1db954]' : 'text-white'
                            }`}
                          >
                            {st.name}
                          </p>
                          {st.dialLabel && (
                            <p className="text-[11px] font-medium text-[#1db954] truncate">
                              {st.dialLabel}
                            </p>
                          )}
                          <p className="text-[11px] text-zinc-400 truncate">
                            {st.tags[0] || st.country}
                            {st.bitrate ? ` · ${st.bitrate} kbps` : ''}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* PODCASTS DIRECTORY VIEW */}
          {currentView.type === 'podcasts' && (
            <div className="bg-gradient-to-b from-[#2b1f3b]/75 via-[#121212] to-[#121212] px-5 md:px-6 py-6 space-y-6 pb-10">
              <div className="flex items-center gap-4">
                <div className="w-16 h-16 md:w-20 md:h-20 rounded-xl bg-gradient-to-br from-purple-500 to-indigo-800 flex items-center justify-center shadow-2xl shrink-0">
                  <Mic className="w-8 h-8 md:w-10 md:h-10 text-white" />
                </div>
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-purple-300">
                    Programas y episodios
                  </p>
                  <h1 className="text-2xl md:text-4xl font-extrabold text-white tracking-tight">
                    Podcasts
                  </h1>
                  <p className="text-xs text-zinc-300 mt-1">
                    Descubre los podcasts más escuchados y reproduce sus episodios completos
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <form
                  action="."
                  onSubmit={(e) => {
                    e.preventDefault();
                    podcastSearchInputRef.current?.blur();
                    (document.activeElement as HTMLElement | null)?.blur?.();
                  }}
                  className="relative flex-1 max-w-md"
                >
                  <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={podcastSearchInputRef}
                    type="search"
                    enterKeyHint="search"
                    value={podcastQuery}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                        (document.activeElement as HTMLElement | null)?.blur?.();
                      }
                    }}
                    onChange={(e) => setPodcastQuery(e.target.value)}
                    placeholder="Buscar podcasts o temas..."
                    className="w-full h-10 pl-10 pr-8 text-sm bg-[#242424] border border-white/10 focus:border-white/40 rounded-full text-white placeholder-zinc-400 focus:outline-none [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
                  />
                  {podcastQuery && (
                    <button
                      type="button"
                      onClick={() => setPodcastQuery('')}
                      aria-label="Limpiar búsqueda de podcasts"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </form>

                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  {(
                    [
                      { id: 'all', label: 'Top España' },
                      { id: 'Música', label: 'Música' },
                      { id: 'Comedia', label: 'Comedia' },
                      { id: 'Noticias', label: 'Noticias' },
                      { id: 'Historia', label: 'Historia' },
                      { id: 'Tecnología', label: 'Tecnología' },
                      { id: 'Cultura', label: 'Cultura' },
                      { id: 'Deportes', label: 'Deportes' },
                      { id: 'Ciencia', label: 'Ciencia' },
                    ] as const
                  ).map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => setPodcastGenre(g.id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-full whitespace-nowrap shrink-0 transition-colors ${
                        podcastGenre === g.id
                          ? 'bg-[#1db954] text-black'
                          : 'bg-[#232323] text-zinc-200 hover:bg-[#2e2e2e]'
                      }`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </div>

              {loadingPodcasts && podcasts.length === 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                  {Array.from({ length: 10 }).map((_, idx) => (
                    <div key={idx} className="bg-[#181818] rounded-lg p-3 space-y-2.5 animate-pulse">
                      <div className="aspect-square w-full rounded bg-white/10" />
                      <div className="h-3.5 bg-white/10 rounded w-4/5" />
                      <div className="h-2.5 bg-white/10 rounded w-3/5" />
                    </div>
                  ))}
                </div>
              ) : podcasts.length === 0 ? (
                <div className="py-14 text-center border border-white/10 rounded-lg bg-[#181818]">
                  <Mic className="w-8 h-8 text-zinc-500 mx-auto mb-2" />
                  <p className="text-sm text-zinc-300">
                    No se encontraron podcasts para esa búsqueda.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
                  {podcasts.map((pod) => (
                    <div
                      key={pod.id}
                      onClick={() => void openPodcast(pod.id, pod.title, pod.author, pod.coverUrl)}
                      className="group bg-[#181818] hover:bg-[#282828] rounded-lg p-3 cursor-pointer transition-colors flex flex-col gap-2.5"
                    >
                      <div className="aspect-square w-full rounded-md overflow-hidden shadow-md">
                        <CoverImage
                          src={pod.coverUrl}
                          alt={pod.title}
                          sizeClass="w-full h-full"
                          className="group-hover:scale-[1.03] transition-transform duration-300"
                        />
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-xs font-bold text-white truncate">{pod.title}</p>
                        <p className="text-[11px] text-zinc-400 truncate">{pod.author}</p>
                        <p className="text-[10px] text-zinc-500 truncate">{pod.genre}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* PODCAST SHOW DETAIL VIEW */}
          {currentView.type === 'podcast' && (() => {
            const detail = podcastDetails[currentView.podcastId];
            const showInfo = detail?.podcast ?? {
              id: currentView.podcastId,
              title: currentView.title || 'Podcast',
              author: currentView.author || 'Creador',
              coverUrl: currentView.coverUrl || '',
              genre: 'Podcast',
            };
            const episodes = detail?.episodes ?? [];
            const epTracks = episodes.map(episodeToTrack);
            return (
              <div className="pb-10">
                <div className="bg-gradient-to-b from-[#3b2957] via-[#1f172b] to-[#121212] px-6 py-7 flex flex-col sm:flex-row items-start sm:items-end gap-6">
                  <CoverImage
                    src={showInfo.coverUrl}
                    alt={showInfo.title}
                    sizeClass="w-40 h-40 md:w-48 md:h-48"
                    className="rounded-lg shadow-2xl shrink-0"
                  />
                  <div className="space-y-2 min-w-0">
                    <p className="text-xs font-bold uppercase tracking-wider text-purple-300">
                      Podcast · {showInfo.genre}
                    </p>
                    <h1 className="text-3xl md:text-5xl font-extrabold text-white tracking-tight">
                      {showInfo.title}
                    </h1>
                    <p className="text-sm text-zinc-200 font-semibold">{showInfo.author}</p>
                    {episodes.length > 0 && (
                      <p className="text-xs text-zinc-400">
                        {episodes.length} episodios recientes disponibles
                      </p>
                    )}
                  </div>
                </div>

                <div className="px-6 py-5 space-y-5">
                  {episodes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => playTrackNow(epTracks[0], epTracks)}
                      className="px-5 py-2.5 rounded-full bg-[#1ed760] hover:scale-105 text-black text-xs font-bold inline-flex items-center gap-2 transition-transform shadow-xl"
                    >
                      <Play className="w-4 h-4 fill-black" />
                      Reproducir último episodio
                    </button>
                  )}

                  {loadingPodcastDetail && episodes.length === 0 ? (
                    <p className="text-sm text-zinc-400 py-6">Cargando episodios del podcast...</p>
                  ) : episodes.length === 0 ? (
                    <div className="py-10 text-center border border-white/10 rounded-lg bg-[#181818]">
                      <p className="text-sm text-zinc-400">
                        No se encontraron episodios reproducibles para este programa.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-white/10 bg-[#181818] rounded-xl overflow-hidden">
                      {episodes.map((ep, idx) => {
                        const tr = epTracks[idx];
                        const active = currentTrackId === tr.id;
                        return (
                          <div
                            key={ep.id}
                            onClick={() => {
                              if (active) handleTogglePlay();
                              else playTrackNow(tr, epTracks);
                            }}
                            className={`p-4 flex items-start justify-between gap-4 cursor-pointer transition-colors ${
                              active ? 'bg-white/10' : 'hover:bg-white/[0.05]'
                            }`}
                          >
                            <div className="flex items-start gap-3.5 min-w-0 flex-1">
                              <CoverImage
                                src={ep.coverUrl}
                                alt={ep.title}
                                sizeClass="w-12 h-12"
                                className="rounded shrink-0 mt-0.5"
                              />
                              <div className="min-w-0 space-y-1">
                                <p
                                  className={`text-sm font-bold leading-snug ${
                                    active ? 'text-[#1db954]' : 'text-white'
                                  }`}
                                >
                                  {ep.title}
                                </p>
                                {ep.description && (
                                  <p className="text-xs text-zinc-400 line-clamp-2 leading-relaxed">
                                    {ep.description}
                                  </p>
                                )}
                                <p className="text-[11px] text-zinc-500 font-mono-tabular">
                                  {ep.releaseDate ? `${ep.releaseDate} · ` : ''}
                                  {formatDurationMs(ep.durationMs)}
                                </p>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (active) handleTogglePlay();
                                else playTrackNow(tr, epTracks);
                              }}
                              aria-label={active && isPlaying ? `Pausar ${ep.title}` : `Reproducir ${ep.title}`}
                              className="w-9 h-9 rounded-full bg-[#1ed760] text-black flex items-center justify-center shrink-0 hover:scale-105 transition-transform shadow-md mt-1"
                            >
                              {active && isPlaying ? (
                                <Pause className="w-4 h-4 fill-black" />
                              ) : (
                                <Play className="w-4 h-4 fill-black ml-0.5" />
                              )}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* IMPORTER VIEW */}
          {currentView.type === 'import' && (
            <div className="px-6 py-6">
              <SpotifyImporter onImportComplete={handleImportComplete} />
            </div>
          )}
        </main>

        {/* Right Panel: Now Playing / Queue / Lyrics / EQ */}
        {activeDrawer && (
          <RightPanel
            activeTab={activeDrawer}
            currentTrack={currentTrack}
            artistInfo={
              currentTrack
                ? artistInfoByName[normalizePrimaryArtistName(currentTrack.artist)]
                : undefined
            }
            lyricsData={currentTrack ? lyricsByTrackId[currentTrack.id] : undefined}
            isPlaying={isPlaying}
            positionSec={positionSec}
            queue={queue}
            upcomingContext={upcomingContext}
            isFavorite={Boolean(
              currentTrack &&
                (currentTrack.source === 'radio'
                  ? favoriteRadioSet.has(currentTrack.id)
                  : favoriteSet.has(currentTrack.id)),
            )}
            followedArtists={followedArtistsSet}
            eqPreset={eqPreset}
            eqBands={eqBands}
            onClose={() => setActiveDrawer(null)}
            onSelectTab={(tab) => setActiveDrawer(tab)}
            onPlayTrack={(track) => playTrackNow(track)}
            onSeek={(sec) => {
              setPositionSec(sec);
              audioEngine.seek(sec);
            }}
            onToggleFavorite={() => {
              if (currentTrack) handleToggleFavorite(currentTrack);
            }}
            onToggleFollowArtist={handleToggleFollowArtist}
            onOpenArtist={(name) => void openArtist(name)}
            onOpenAlbum={(albumName, artistHint, albumId) => {
              if (currentTrack?.source === 'radio') {
                navigateTo({ type: 'radio' });
              } else if (currentTrack?.source === 'podcast' && currentTrack.albumId) {
                void openPodcast(
                  currentTrack.albumId,
                  currentTrack.album,
                  currentTrack.artist,
                  currentTrack.coverUrl,
                );
              } else {
                void openAlbum(albumName, artistHint, albumId);
              }
            }}
            onMoveQueueItem={handleMoveQueueItem}
            onRemoveFromQueue={(index) =>
              setQueue((prev) => prev.filter((_, i) => i !== index))
            }
            onClearQueue={() => setQueue([])}
            onSelectEqPreset={handleSelectEqPreset}
            onUpdateEqBand={handleUpdateEqBand}
          />
        )}
      </div>

      {/* Bottom Black Spotify Player Bar */}
      <PlayerBar
        currentTrack={currentTrack}
        isPlaying={isPlaying}
        positionSec={positionSec}
        durationSec={durationSec}
        volume={volume}
        muted={muted}
        shuffle={shuffle}
        repeatMode={repeatMode}
        isFavorite={Boolean(
          currentTrack &&
            (currentTrack.source === 'radio'
              ? favoriteRadioSet.has(currentTrack.id)
              : favoriteSet.has(currentTrack.id)),
        )}
        activeDrawer={activeDrawer}
        audioQuality={audioQuality}
        sleepMinutesLeft={sleepMinutesLeft}
        onTogglePlay={handleTogglePlay}
        onPrev={handlePrevTrack}
        onNext={handleNextTrack}
        onSeek={(sec) => {
          setPositionSec(sec);
          audioEngine.seek(sec);
        }}
        onVolumeChange={handleVolumeChange}
        onToggleMute={handleToggleMute}
        onToggleShuffle={handleToggleShuffle}
        onCycleRepeat={handleCycleRepeat}
        onToggleFavorite={() => {
          if (currentTrack) handleToggleFavorite(currentTrack);
        }}
        onToggleDrawer={(tab) => setActiveDrawer((curr) => (curr === tab ? null : tab))}
        onOpenArtist={(name) => void openArtist(name)}
        onOpenAlbum={openAlbum}
        onOpenRadio={() => navigateTo({ type: 'radio' })}
        onOpenPodcast={(podcastId, title, author, coverUrl) =>
          void openPodcast(podcastId, title, author, coverUrl)
        }
        onChangeQuality={handleChangeQuality}
        onSetSleepTimer={(mins) => {
          setSleepMinutesLeft(mins);
          showToast(
            mins === null
              ? 'Temporizador desactivado'
              : `La música se pausará en ${mins} minutos`,
          );
        }}
        onOpenFullscreen={() => setFullscreenOpen(true)}
      />

      {/* Fullscreen Now Playing Overlay */}
      {fullscreenOpen && currentTrack && (
        <FullscreenPlayer
          track={currentTrack}
          lyricsData={lyricsByTrackId[currentTrack.id]}
          isPlaying={isPlaying}
          positionSec={positionSec}
          durationSec={durationSec}
          volume={volume}
          muted={muted}
          shuffle={shuffle}
          repeatMode={repeatMode}
          isFavorite={
            currentTrack.source === 'radio'
              ? favoriteRadioSet.has(currentTrack.id)
              : favoriteSet.has(currentTrack.id)
          }
          onClose={() => setFullscreenOpen(false)}
          onTogglePlay={handleTogglePlay}
          onPrev={handlePrevTrack}
          onNext={handleNextTrack}
          onSeek={(sec) => {
            setPositionSec(sec);
            audioEngine.seek(sec);
          }}
          onVolumeChange={handleVolumeChange}
          onToggleMute={handleToggleMute}
          onToggleShuffle={handleToggleShuffle}
          onCycleRepeat={handleCycleRepeat}
          onToggleFavorite={() => handleToggleFavorite(currentTrack)}
        />
      )}

      {/* Playlist Create/Edit Modal */}
      {playlistModal && (
        <PlaylistModal
          mode={playlistModal.mode}
          initialName={playlistModal.mode === 'edit' ? playlistModal.playlist.name : ''}
          initialDescription={
            playlistModal.mode === 'edit' ? playlistModal.playlist.description : ''
          }
          onClose={() => setPlaylistModal(null)}
          onSave={handleSavePlaylistModal}
        />
      )}

      {/* GitHub ZIP Export Modal */}
      {githubZipModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#181818] border border-white/10 rounded-2xl p-5 shadow-2xl text-white">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#1db954]/15 flex items-center justify-center shrink-0">
                  <FolderArchive className="w-5 h-5 text-[#1db954]" />
                </div>
                <div>
                  <h3 className="text-base font-bold leading-tight">Exportar ZIP para GitHub</h3>
                  <p className="text-xs text-zinc-400">
                    Incluye el proyecto completo y <span className="text-zinc-200 font-medium">LEEME.md</span> sin claves privadas
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGithubZipModalOpen(false)}
                aria-label="Cerrar"
                className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {githubZipError && (
              <div className="mb-4 p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-xs text-red-200">
                {githubZipError}
              </div>
            )}

            <div className="space-y-2.5">
              {downloadingZip ? (
                <button
                  type="button"
                  disabled
                  className="w-full py-2.5 px-4 rounded-full bg-[#1db954]/70 text-black text-sm font-bold flex items-center justify-center gap-2 cursor-wait"
                >
                  <Download className="w-4 h-4 animate-bounce" />
                  <span>Generando auralis-github.zip...</span>
                </button>
              ) : zipBlobUrl ? (
                <a
                  href={zipBlobUrl}
                  download="auralis-github.zip"
                  className="w-full py-2.5 px-4 rounded-full bg-[#1ed760] hover:bg-[#1db954] text-black text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>
                    Descargar auralis-github.zip{zipSizeMb ? ` (${zipSizeMb} MB)` : ''}
                  </span>
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleDownloadGithubZip()}
                  className="w-full py-2.5 px-4 rounded-full bg-[#1ed760] hover:bg-[#1db954] text-black text-sm font-bold flex items-center justify-center gap-2 transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>Reintentar descarga ZIP</span>
                </button>
              )}

              <a
                href="/api/export/github-zip"
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-2.5 px-4 rounded-full bg-white/10 hover:bg-white/15 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Abrir descarga directa en nueva pestaña</span>
              </a>
            </div>

            <div className="mt-4 pt-4 border-t border-white/10 space-y-2">
              <p className="text-[11px] text-zinc-400">
                Si la vista previa bloquea las descargas automáticas, abre la descarga en una pestaña nueva o copia este enlace en tu navegador:
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={
                    typeof window !== 'undefined'
                      ? `${window.location.origin}/api/export/github-zip`
                      : '/api/export/github-zip'
                  }
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-black/50 border border-white/10 text-[11px] text-zinc-300 font-mono truncate focus:outline-none focus:border-[#1db954]"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyZipLink()}
                  className="px-3 py-1.5 rounded-lg bg-[#242424] hover:bg-[#303030] text-xs font-semibold text-white flex items-center gap-1.5 shrink-0 transition-colors"
                >
                  {zipLinkCopied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#1db954]" />
                      <span>Copiado</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copiar</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Subtle Toast */}
      {toastMsg && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-50 px-4 py-2 bg-[#1ed760] text-black text-xs font-bold rounded-full shadow-2xl">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
