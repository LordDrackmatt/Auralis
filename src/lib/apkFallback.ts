import { Capacitor } from '@capacitor/core';
import { formatDialLabel, SPANISH_FM_STATIONS } from '../data/spanishRadio';
import type {
  ArtistBioMetadata,
  FollowedArtistRef,
  LyricLine,
  PodcastEpisode,
  PodcastShow,
  RadioStation,
  ReleaseType,
  Track,
} from '../types/music';
import {
  fetchAlbumCatalogNative,
  fetchArtistCatalogNative,
  fetchArtistInfoNative,
  fetchLyricsNative,
  fetchNewReleasesNative,
  fetchPlaylistCatalogNative,
  fetchPodcastDetailNative,
  fetchRecommendedStylesNative,
  importSpotifyNative,
  resolveDirectAudioUrlNative,
  resolveFullTrackNative,
  searchCatalogNative,
  type ImportedPlaylistPayload,
  type NewReleaseItem,
  type RecommendedStyleGroup,
  type SearchAlbumResult,
  type SearchArtistResult,
  type SearchPlaylistResult,
} from './nativeCatalog';

export type {
  FollowedArtistRef,
  ImportedPlaylistPayload,
  NewReleaseItem,
  RecommendedStyleGroup,
  SearchAlbumResult,
  SearchArtistResult,
  SearchPlaylistResult,
};

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getApiBaseUrl(): string {
  const configured = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (typeof window !== 'undefined') {
    const saved = window.localStorage.getItem('sonora_api_base')?.trim();
    if (saved) return saved.replace(/\/+$/, '');
  }
  return '';
}

export function apiUrl(path: string): string {
  const base = getApiBaseUrl();
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function hasBackendServer(): boolean {
  if (!isNativeApp()) return true;
  return Boolean(getApiBaseUrl());
}

export function resolveRadioStreamUrl(streamUrl: string): string {
  if (hasBackendServer()) {
    return apiUrl(`/api/radio/stream?url=${encodeURIComponent(streamUrl)}`);
  }
  return streamUrl;
}

export async function resolveAudioStreamUrl(
  videoId: string,
  forceRefresh = false,
): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
  if (hasBackendServer()) {
    return apiUrl(`/api/catalog/audio-stream?videoId=${encodeURIComponent(videoId)}`);
  }
  return resolveDirectAudioUrlNative(videoId, forceRefresh);
}

export async function fetchFullTrackVideoIds(
  title: string,
  artist: string,
  durationSec?: number,
): Promise<string[]> {
  if (hasBackendServer()) {
    try {
      const params = new URLSearchParams({ title, artist });
      if (durationSec && durationSec > 35) {
        params.set('durationSec', String(Math.round(durationSec)));
      }
      const resp = await fetch(apiUrl(`/api/catalog/full-track?${params.toString()}`), {
        signal: AbortSignal.timeout(4800),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { videoIds?: string[] };
        if (Array.isArray(data.videoIds) && data.videoIds.length > 0) {
          return data.videoIds;
        }
      }
    } catch {
      // Fall through to client/native resolver if native or unreachable
    }
    if (!isNativeApp()) return [];
  }

  return resolveFullTrackNative(title, artist, durationSec);
}

export async function searchCatalog(
  query: string,
  signal?: AbortSignal,
): Promise<{
  tracks: Track[];
  artists: SearchArtistResult[];
  albums: SearchAlbumResult[];
  playlists: SearchPlaylistResult[];
}> {
  if (hasBackendServer()) {
    const resp = await fetch(apiUrl(`/api/search?q=${encodeURIComponent(query)}`), { signal });
    if (!resp.ok) throw new Error('search failed');
    const data = (await resp.json()) as {
      tracks?: Track[];
      artists?: SearchArtistResult[];
      albums?: SearchAlbumResult[];
      playlists?: SearchPlaylistResult[];
    };
    return {
      tracks: data.tracks ?? [],
      artists: data.artists ?? [],
      albums: data.albums ?? [],
      playlists: data.playlists ?? [],
    };
  }
  return searchCatalogNative(query, signal);
}

export async function fetchRecommendedStyles(): Promise<RecommendedStyleGroup[]> {
  if (hasBackendServer()) {
    try {
      const resp = await fetch(apiUrl('/api/catalog/recommended-styles'));
      if (resp.ok) {
        const data = (await resp.json()) as { styles?: RecommendedStyleGroup[] };
        if (data.styles?.length) return data.styles;
      }
    } catch {
      // Fall back below if native
    }
    if (!isNativeApp()) return [];
  }
  return fetchRecommendedStylesNative();
}

export async function fetchNewReleases(
  artists: string[],
  styles: string[],
  signal?: AbortSignal,
  artistRefs?: FollowedArtistRef[],
): Promise<NewReleaseItem[]> {
  if (hasBackendServer()) {
    try {
      const resp = await fetch(apiUrl('/api/catalog/new-releases'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ artists, styles, artistRefs }),
        signal,
      });
      if (resp.ok) {
        const data = (await resp.json()) as { items?: NewReleaseItem[] };
        return data.items ?? [];
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
    }
    if (!isNativeApp()) return [];
  }
  return fetchNewReleasesNative(artists, styles, signal, artistRefs);
}

