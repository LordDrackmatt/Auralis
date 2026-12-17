export type RepeatMode = 'off' | 'all' | 'one';

export type EqualizerPreset = 'flat' | 'bass' | 'vocal' | 'electronic' | 'acoustic' | 'custom';

export type AudioQuality = 'normal' | 'high' | 'lossless';

export type ReleaseType =
  | 'album'
  | 'compile'
  | 'single'
  | 'ep'
  | 'live'
  | 'soundtrack'
  | 'remix';

export type ViewMode =
  | { type: 'home' }
  | { type: 'search' }
  | { type: 'radio' }
  | { type: 'podcasts' }
  | { type: 'podcast'; podcastId: string; title?: string; author?: string; coverUrl?: string }
  | { type: 'favorites' }
  | { type: 'playlist'; playlistId: string }
  | { type: 'artist'; artistName: string; artistId?: string }
  | { type: 'album'; albumName: string; albumId?: string }
  | { type: 'history' }
  | { type: 'import' };

export interface LyricLine {
  timeSec: number;
  text: string;
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumId?: string;
  durationMs: number;
  coverUrl: string;
  previewUrl?: string;
  spotifyUri?: string;
  externalUrl?: string;
  genre: string;
  source: 'catalog' | 'spotify' | 'radio' | 'podcast';
  isLive?: boolean;
  subtitle?: string;
  bpm: number;
  keyIndex: number;
  year?: number;
  plays?: number;
  explicit?: boolean;
  lyrics?: LyricLine[];
  plainLyrics?: string[];
}

export interface RadioDialEntry {
  freq: string;
  city: string;
}

export interface RadioStation {
  id: string;
  name: string;
  streamUrl: string;
  coverUrl: string;
  country: string;
  countryCode: string;
  tags: string[];
  bitrate: number;
  codec: string;
  homepage?: string;
  dials?: RadioDialEntry[];
  dialLabel?: string;
}

export interface PodcastShow {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  genre: string;
  episodeCount?: number;
  description?: string;
}

export interface PodcastEpisode {
  id: string;
  podcastId: string;
  podcastTitle: string;
  author: string;
  title: string;
  description: string;
  audioUrl: string;
  coverUrl: string;
  durationMs: number;
  releaseDate: string;
  genre: string;
}

export interface Playlist {
  id: string;
  name: string;
  description: string;
  coverUrl: string;
  source: 'local' | 'spotify';
  spotifyId?: string;
  spotifyOwner?: string;
  trackIds: string[];
  createdAtMs: number;
}

export interface ArtistInfo {
  name: string;
  monthlyListeners: number;
  coverUrl: string;
  bio: string;
  genre: string;
}

export interface ArtistBioMetadata {
  name: string;
  coverUrl?: string;
  monthlyListeners?: number;
  bio?: string;
  description?: string;
  genres?: string[];
  wikiUrl?: string;
}

export interface FollowedArtistRef {
  name: string;
  id?: string;
  genres?: string[];
  knownTitles?: string[];
}

export interface HistoryItem {
  id: string;
  trackId: string;
  title: string;
  artist: string;
  coverUrl: string;
  playedAtMs: number;
}
