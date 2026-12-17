import type { ArtistInfo, Playlist, Track } from '../types/music';

const COVER_SYNTH = '/src/assets/images/cover_midnight_synth_1797270672135.jpg';
const COVER_LATIN = '/src/assets/images/cover_latin_groove_1797270671409.jpg';
const COVER_FOCUS = '/src/assets/images/cover_deep_focus_1797270671884.jpg';
const COVER_URBAN = '/src/assets/images/cover_urban_pulse_1797270673507.jpg';
const COVER_SOLAR = '/src/assets/images/cover_solar_chill_1797270672355.jpg';
const COVER_ROCK = '/src/assets/images/cover_rock_session_1797270673167.jpg';

export const BUNDLED_COVERS = [
  COVER_SYNTH,
  COVER_LATIN,
  COVER_FOCUS,
  COVER_URBAN,
  COVER_SOLAR,
  COVER_ROCK,
];

export const ARTISTS_DIRECTORY: Record<string, ArtistInfo> = {};

export const CATALOG_TRACKS: Track[] = [];

export const DEFAULT_PLAYLISTS: Playlist[] = [];

export const DEFAULT_FAVORITE_IDS: string[] = [];

export const GENRE_CARDS = [
  { id: 'Synthwave', label: 'Synthwave', accent: '#1DB954', cover: COVER_SYNTH },
  { id: 'Latino', label: 'Latino & Son', accent: '#D97706', cover: COVER_LATIN },
  { id: 'Ambient', label: 'Enfoque', accent: '#0284C7', cover: COVER_FOCUS },
  { id: 'Urbano', label: 'Urbano', accent: '#E11D48', cover: COVER_URBAN },
  { id: 'Indie Pop', label: 'Indie Pop', accent: '#EA580C', cover: COVER_SOLAR },
  { id: 'Rock', label: 'Rock', accent: '#9333EA', cover: COVER_ROCK },
  { id: 'Electrónica', label: 'Electrónica', accent: '#0D9488', cover: COVER_SYNTH },
  { id: 'Acústico', label: 'Acústico', accent: '#B45309', cover: COVER_LATIN },
];