export async function fetchArtistInfo(artistName: string): Promise<ArtistBioMetadata | null> {
  if (hasBackendServer()) {
    try {
      const resp = await fetch(
        apiUrl(`/api/catalog/artist-info?name=${encodeURIComponent(artistName)}`),
        { signal: AbortSignal.timeout(6000) },
      );
      if (resp.ok) return (await resp.json()) as ArtistBioMetadata;
    } catch {
      // Ignore
    }
    if (!isNativeApp()) return null;
  }
  return fetchArtistInfoNative(artistName);
}

export async function fetchLyrics(
  title: string,
  artist: string,
  album?: string,
  durationSec?: number,
): Promise<{ synced: boolean; lines: LyricLine[]; plainLines: string[] }> {
  if (hasBackendServer()) {
    try {
      const params = new URLSearchParams({ title, artist });
      if (album) params.set('album', album);
      if (durationSec && durationSec > 0) params.set('durationSec', String(Math.round(durationSec)));
      const resp = await fetch(apiUrl(`/api/catalog/lyrics?${params.toString()}`), {
        signal: AbortSignal.timeout(6500),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          synced?: boolean;
          lines?: LyricLine[];
          plainLines?: string[];
        };
        return {
          synced: Boolean(data.synced),
          lines: data.lines ?? [],
          plainLines: data.plainLines ?? [],
        };
      }
    } catch {
      // Ignore
    }
    if (!isNativeApp()) return { synced: false, lines: [], plainLines: [] };
  }
  return fetchLyricsNative(title, artist, album, durationSec);
}

export async function fetchArtistCatalog(
  artistName: string,
  artistId?: string,
): Promise<{
  artist: (ArtistBioMetadata & { id?: string; coverUrl: string; monthlyListeners: number }) | null;
  tracks: Track[];
  albums: SearchAlbumResult[];
  playlists?: SearchPlaylistResult[];
}> {
  if (hasBackendServer()) {
    const params = new URLSearchParams({ name: artistName });
    if (artistId) params.set('id', artistId);
    const resp = await fetch(apiUrl(`/api/catalog/artist?${params.toString()}`));
    if (!resp.ok) return { artist: null, tracks: [], albums: [], playlists: [] };
    return (await resp.json()) as {
      artist: (ArtistBioMetadata & { id?: string; coverUrl: string; monthlyListeners: number }) | null;
      tracks: Track[];
      albums: SearchAlbumResult[];
      playlists?: SearchPlaylistResult[];
    };
  }
  return fetchArtistCatalogNative(artistName, artistId || '');
}

export async function fetchAlbumCatalog(
  albumName: string,
  artistHint?: string,
  albumId?: string,
): Promise<{
  album: {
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
  } | null;
  tracks: Track[];
}> {
  if (hasBackendServer()) {
    const params = new URLSearchParams({ name: albumName });
    if (artistHint) params.set('artist', artistHint);
    if (albumId) params.set('id', albumId);
    const resp = await fetch(apiUrl(`/api/catalog/album?${params.toString()}`));
    if (!resp.ok) return { album: null, tracks: [] };
    return (await resp.json()) as {
      album: {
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
      } | null;
      tracks: Track[];
    };
  }
  return fetchAlbumCatalogNative(albumId || '', albumName, artistHint || '');
}

export async function fetchPlaylistCatalog(plId: string): Promise<{
  id: string;
  name: string;
  description: string;
  coverUrl: string;
  spotifyOwner: string;
  source: 'spotify';
  tracks: Track[];
} | null> {
  if (hasBackendServer()) {
    const resp = await fetch(apiUrl(`/api/catalog/playlist/${encodeURIComponent(plId)}`));
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      playlist?: {
        id: string;
        name: string;
        description: string;
        coverUrl: string;
        spotifyOwner: string;
        source: 'spotify';
        tracks: Track[];
      };
    };
    return data.playlist ?? null;
  }
  return fetchPlaylistCatalogNative(plId);
}

export async function fetchPodcastDetail(podcastId: string): Promise<{
  podcast: PodcastShow | null;
  episodes: PodcastEpisode[];
}> {
  if (hasBackendServer()) {
    const resp = await fetch(apiUrl(`/api/podcasts/${encodeURIComponent(podcastId)}`));
    if (!resp.ok) return { podcast: null, episodes: [] };
    const data = (await resp.json()) as {
      podcast?: PodcastShow;
      episodes?: PodcastEpisode[];
    };
    return {
      podcast: data.podcast ?? null,
      episodes: data.episodes ?? [],
    };
  }
  return fetchPodcastDetailNative(podcastId);
}

export async function importSpotifyPlaylists(
  input: string,
): Promise<{ playlists?: ImportedPlaylistPayload[]; error?: string }> {
  if (hasBackendServer()) {
    const resp = await fetch(apiUrl('/api/import/spotify'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input }),
    });
    const data = (await resp.json()) as {
      playlists?: ImportedPlaylistPayload[];
      error?: string;
    };
    if (!resp.ok) {
      return { error: data.error || 'No se pudieron importar las listas.' };
    }
    return { playlists: data.playlists ?? [] };
  }
  return importSpotifyNative(input);
}

export async function searchRadioFallback(
  country: string,
  query: string,
  tag: string,
  signal?: AbortSignal,
): Promise<RadioStation[]> {
  const qNorm = query
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/(\d+),(\d+)/g, '$1.$2');

  const dialMatch = qNorm.match(/\b(\d{2,3}\.\d{1,2})\b/);
  const dialNumber = dialMatch?.[1] ?? null;
  const cityHints = [
    'madrid',
    'barcelona',
    'valencia',
    'sevilla',
    'bilbao',
    'zaragoza',
    'malaga',
    'alicante',
    'murcia',
    'palma',
    'valladolid',
    'granada',
    'cordoba',
  ];
  const cityHint = cityHints.find((c) => qNorm.includes(c)) ?? null;

  const curated: RadioStation[] = [];
  if (country === 'ES' || country === 'ALL') {
    for (const st of SPANISH_FM_STATIONS) {
      if (tag !== 'all') {
        const tagNorm = tag.toLowerCase();
        const tagHit =
          st.tags.some((t) => t.toLowerCase().includes(tagNorm)) ||
          st.searchTags.some((t) => t.toLowerCase().includes(tagNorm));
        if (!tagHit) continue;
      }
      if (qNorm) {
        const hay = [
          st.name,
          ...st.aliases,
          ...st.tags,
          ...st.searchTags,
          ...(st.dials?.map((d) => `${d.freq} fm ${d.city}`) ?? []),
        ]
          .join(' ')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        if (!hay.includes(qNorm) && !(dialNumber && hay.includes(dialNumber))) {
          continue;
        }
      }
      curated.push({
        id: st.id,
        name: st.name,
        streamUrl: st.streamUrl,
        coverUrl: st.coverUrl,
        country: st.country,
        countryCode: st.countryCode,
        tags: st.tags,
        bitrate: st.bitrate,
        codec: st.codec,
        homepage: st.homepage,
        dials: st.dials,
        dialLabel: formatDialLabel(st.dials, dialNumber, cityHint),
      });
    }
  }

  try {
    const params = new URLSearchParams({
      limit: '35',
      hidebroken: 'true',
      order: 'clickcount',
      reverse: 'true',
    });
    if (country !== 'ALL') params.set('countrycode', country);
    if (query.trim()) params.set('name', query.trim());
    if (tag !== 'all') params.set('tag', tag);

    const resp = await fetch(`https://de1.api.radio-browser.info/json/stations/search?${params.toString()}`, {
      signal,
    });
    if (resp.ok) {
      const rows = (await resp.json()) as Array<{
        stationuuid?: string;
        name?: string;
        url_resolved?: string;
        url?: string;
        favicon?: string;
        country?: string;
        countrycode?: string;
        tags?: string;
        bitrate?: number;
        codec?: string;
        homepage?: string;
      }>;
      const seen = new Set(curated.map((s) => s.name.toLowerCase()));
      for (const r of rows) {
        const stream = r.url_resolved || r.url;
        const name = (r.name || '').trim();
        if (!stream || !name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        curated.push({
          id: `rb_${r.stationuuid || name}`,
          name,
          streamUrl: stream,
          coverUrl:
            r.favicon || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
          country: r.country || country,
          countryCode: r.countrycode || country,
          tags: (r.tags || '')
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
            .slice(0, 3),
          bitrate: r.bitrate || 128,
          codec: r.codec || 'MP3',
          homepage: r.homepage,
        });
      }
    }
  } catch {
    // Curated stations remain available offline/on timeout
  }

  return curated;
}

export async function searchPodcastsFallback(
  query: string,
  genre: string,
  signal?: AbortSignal,
): Promise<PodcastShow[]> {
  try {
    const term = query.trim() || (genre !== 'all' ? `${genre} podcast español` : 'podcast español');
    const resp = await fetch(
      `https://itunes.apple.com/search?media=podcast&country=ES&limit=24&term=${encodeURIComponent(term)}`,
      { signal },
    );
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      results?: Array<{
        collectionId?: number;
        collectionName?: string;
        artistName?: string;
        artworkUrl600?: string;
        artworkUrl100?: string;
        primaryGenreName?: string;
        trackCount?: number;
      }>;
    };
    return (data.results ?? [])
      .filter((r) => r.collectionId && r.collectionName)
      .map((r) => ({
        id: String(r.collectionId!),
        title: r.collectionName!,
        author: r.artistName || 'Podcast',
        coverUrl: r.artworkUrl600 || r.artworkUrl100 || '/src/assets/images/cover_deep_focus_1797270671884.jpg',
        genre: r.primaryGenreName || 'Podcast',
        episodeCount: r.trackCount || 0,
      }));
  } catch {
    return [];
  }
}
