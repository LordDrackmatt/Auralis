import 'dotenv/config';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import express from 'express';
import { createServer as createViteServer } from 'vite';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

interface NormalizedTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumId?: string;
  durationMs: number;
  coverUrl: string;
  previewUrl?: string;
  spotifyUri?: string;
  genre: string;
  source: 'spotify';
  bpm: number;
  keyIndex: number;
  year?: number;
}

interface NormalizedPlaylist {
  id: string;
  spotifyId: string;
  name: string;
  description: string;
  coverUrl: string;
  spotifyOwner: string;
  source: 'spotify';
  tracks: NormalizedTrack[];
}

function deterministicAudioSeed(seedStr: string): { bpm: number; keyIndex: number } {
  let hash = 0;
  for (let i = 0; i < seedStr.length; i += 1) {
    hash = (hash * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  const bpmOptions = [86, 94, 102, 110, 118, 124, 128];
  return {
    bpm: bpmOptions[hash % bpmOptions.length],
    keyIndex: hash % 7,
  };
}

function sanitizeSafeId(raw: string, prefix: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  return `${prefix}_${cleaned || crypto.randomBytes(6).toString('hex')}`;
}

async function fetchPublicEmbedPlaylist(playlistId: string): Promise<NormalizedPlaylist | null> {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(playlistId)) return null;
  const resp = await fetch(
    `https://open.spotify.com/embed/playlist/${encodeURIComponent(playlistId)}`,
    {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)',
      },
    },
  );
  if (!resp.ok) return null;
  const html = await resp.text();
  const match = html.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (!match?.[1]) return null;

  try {
    const parsed = JSON.parse(match[1]) as {
      props?: {
        pageProps?: {
          state?: {
            data?: {
              entity?: {
                name?: string;
                subtitle?: string;
                coverArt?: { sources?: Array<{ url?: string }> };
                trackList?: Array<{
                  uid?: string;
                  uri?: string;
                  title?: string;
                  subtitle?: string;
                  duration?: number;
                  audioPreview?: { url?: string };
                }>;
              };
            };
          };
        };
      };
    };

    const entity = parsed.props?.pageProps?.state?.data?.entity;
    if (!entity || !entity.name) return null;

    const cover =
      entity.coverArt?.sources?.[0]?.url ||
      '/src/assets/images/cover_urban_pulse_1797270673507.jpg';

    const tracks: NormalizedTrack[] = [];
    for (const item of entity.trackList ?? []) {
      if (!item.title) continue;
      const uriPart =
        item.uri?.split(':').pop() || item.uid || crypto.randomBytes(6).toString('hex');
      const artist = item.subtitle || 'Artista de Spotify';
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${artist}`);
      const track: NormalizedTrack = {
        id: sanitizeSafeId(uriPart, 'sp_tr'),
        title: item.title.slice(0, 200),
        artist: artist.slice(0, 200),
        album: entity.name.slice(0, 200),
        durationMs: Math.min(3600000, Math.max(1000, item.duration ?? 190000)),
        coverUrl: cover.slice(0, 500),
        genre: 'Spotify',
        source: 'spotify',
        bpm,
        keyIndex,
      };
      if (item.audioPreview?.url) track.previewUrl = item.audioPreview.url.slice(0, 500);
      if (item.uri) track.spotifyUri = item.uri.slice(0, 200);
      tracks.push(track);
    }

    return {
      id: sanitizeSafeId(playlistId, 'sp_pl'),
      spotifyId: playlistId,
      name: entity.name.slice(0, 140),
      description: (entity.subtitle || 'Lista importada de Spotify').slice(0, 500),
      coverUrl: cover.slice(0, 500),
      spotifyOwner: (entity.subtitle || 'Spotify').slice(0, 120),
      source: 'spotify',
      tracks,
    };
  } catch {
    return null;
  }
}

async function fetchPublicProfilePlaylists(username: string): Promise<string[]> {
  if (!/^[a-zA-Z0-9._-]{1,120}$/.test(username)) return [];
  try {
    const resp = await fetch(
      `https://open.spotify.com/user/${encodeURIComponent(username)}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept-Language': 'es-ES,es;q=0.9',
        },
      },
    );
    if (!resp.ok) return [];
    const html = await resp.text();
    const matches = Array.from(
      html.matchAll(/open\.spotify\.com\/playlist\/([a-zA-Z0-9]{10,40})|spotify:playlist:([a-zA-Z0-9]{10,40})/g),
    );
    const ids = new Set<string>();
    for (const m of matches) {
      const id = m[1] || m[2];
      if (id) ids.add(id);
      if (ids.size >= 10) break;
    }
    return Array.from(ids);
  } catch {
    return [];
  }
}

interface SearchArtistResult {
  id: string;
  name: string;
  coverUrl: string;
  monthlyListeners: number;
  genre?: string;
}

type ReleaseType = 'album' | 'compile' | 'single' | 'ep' | 'live' | 'soundtrack' | 'remix';

interface SearchAlbumResult {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  year?: number;
  reissueYear?: number;
  recordType?: ReleaseType;
  releaseDate?: string;
}

interface SearchPlaylistResult {
  id: string;
  name: string;
  owner: string;
  coverUrl: string;
  trackCount: number;
}

interface ItunesAlbumRow {
  collectionId?: number;
  collectionName?: string;
  artistName?: string;
  artworkUrl100?: string;
  releaseDate?: string;
  copyright?: string;
  primaryGenreName?: string;
  trackCount?: number;
}

interface VerifiedAlbumMetadata {
  year?: number;
  releaseDate?: string;
  reissueYear?: number;
  recordType?: ReleaseType;
  label?: string;
  genres?: string[];
  copyright?: string;
}

const CURRENT_MAX_YEAR = new Date().getFullYear() + 1;

function parseValidYear(dateStr?: string | null): number | undefined {
  if (!dateStr) return undefined;
  const m = dateStr.match(/^(\d{4})/);
  if (!m) return undefined;
  const y = Number(m[1]);
  return y >= 1930 && y <= CURRENT_MAX_YEAR ? y : undefined;
}

function extractCopyrightYear(copyright?: string | null): number | undefined {
  if (!copyright) return undefined;
  const m = copyright.match(/(?:℗|\(P\)|©|\(C\))\s*(?:[a-zA-Z\s,.]*?)?(19\d{2}|20\d{2})/i)
    ?? copyright.match(/\b(19\d{2}|20\d{2})\b/);
  if (!m) return undefined;
  const y = Number(m[1]);
  return y >= 1930 && y <= CURRENT_MAX_YEAR ? y : undefined;
}

function stripEditionTags(title: string): string {
  return title
    .replace(
      /\((?:[^)]*(?:deluxe|remaster|collector'?s|anniversary|expanded|special|super\s+deluxe|legacy|bonus\s+track|\d{4}\s+(?:mix|remix|remaster)|mono|stereo|edici[oó]n\s+especial)[^)]*)\)/gi,
      '',
    )
    .replace(
      /\[(?:[^\]]*(?:deluxe|remaster|collector'?s|anniversary|expanded|special|mix|remix|\d{4})[^\]]*)\]/gi,
      '',
    )
    .replace(/\s*[-–]\s*(?:remaster(?:ed)?(?:\s+\d{4})?|deluxe(?:\s+edition)?|single|ep)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeMatchKey(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normalizeArtistKey(s: string): string {
  const primary = s.split(/,|\bfeat\.?\b|\bft\.?\b/i)[0] || s;
  return normalizeMatchKey(primary)
    .replace(/\b(?:y|and|e|et)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function artistNamesMatch(a: string, b: string): boolean {
  const na = normalizeArtistKey(a);
  const nb = normalizeArtistKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.startsWith('the ') && na.slice(4) === nb) return true;
  if (nb.startsWith('the ') && nb.slice(4) === na) return true;
  return false;
}

function normalizeClassificationText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isCompilationTitle(title: string, recordType?: string): boolean {
  if (recordType === 'compile') return true;
  const nt = normalizeClassificationText(title);
  const isReissue = isReissueEditionTitle(title);
  return (
    /\b(esencial|essential|grandes\s+exitos|greatest\s+hits|best\s+of|lo\s+mejor(?:\s+de)?|platinum\s+collection|gold\s+collection|antologia|anthology|coleccion|complete\s+collection|deep\s+cuts|b-?sides|rarezas|rarities|forever|discografia|box\s+set|imprescindibles|resumen|basicos|colaboraciones|grandes\s+canciones|clasicos|recopilatorio|serie\s+oro|anniversarivm|vivelo|exitos|episodio\s+[12]|vol\.?\s*[1-9]|volumen\s+(?:i|ii|iii|iv|v|\d)|fitografia|jauria\s+de\s+perros\s+verdes|coces\s+al\s+aire|ni\s+presunto\s+ni\s+confeso)\b/.test(
      nt,
    ) ||
    (!isReissue && /\b(\d{1,2}\s+anos|diez\s+anos(?:\s+de\s+rock)?|aniversario)\b/.test(nt)) ||
    /(?:^|\s)'?\d{2,4}\s*[-–]\s*'?\d{2,4}(?:\s|$)/.test(nt) ||
    /\bcanciones\s+19\d{2}\b/.test(nt) ||
    /^todo\s+\p{L}+/u.test(nt) ||
    /^(acoustic|ballads|anthems|riffs|heavy|funk|pop|epic|rock\s+n\s+roll|slightly\s+mad|1)$/.test(
      nt,
    )
  );
}

function isReissueEditionTitle(title: string): boolean {
  const nt = normalizeClassificationText(title);
  return /\b(remaster(?:ed)?|deluxe|collector'?s|anniversary|expanded|special\s+edition|edicion\s+especial|\d{4}\s+mix|remix)\b/.test(
    nt,
  );
}

function hasLiveTrackTitles(trackTitles: string[]): boolean {
  if (trackTitles.length < 2) return false;
  let liveCount = 0;
  for (const raw of trackTitles) {
    const nt = normalizeClassificationText(raw);
    if (
      /\((?:[^)]*\b(?:live|en\s+directo|directo|en\s+vivo|ao\s+vivo|unplugged|concierto|in\s+concert)\b[^)]*)\)/.test(
        nt,
      ) ||
      /\[(?:[^\]]*\b(?:live|en\s+directo|directo|en\s+vivo|ao\s+vivo|unplugged)\b[^\]]*)\]/.test(
        nt,
      ) ||
      /\s[-–/]\s*(?:live|en\s+directo|directo|en\s+vivo|ao\s+vivo|unplugged)(?:\s|$)/.test(nt)
    ) {
      liveCount += 1;
    }
  }
  return liveCount >= Math.ceil(trackTitles.length * 0.45);
}

function isLiveTitleOrMeta(
  title: string,
  artistName?: string,
  itNames: string[] = [],
): boolean {
  const candidates = [title, ...itNames].filter(Boolean).map(normalizeClassificationText);
  const normArtist = artistName ? normalizeMatchKey(artistName) : '';

  for (const nt of candidates) {
    if (
      /\b(en\s+directo|directo|en\s+vivo|ao\s+vivo|dal\s+vivo|en\s+concierto|in\s+concert|live\s+album|bootleg|unplugged|storytellers|acoustic\s+home\s+sessions|sesiones\s+acusticas|bbc\s+sessions|peel\s+sessions|on\s+air|on\s+fire|at\s+the\s+bbc|at\s+wembley|at\s+budokan|at\s+brixton|at\s+hammersmith|at\s+fillmore|at\s+madison\s+square\s+garden|at\s+royal\s+albert\s+hall|at\s+red\s+rocks|at\s+river\s+plate|at\s+knebworth|at\s+earl'?s\s+court|at\s+leeds|at\s+reading|at\s+woodstock|at\s+glastonbury|at\s+folsom\s+prison|at\s+san\s+quentin|aloha\s+from\s+hawaii|at\s+the\s+(?:rainbow|odeon|beeb|bbc|apollo|greek|forum|palladium|roxy|marque)|wizink\s+center|palau\s+(?:sant\s+jordi|olimpic|de\s+la\s+musica)|teatro\s+arriaga|las\s+ventas|anaitasuna|gira\s+\d{4}|gira\s+de\s+los\s+mil\s+conciertos|tour\s+\d{4}|sinfonico|queen\s+budapest|queen\s+rock\s+montreal|return\s+of\s+the\s+champions|rock\s+in\s+rio|death\s+on\s+the\s+road|flight\s+666|maiden\s+england|nights\s+of\s+the\s+dead|a\s+real\s+(?:live|dead)\s+one|from\s+the\s+muddy\s+banks\s+of\s+the\s+wishkah|delicate\s+sound\s+of\s+thunder|is\s+there\s+anybody\s+out\s+there|the\s+song\s+remains\s+the\s+same|how\s+the\s+west\s+was\s+won|made\s+in\s+japan|strangers\s+in\s+the\s+night|no\s+sleep\s+'?til\s+hammersmith|tokyo\s+tapes|unleashed\s+in\s+the\s+east|waiting\s+for\s+columbus|stop\s+making\s+sense|exit\.{0,3}\s*stage\s+left|all\s+the\s+world'?s\s+a\s+stage|a\s+show\s+of\s+hands|different\s+stages|rush\s+in\s+rio|get\s+yer\s+ya[\s-]*ya'?s\s+out|koncert\s+v\s+praze|parasiempre|senda\s*'?91|el\s+ruido\s+y\s+la\s+furia|iros\s+todos\s+a\s+tomar\s+por\s+culo|otra\s+noche\s+sin\s+dormir|salud\s+y\s+rocanrol|en\s+tu\s+recto|siempre\s+hay\s+una\s+historia|hay\s+alguien\s+ahi|suave\s+es\s+la\s+noche|mi\s+tiempo\s+senorias|quedan\s+caminos\s+por\s+recorrer|levantate\s+y\s+muere|vamos\s+entrando|las\s+putas\s+mas\s+viejas\s+del\s+mundo|bienvenidos\s+al\s+temporal|vivo\.{0,3}\s*para\s+contarlo|2\s+son\s+multitud|a\s+por\s+ellos)\b/.test(
        nt,
      )
    ) {
      return true;
    }

    if (
      /\blive\s+(?:at|in|from|on|around|after|era|killers|magic|evil|babylon|shit|dead|rust|bootleg|vol\.?|volume|\d{4}|concert|tracks|sessions|wires|blows|recordings?|broadcast)\b/.test(
        nt,
      ) ||
      /[\(\[\-–:]\s*(?:live|directo|en\s+directo|en\s+vivo|ao\s+vivo|unplugged|concierto|en\s+concierto|bootleg)\b/.test(
        nt,
      ) ||
      /(?:^|\s)live(?:\s+vol\.?\s*\d+|\s+\d{4})?$/.test(nt) ||
      /^live(?:\s*[-–:/(]|$)/.test(nt)
    ) {
      return true;
    }

    if (
      (normArtist.includes('platero') && /^a\s+pelo\b/.test(nt)) ||
      (normArtist.includes('pink floyd') && /^(?:pulse|p\s*u\s*l\s*s\s*e)\b/.test(nt)) ||
      (normArtist.includes('ska p') && /\bincontrolable\b/.test(nt)) ||
      (normArtist.includes('barricada') && /^(?:latidos|mordiscos|latidos\s+y\s+mordiscos)\b/.test(nt)) ||
      (normArtist.includes('kiss') && /^alive\b/.test(nt)) ||
      (normArtist.includes('depeche mode') && /^101\b/.test(nt)) ||
      (normArtist.includes('metallica') && /^s\s*&\s*m/.test(nt)) ||
      (normArtist.includes('dire straits') && /^alchemy\b/.test(nt)) ||
      (normArtist.includes('rolling stones') && /^(?:flashpoint|stripped|love\s+you\s+live)\b/.test(nt))
    ) {
      return true;
    }
  }
  return false;
}

function classifyReleaseType(params: {
  title: string;
  artistName?: string;
  dzRecordType?: string;
  dzTrackCount?: number;
  itRows?: ItunesAlbumRow[];
  mbSecondaryTypes?: string[];
  trackTitles?: string[];
}): ReleaseType {
  const {
    title,
    artistName,
    dzRecordType,
    dzTrackCount,
    itRows = [],
    mbSecondaryTypes = [],
    trackTitles = [],
  } = params;
  const t = title || '';
  const nt = normalizeClassificationText(t);
  const itNames = itRows.map((r) => r.collectionName || '');
  const itGenres = itRows.map((r) => r.primaryGenreName || '');
  const itMaxTracks = itRows.reduce((max, r) => Math.max(max, r.trackCount || 0), 0);
  const trackCount = dzTrackCount || itMaxTracks || 0;

  const baseKey = normalizeMatchKey(stripEditionTags(t));
  const matchingItNames = itRows
    .filter((r) => {
      const col = r.collectionName || '';
      return col && normalizeMatchKey(stripEditionTags(col)) === baseKey;
    })
    .map((r) => r.collectionName || '');

  // 1. Explicit Single / EP first (only when title itself or matching-count row is Single/EP)
  if (
    dzRecordType === 'single' ||
    /\s[-–]\s*single$/.test(nt) ||
    (trackCount > 0 && trackCount <= 3 && matchingItNames.some((n) => /\s[-–]\s*single$/i.test(n)))
  ) {
    return 'single';
  }
  if (
    dzRecordType === 'ep' ||
    /\s[-–]\s*ep$/.test(nt) ||
    /\(ep\)/.test(nt) ||
    /\bep$/.test(nt) ||
    (trackCount > 0 && trackCount <= 6 && matchingItNames.some((n) => /\s[-–]\s*ep$/i.test(n)))
  ) {
    return 'ep';
  }

  // 2. Soundtrack / Banda sonora
  if (
    /\b(soundtrack|banda\s+sonora|b\.?s\.?o\.?|original\s+motion\s+picture|original\s+score|ost)\b/.test(
      nt,
    ) ||
    itNames.some((n) =>
      /\b(original\s+soundtrack|soundtrack|motion\s+picture|banda\s+sonora)\b/i.test(n),
    ) ||
    itGenres.some((g) => /soundtrack|banda\s+sonora/i.test(g)) ||
    mbSecondaryTypes.includes('Soundtrack')
  ) {
    return 'soundtrack';
  }

  // 3. Live / En directo (Track titles, MusicBrainz secondary types, or title/iTunes heuristics)
  if (
    hasLiveTrackTitles(trackTitles) ||
    mbSecondaryTypes.includes('Live') ||
    isLiveTitleOrMeta(t, artistName, itNames)
  ) {
    return 'live';
  }

  // 4. Compilation / Greatest Hits / Box Set / Anthology
  if (mbSecondaryTypes.includes('Compilation') || isCompilationTitle(t, dzRecordType)) {
    return 'compile';
  }

  // 5. Remix / Instrumental
  if (
    /\b(remixes|remix\s+album|remixed|canciones\s+sin\s+voz)\b/.test(nt) ||
    /\((?:instrumental|karaoke)\)$/.test(nt) ||
    mbSecondaryTypes.includes('Remix')
  ) {
    return 'remix';
  }

  // 6. Track count heuristic for untagged singles/EPs
  if (trackCount === 1 || (trackCount === 2 && dzRecordType !== 'album')) {
    return 'single';
  }

  return 'album';
}

const itunesArtistCache = new Map<string, { ts: number; rows: ItunesAlbumRow[] }>();
const verifiedAlbumCache = new Map<string, { ts: number; data: VerifiedAlbumMetadata }>();
const mbAlbumCache = new Map<string, number | null>();
const mbArtistRgCache = new Map<string, { ts: number; map: Map<string, string[]> }>();
const wdAliasCache = new Map<string, { ts: number; label: string | null }>();
const searchCache = new Map<string, { ts: number; data: unknown }>();
const artistCatalogCache = new Map<string, { ts: number; data: unknown }>();
const albumCatalogCache = new Map<string, { ts: number; data: unknown }>();
const wdEntityCache = new Map<
  string,
  {
    ts: number;
    data: {
      mbid?: string;
      spotifyArtistId?: string;
      esWikiTitle?: string;
      enWikiTitle?: string;
      descriptionEs?: string;
    };
  }
>();
const artistBioCache = new Map<
  string,
  {
    ts: number;
    data: {
      bio?: string;
      description?: string;
      genres?: string[];
      wikiUrl?: string;
    };
  }
>();
const lyricsCache = new Map<
  string,
  {
    ts: number;
    data: {
      synced: boolean;
      lines: Array<{ timeSec: number; text: string }>;
      plainLines: string[];
    };
  }
>();
const fullTrackCache = new Map<
  string,
  {
    ts: number;
    data: {
      videoIds: string[];
      durationSec?: number;
    };
  }
>();
const recommendedStylesCache: {
  ts: number;
  styles: Array<{
    id: string;
    label: string;
    playlists: Array<{
      id: string;
      name: string;
      owner: string;
      coverUrl: string;
      trackCount: number;
    }>;
  }>;
} = { ts: 0, styles: [] };

interface FollowedArtistRef {
  name: string;
  id?: string;
  genres?: string[];
  knownTitles?: string[];
}

interface NewReleaseItem {
  id: string;
  title: string;
  artist: string;
  coverUrl: string;
  releaseDate: string;
  year?: number;
  recordType: ReleaseType;
  styleLabel: string;
  sourceType: 'followed' | 'style';
}

const newReleasesCache = new Map<
  string,
  { ts: number; items: NewReleaseItem[] }
>();
let mbQueueTail: Promise<unknown> = Promise.resolve();
let lastMbCallAt = 0;

const MB_USER_AGENT = 'AuralisMusic/1.0 (https://auralis.app)';

async function fetchDeezerJson<T>(url: string, timeoutMs = 4000): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!resp.ok) return null;
      const text = await resp.text();
      if (!text.trim().startsWith('{') && !text.trim().startsWith('[')) return null;
      const parsed = JSON.parse(text) as T & { error?: { code?: number; type?: string } };
      if (parsed && typeof parsed === 'object' && parsed.error) {
        if (attempt === 0 && (parsed.error.code === 4 || parsed.error.type === 'Exception')) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        return null;
      }
      return parsed;
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      return null;
    }
  }
  return null;
}

async function fetchItunesJson<T>(url: string, timeoutMs = 3500): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      const text = await resp.text();
      if (!resp.ok || !text.trim().startsWith('{')) {
        if (attempt === 0 && (resp.status === 403 || resp.status === 429 || text.includes('Rate limit'))) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        return null;
      }
      return JSON.parse(text) as T;
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      return null;
    }
  }
  return null;
}

interface WikidataArtistInfo {
  mbid?: string;
  spotifyArtistId?: string;
  esWikiTitle?: string;
  enWikiTitle?: string;
  descriptionEs?: string;
}

interface ArtistBioResult {
  bio?: string;
  description?: string;
  genres?: string[];
  wikiUrl?: string;
}

async function getWikidataEntityForArtist(artistName: string): Promise<WikidataArtistInfo> {
  const key = normalizeArtistKey(artistName);
  const empty: WikidataArtistInfo = {};
  if (!key) return empty;
  const cached = wdEntityCache.get(key);
  if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) {
    return cached.data;
  }
  try {
    const searchResp = await fetch(
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(artistName)}&language=es&format=json&limit=6`,
      { headers: { 'User-Agent': MB_USER_AGENT }, signal: AbortSignal.timeout(1600) },
    );
    if (!searchResp.ok) return empty;
    const searchJson = (await searchResp.json()) as {
      search?: Array<{ id?: string; label?: string; description?: string }>;
    };
    const ids = (searchJson.search ?? []).map((x) => x.id).filter(Boolean) as string[];
    if (ids.length === 0) {
      wdEntityCache.set(key, { ts: Date.now(), data: empty });
      return empty;
    }

    const entResp = await fetch(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ids.join('|')}&props=claims|sitelinks|descriptions&languages=es|en&format=json`,
      { headers: { 'User-Agent': MB_USER_AGENT }, signal: AbortSignal.timeout(1600) },
    );
    if (!entResp.ok) return empty;
    const entJson = (await entResp.json()) as {
      entities?: Record<
        string,
        {
          descriptions?: { es?: { value?: string }; en?: { value?: string } };
          sitelinks?: { eswiki?: { title?: string }; enwiki?: { title?: string } };
          claims?: {
            P434?: Array<{ mainsnak?: { datavalue?: { value?: string } } }>;
            P1902?: Array<{ mainsnak?: { datavalue?: { value?: string } } }>;
          };
        }
      >;
    };

    for (const id of ids) {
      const ent = entJson.entities?.[id];
      const mbid = ent?.claims?.P434?.[0]?.mainsnak?.datavalue?.value;
      const spotifyArtistId = ent?.claims?.P1902?.[0]?.mainsnak?.datavalue?.value;
      if (mbid || spotifyArtistId) {
        const result = {
          mbid,
          spotifyArtistId,
          esWikiTitle: ent?.sitelinks?.eswiki?.title,
          enWikiTitle: ent?.sitelinks?.enwiki?.title,
          descriptionEs: ent?.descriptions?.es?.value || ent?.descriptions?.en?.value,
        };
        wdEntityCache.set(key, { ts: Date.now(), data: result });
        return result;
      }
    }
    wdEntityCache.set(key, { ts: Date.now(), data: empty });
    return empty;
  } catch {
    return empty;
  }
}

async function resolveWikidataArtistAlias(query: string): Promise<string | null> {
  const key = normalizeMatchKey(query);
  if (!key || key.length < 2) return null;
  const cached = wdAliasCache.get(key);
  if (cached && Date.now() - cached.ts < 60 * 60 * 1000) return cached.label;
  try {
    const resp = await fetch(
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(query)}&language=es&format=json&limit=5`,
      { headers: { 'User-Agent': MB_USER_AGENT }, signal: AbortSignal.timeout(1500) },
    );
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      search?: Array<{ id?: string; label?: string; description?: string }>;
    };
    const musicHit = (json.search ?? []).find(
      (item) =>
        item.label &&
        /\b(band|musical\s+group|rock|singer|musician|rapper|duo|grupo\s+musical|banda|cantante|musico)\b/i.test(
          normalizeClassificationText(item.description || ''),
        ),
    );
    const resolved = musicHit?.label && normalizeMatchKey(musicHit.label) !== key ? musicHit.label : null;
    wdAliasCache.set(key, { ts: Date.now(), label: resolved });
    return resolved;
  } catch {
    return null;
  }
}

async function getArtistMbSecondaryTypes(artistName: string): Promise<Map<string, string[]>> {
  const cacheKey = normalizeArtistKey(artistName);
  if (!cacheKey) return new Map();
  const cached = mbArtistRgCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 60 * 60 * 1000) {
    return cached.map;
  }

  const empty = new Map<string, string[]>();
  const lookupPromise = (async (): Promise<Map<string, string[]>> => {
    try {
      const wd = await getWikidataEntityForArtist(artistName);
      const mbid = wd.mbid;
      if (!mbid) {
        mbArtistRgCache.set(cacheKey, { ts: Date.now(), map: empty });
        return empty;
      }

      const mbJob = mbQueueTail.then(async () => {
        const waitMs = Math.max(0, 1100 - (Date.now() - lastMbCallAt));
        if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
        lastMbCallAt = Date.now();
        const mbResp = await fetch(
          `https://musicbrainz.org/ws/2/release-group?artist=${encodeURIComponent(mbid)}&limit=100&fmt=json`,
          {
            headers: { 'User-Agent': MB_USER_AGENT },
            signal: AbortSignal.timeout(1800),
          },
        );
        if (!mbResp.ok) return empty;
        const mbJson = (await mbResp.json()) as {
          'release-groups'?: Array<{
            title?: string;
            'secondary-types'?: string[];
          }>;
        };
        const out = new Map<string, string[]>();
        for (const rg of mbJson['release-groups'] ?? []) {
          if (!rg.title || !rg['secondary-types']?.length) continue;
          const exactK = normalizeMatchKey(rg.title);
          const baseK = normalizeMatchKey(stripEditionTags(rg.title));
          if (exactK) out.set(exactK, rg['secondary-types']);
          if (baseK && !out.has(baseK)) out.set(baseK, rg['secondary-types']);
        }
        mbArtistRgCache.set(cacheKey, { ts: Date.now(), map: out });
        return out;
      });
      mbQueueTail = mbJob.catch(() => empty);
      return await mbJob;
    } catch {
      return empty;
    }
  })();

  // Never block artist page loading more than 2.2s if MusicBrainz is throttled
  return Promise.race([
    lookupPromise,
    new Promise<Map<string, string[]>>((resolve) => setTimeout(() => resolve(empty), 2200)),
  ]);
}

async function getArtistBioInfo(
  artistName: string,
  fallbackGenres: string[] = [],
): Promise<ArtistBioResult> {
  const key = normalizeArtistKey(artistName);
  if (!key) return { genres: fallbackGenres };
  const cached = artistBioCache.get(key);
  if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) {
    return {
      ...cached.data,
      genres: cached.data.genres?.length ? cached.data.genres : fallbackGenres,
    };
  }

  const work = async (): Promise<ArtistBioResult> => {
    try {
      const wd = await getWikidataEntityForArtist(artistName);
      let wikiLang: 'es' | 'en' = wd.esWikiTitle ? 'es' : 'en';
      let wikiTitle = wd.esWikiTitle || wd.enWikiTitle;

      if (!wikiTitle) {
        const sr = await fetch(
          `https://es.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(artistName)}&format=json&srlimit=4`,
          { headers: { 'User-Agent': MB_USER_AGENT }, signal: AbortSignal.timeout(1500) },
        );
        if (sr.ok) {
          const sj = (await sr.json()) as {
            query?: { search?: Array<{ title?: string; snippet?: string }> };
          };
          const normArt = normalizeMatchKey(artistName);
          const hit = (sj.query?.search ?? []).find((x) => {
            const nt = normalizeMatchKey((x.title || '').replace(/\s*\([^)]*\)/g, ''));
            return (
              nt === normArt &&
              /\b(banda|grupo|cantante|musico|músico|rock|rap|pop|duo|dúo|solista|álbum|discograf)/i.test(
                `${x.title} ${x.snippet}`,
              )
            );
          });
          if (hit?.title) {
            wikiLang = 'es';
            wikiTitle = hit.title;
          }
        }
      }

      if (wikiTitle) {
        const sumResp = await fetch(
          `https://${wikiLang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(wikiTitle)}`,
          { headers: { 'User-Agent': MB_USER_AGENT }, signal: AbortSignal.timeout(1600) },
        );
        if (sumResp.ok) {
          const sum = (await sumResp.json()) as {
            extract?: string;
            description?: string;
            content_urls?: { desktop?: { page?: string } };
          };
          if (sum.extract) {
            const info = {
              bio: sum.extract.slice(0, 1200),
              description: wd.descriptionEs || sum.description,
              genres: fallbackGenres,
              wikiUrl: sum.content_urls?.desktop?.page,
            };
            artistBioCache.set(key, { ts: Date.now(), data: info });
            return info;
          }
        }
      }

      const basic = {
        description: wd.descriptionEs,
        genres: fallbackGenres,
      };
      artistBioCache.set(key, { ts: Date.now(), data: basic });
      return basic;
    } catch {
      return { genres: fallbackGenres };
    }
  };

  return Promise.race([
    work(),
    new Promise<{ bio?: string; description?: string; genres?: string[]; wikiUrl?: string }>((r) =>
      setTimeout(() => r({ genres: fallbackGenres }), 1800),
    ),
  ]);
}

async function fetchSpotifyEmbedArtist(spotifyArtistId: string) {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(spotifyArtistId)) return null;
  try {
    const resp = await fetch(
      `https://open.spotify.com/embed/artist/${encodeURIComponent(spotifyArtistId)}`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' },
        signal: AbortSignal.timeout(3500),
      },
    );
    if (!resp.ok) return null;
    const html = await resp.text();
    const match = html.match(
      /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
    );
    if (!match?.[1]) return null;
    const parsed = JSON.parse(match[1]) as {
      props?: {
        pageProps?: {
          state?: {
            data?: {
              entity?: {
                name?: string;
                coverArt?: { sources?: Array<{ url?: string }> };
                trackList?: Array<{
                  uid?: string;
                  uri?: string;
                  title?: string;
                  subtitle?: string;
                  duration?: number;
                  audioPreview?: { url?: string };
                }>;
              };
            };
          };
        };
      };
    };
    const entity = parsed.props?.pageProps?.state?.data?.entity;
    if (!entity?.name) return null;
    const cover =
      entity.coverArt?.sources?.[0]?.url ||
      '/src/assets/images/cover_midnight_synth_1797270672135.jpg';
    const tracks: NormalizedTrack[] = [];
    for (const item of entity.trackList ?? []) {
      if (!item.title) continue;
      const uriPart =
        item.uri?.split(':').pop() || item.uid || crypto.randomBytes(6).toString('hex');
      const trArtist = item.subtitle || entity.name;
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${trArtist}`);
      const track: NormalizedTrack = {
        id: sanitizeSafeId(uriPart, 'sp_tr'),
        title: item.title.slice(0, 200),
        artist: trArtist.slice(0, 200),
        album: entity.name.slice(0, 200),
        durationMs: Math.min(3600000, Math.max(1000, item.duration ?? 190000)),
        coverUrl: cover.slice(0, 500),
        genre: 'Spotify',
        source: 'spotify',
        bpm,
        keyIndex,
      };
      if (item.audioPreview?.url) track.previewUrl = item.audioPreview.url.slice(0, 500);
      if (item.uri) track.spotifyUri = item.uri.slice(0, 200);
      tracks.push(track);
    }
    return {
      artist: {
        id: `sp_ar_${spotifyArtistId}`,
        name: entity.name,
        coverUrl: cover,
        monthlyListeners: 45000,
      },
      tracks,
      albums: [] as SearchAlbumResult[],
    };
  } catch {
    return null;
  }
}

async function fetchSpotifyEmbedAlbum(spotifyAlbumId: string) {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(spotifyAlbumId)) return null;
  try {
    const resp = await fetch(
      `https://open.spotify.com/embed/album/${encodeURIComponent(spotifyAlbumId)}`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' },
        signal: AbortSignal.timeout(3500),
      },
    );
    if (!resp.ok) return null;
    const html = await resp.text();
    const match = html.match(
      /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
    );
    if (!match?.[1]) return null;
    const parsed = JSON.parse(match[1]) as {
      props?: {
        pageProps?: {
          state?: {
            data?: {
              entity?: {
                name?: string;
                subtitle?: string;
                releaseDate?: { isoString?: string };
                coverArt?: { sources?: Array<{ url?: string }> };
                trackList?: Array<{
                  uid?: string;
                  uri?: string;
                  title?: string;
                  subtitle?: string;
                  duration?: number;
                  audioPreview?: { url?: string };
                }>;
              };
            };
          };
        };
      };
    };
    const entity = parsed.props?.pageProps?.state?.data?.entity;
    if (!entity?.name) return null;
    const cover =
      entity.coverArt?.sources?.[0]?.url ||
      '/src/assets/images/cover_solar_chill_1797270672355.jpg';
    const albumArtist = entity.subtitle || entity.trackList?.[0]?.subtitle || 'Artista';
    const releaseDate = entity.releaseDate?.isoString?.slice(0, 10);
    const year = releaseDate ? Number(releaseDate.slice(0, 4)) : undefined;
    const tracks: NormalizedTrack[] = [];
    for (const item of entity.trackList ?? []) {
      if (!item.title) continue;
      const uriPart =
        item.uri?.split(':').pop() || item.uid || crypto.randomBytes(6).toString('hex');
      const trArtist = item.subtitle || albumArtist;
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${trArtist}`);
      const track: NormalizedTrack = {
        id: sanitizeSafeId(uriPart, 'sp_tr'),
        title: item.title.slice(0, 200),
        artist: trArtist.slice(0, 200),
        album: entity.name.slice(0, 200),
        albumId: `sp_al_${spotifyAlbumId}`,
        durationMs: Math.min(3600000, Math.max(1000, item.duration ?? 190000)),
        coverUrl: cover.slice(0, 500),
        genre: 'Spotify',
        source: 'spotify',
        bpm,
        keyIndex,
      };
      if (year && !Number.isNaN(year)) track.year = year;
      if (item.audioPreview?.url) track.previewUrl = item.audioPreview.url.slice(0, 500);
      if (item.uri) track.spotifyUri = item.uri.slice(0, 200);
      tracks.push(track);
    }
    return {
      album: {
        id: `sp_al_${spotifyAlbumId}`,
        name: entity.name,
        artist: albumArtist,
        coverUrl: cover,
        year: year && !Number.isNaN(year) ? year : undefined,
        releaseDate,
        recordType: classifyReleaseType({
          title: entity.name,
          artistName: albumArtist,
          dzTrackCount: tracks.length,
        }),
      },
      tracks,
    };
  } catch {
    return null;
  }
}

async function fetchSpotifyEmbedTrack(spotifyTrackId: string): Promise<NormalizedTrack | null> {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(spotifyTrackId)) return null;
  try {
    const resp = await fetch(
      `https://open.spotify.com/embed/track/${encodeURIComponent(spotifyTrackId)}`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' },
        signal: AbortSignal.timeout(3500),
      },
    );
    if (!resp.ok) return null;
    const html = await resp.text();
    const match = html.match(
      /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/,
    );
    if (!match?.[1]) return null;
    const parsed = JSON.parse(match[1]) as {
      props?: {
        pageProps?: {
          state?: {
            data?: {
              entity?: {
                name?: string;
                title?: string;
                subtitle?: string;
                duration?: number;
                uri?: string;
                coverArt?: { sources?: Array<{ url?: string }> };
                audioPreview?: { url?: string };
              };
            };
          };
        };
      };
    };
    const entity = parsed.props?.pageProps?.state?.data?.entity;
    const title = entity?.title || entity?.name;
    if (!title) return null;
    const artist = entity?.subtitle || 'Artista';
    const cover =
      entity?.coverArt?.sources?.[0]?.url ||
      '/src/assets/images/cover_midnight_synth_1797270672135.jpg';
    const { bpm, keyIndex } = deterministicAudioSeed(`${title}:${artist}`);
    const tr: NormalizedTrack = {
      id: sanitizeSafeId(spotifyTrackId, 'sp_tr'),
      title: title.slice(0, 200),
      artist: artist.slice(0, 200),
      album: title.slice(0, 200),
      durationMs: Math.min(3600000, Math.max(1000, entity?.duration ?? 195000)),
      coverUrl: cover.slice(0, 500),
      genre: 'Spotify',
      source: 'spotify',
      bpm,
      keyIndex,
    };
    if (entity?.audioPreview?.url) tr.previewUrl = entity.audioPreview.url.slice(0, 500);
    if (entity?.uri) tr.spotifyUri = entity.uri.slice(0, 200);
    return tr;
  } catch {
    return null;
  }
}

let cachedSpotifyAppToken: { token: string; expiresAt: number } | null = null;
async function getSpotifyAppToken(): Promise<string | null> {
  const clientId = process.env['SPOTIFY_CLIENT_ID']?.trim();
  const clientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim();
  if (!clientId || !clientSecret) return null;
  if (cachedSpotifyAppToken && Date.now() < cachedSpotifyAppToken.expiresAt - 30_000) {
    return cachedSpotifyAppToken.token;
  }
  try {
    const authHeader = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const resp = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(3000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) return null;
    cachedSpotifyAppToken = {
      token: data.access_token,
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    };
    return data.access_token;
  } catch {
    return null;
  }
}

async function searchSpotifyOfficial(query: string): Promise<SearchArtistResult[]> {
  const token = await getSpotifyAppToken();
  if (!token) return [];
  try {
    const resp = await fetch(
      `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=artist&market=ES&limit=6`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      artists?: {
        items?: Array<{
          id?: string;
          name?: string;
          followers?: { total?: number };
          genres?: string[];
          images?: Array<{ url?: string }>;
        }>;
      };
    };
    return (data.artists?.items ?? [])
      .filter((a) => Boolean(a.id && a.name))
      .map((a) => ({
        id: `sp_ar_${a.id}`,
        name: a.name!,
        coverUrl: a.images?.[0]?.url || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
        monthlyListeners: a.followers?.total || 5000,
        genre: a.genres?.[0],
      }));
  } catch {
    return [];
  }
}

function parseYtmDurationMs(raw?: string): number {
  if (!raw) return 200000;
  const parts = raw.trim().split(':').map((n) => Number(n));
  if (parts.some((n) => Number.isNaN(n))) return 200000;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 200000;
}

async function postYtmJson(endpoint: 'search' | 'browse', payload: Record<string, unknown>, timeoutMs = 3500) {
  try {
    const resp = await fetch(`https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20240724.01.00',
            hl: 'es',
            gl: 'ES',
          },
        },
        ...payload,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) return null;
    return (await resp.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function buildYouTubeMusicAlbum(rawBrowseId: string) {
  const browseId = rawBrowseId.replace(/^yt_al_/, '');
  if (!/^MPREb_[A-Za-z0-9_-]+$/.test(browseId)) return null;
  const d = await postYtmJson('browse', { browseId }, 4000);
  if (!d) return null;

  type YtmRun = { text?: string; navigationEndpoint?: { browseEndpoint?: { browseId?: string } } };
  const tabs = (d as {
    contents?: {
      twoColumnBrowseResultsRenderer?: {
        tabs?: Array<{
          tabRenderer?: {
            content?: {
              sectionListRenderer?: {
                contents?: Array<{
                  musicResponsiveHeaderRenderer?: {
                    title?: { runs?: YtmRun[] };
                    subtitle?: { runs?: YtmRun[] };
                    straplineTextOne?: { runs?: YtmRun[] };
                    thumbnail?: {
                      musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
                    };
                  };
                }>;
              };
            };
          };
        }>;
        secondaryContents?: {
          sectionListRenderer?: {
            contents?: Array<{
              musicShelfRenderer?: {
                contents?: Array<{
                  musicResponsiveListItemRenderer?: {
                    playlistItemData?: { videoId?: string };
                    flexColumns?: Array<{
                      musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: YtmRun[] } };
                    }>;
                    fixedColumns?: Array<{
                      musicResponsiveListItemFixedColumnRenderer?: { text?: { runs?: YtmRun[] } };
                    }>;
                  };
                }>;
              };
            }>;
          };
        };
      };
    };
  })?.contents?.twoColumnBrowseResultsRenderer;

  const header =
    tabs?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]
      ?.musicResponsiveHeaderRenderer;
  const albumTitle = header?.title?.runs?.map((r) => r.text || '').join('').trim();
  if (!albumTitle) return null;
  const artistName =
    header?.straplineTextOne?.runs?.map((r) => r.text || '').join('').trim() || 'Artista';
  const artistUcId =
    header?.straplineTextOne?.runs?.find((r) =>
      r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC'),
    )?.navigationEndpoint?.browseEndpoint?.browseId;
  const subtitle = header?.subtitle?.runs?.map((r) => r.text || '').join('') || '';
  const yearMatch = subtitle.match(/\b(19\d{2}|20\d{2})\b/);
  const year = yearMatch ? Number(yearMatch[1]) : undefined;
  const cover =
    header?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url ||
    '/src/assets/images/cover_solar_chill_1797270672355.jpg';

  const shelfContents =
    tabs?.secondaryContents?.sectionListRenderer?.contents?.[0]?.musicShelfRenderer?.contents ?? [];
  const tracks: NormalizedTrack[] = [];
  for (const item of shelfContents) {
    const m = item.musicResponsiveListItemRenderer;
    const vid = m?.playlistItemData?.videoId;
    const title = m?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
      ?.map((r) => r.text || '')
      .join('')
      .trim();
    if (!title) continue;
    const durStr =
      m?.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs
        ?.map((r) => r.text || '')
        .join('') || '';
    const { bpm, keyIndex } = deterministicAudioSeed(`${title}:${artistName}`);
    tracks.push({
      id: vid ? `yt_${vid}` : sanitizeSafeId(`${albumTitle}:${title}`, 'yt_tr'),
      title: title.slice(0, 200),
      artist: artistName.slice(0, 200),
      album: albumTitle.slice(0, 200),
      albumId: `yt_al_${browseId}`,
      durationMs: parseYtmDurationMs(durStr),
      coverUrl: cover,
      genre: 'Catálogo',
      year,
      source: 'spotify',
      bpm,
      keyIndex,
    });
  }

  return {
    artistUcId,
    album: {
      id: `yt_al_${browseId}`,
      name: albumTitle,
      artist: artistName,
      coverUrl: cover,
      year,
      recordType: classifyReleaseType({
        title: albumTitle,
        artistName,
        dzRecordType: /ep/i.test(subtitle) ? 'ep' : /single|sencillo/i.test(subtitle) ? 'single' : 'album',
        dzTrackCount: tracks.length,
      }),
    },
    tracks,
  };
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .trim();
}

const NON_MUSIC_CHANNEL_RE =
  /\b(national park|wildlife|alligator|airboat|swamp|tour guide|tours and rides|fishing|entropia|mmo|high school|marching band|drumline|gator band|real estate|weather forecast|news channel|football club|soccer)\b/i;

const MUSIC_CHANNEL_CUE_RE =
  /\b(m[uú]sica|music|banda|grupo|rock|pop|indie|punk|metal|hip\s?hop|rap|jazz|folk|electronic|dj|cantante|singer|song|canci[oó]n|canciones|disco|discograf[ií]a|[aá]lbum|album|single|spotify|bandcamp|sello|records|tema|topic|guitar|acoustic|directo)\b/i;

async function fetchYouTubeChannelRssCatalog(browseId: string) {
  if (!/^UC[A-Za-z0-9_-]{10,40}$/.test(browseId)) return null;
  try {
    const [rssResp, htmlResp] = await Promise.all([
      fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(browseId)}`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(3500),
      }).catch(() => null),
      fetch(`https://www.youtube.com/channel/${encodeURIComponent(browseId)}`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept-Language': 'es-ES,es;q=0.9',
        },
        signal: AbortSignal.timeout(3500),
      }).catch(() => null),
    ]);

    const xml = rssResp?.ok ? await rssResp.text() : '';
    const html = htmlResp?.ok ? await htmlResp.text() : '';
    if (!xml && !html) return null;

    const ogTitle = html.match(/<meta property="og:title" content="([^"]+)"/)?.[1];
    const ogImage = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
    const ogDesc = html.match(/<meta property="og:description" content="([^"]+)"/)?.[1];
    const rssAuthor = xml.match(/<author>\s*<name>([\s\S]*?)<\/name>/)?.[1];

    const artistName = decodeXmlEntities(ogTitle || rssAuthor || '')
      .replace(/\s*-\s*(?:Topic|Tema)$/i, '')
      .trim();
    if (!artistName) return null;

    const coverUrl = ogImage
      ? decodeXmlEntities(ogImage)
      : '/src/assets/images/cover_midnight_synth_1797270672135.jpg';
    const channelDesc = ogDesc ? decodeXmlEntities(ogDesc).replace(/\s+/g, ' ').trim() : '';

    const tracks: NormalizedTrack[] = [];
    const seenVids = new Set<string>();
    const artistTokens = normalizeMatchKey(artistName)
      .replace(/^(el|la|los|las|the)\s+/i, '')
      .trim();

    for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
      const block = m[1];
      const vid = block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1]?.trim();
      const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1];
      if (!vid || !rawTitle || seenVids.has(vid)) continue;
      seenVids.add(vid);

      let cleanTitle = decodeXmlEntities(rawTitle).replace(/\s+/g, ' ').trim();
      // Trim trailing " - Artist" or leading "Artist - " when unambiguous
      const dashParts = cleanTitle.split(/\s+[-–—]\s+/);
      if (dashParts.length >= 2) {
        const lastNorm = normalizeMatchKey(dashParts[dashParts.length - 1]);
        const firstNorm = normalizeMatchKey(dashParts[0]);
        if (
          lastNorm &&
          (lastNorm === normalizeMatchKey(artistName) || (artistTokens && lastNorm === artistTokens))
        ) {
          cleanTitle = dashParts.slice(0, -1).join(' - ').trim() || cleanTitle;
        } else if (
          firstNorm &&
          (firstNorm === normalizeMatchKey(artistName) || (artistTokens && firstNorm === artistTokens))
        ) {
          cleanTitle = dashParts.slice(1).join(' - ').trim() || cleanTitle;
        }
      }

      const pubStr = block.match(/<published>([^<]+)<\/published>/)?.[1];
      const pubYear = pubStr ? parseValidYear(pubStr) : undefined;
      const thumbRaw = block.match(/<media:thumbnail[^>]*url="([^"]+)"/)?.[1];
      const thumb = thumbRaw || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
      const { bpm, keyIndex } = deterministicAudioSeed(`${cleanTitle}:${artistName}`);
      tracks.push({
        id: `yt_${vid}`,
        title: cleanTitle.slice(0, 200),
        artist: artistName.slice(0, 200),
        album: 'Catálogo',
        durationMs: 205000,
        coverUrl: thumb,
        genre: 'Catálogo',
        year: pubYear,
        source: 'spotify',
        bpm,
        keyIndex,
      });
    }

    if (tracks.length === 0) return null;

    const bioInfo = await getArtistBioInfo(artistName, []);
    const resolvedBio = bioInfo.bio || channelDesc || bioInfo.description;

    return {
      artist: {
        id: `yt_ar_${browseId}`,
        name: artistName,
        coverUrl,
        monthlyListeners: 18500,
        bio: resolvedBio,
        description: channelDesc || bioInfo.description,
        genres: bioInfo.genres,
        wikiUrl: bioInfo.wikiUrl,
      },
      tracks,
      albums: [],
    };
  } catch {
    return null;
  }
}

async function buildYouTubeMusicArtistCatalog(rawUcId: string) {
  const browseId = rawUcId.replace(/^yt_ar_/, '');
  if (!/^UC[A-Za-z0-9_-]{10,40}$/.test(browseId)) return null;
  const d = await postYtmJson('browse', { browseId }, 4000);

  if (d) {
    type YtmRun = { text?: string; navigationEndpoint?: { browseEndpoint?: { browseId?: string } } };
    const root = d as {
      header?: {
        musicImmersiveHeaderRenderer?: {
          title?: { runs?: YtmRun[] };
          description?: { runs?: YtmRun[] };
          thumbnail?: { musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } } };
        };
        musicVisualHeaderRenderer?: {
          title?: { runs?: YtmRun[] };
          thumbnail?: { musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } } };
        };
      };
      contents?: {
        singleColumnBrowseResultsRenderer?: {
          tabs?: Array<{
            tabRenderer?: {
              content?: {
                sectionListRenderer?: {
                  contents?: Array<{
                    musicShelfRenderer?: {
                      contents?: Array<{
                        musicResponsiveListItemRenderer?: {
                          playlistItemData?: { videoId?: string };
                          overlay?: {
                            musicItemThumbnailOverlayRenderer?: {
                              content?: {
                                musicPlayButtonRenderer?: {
                                  playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
                                };
                              };
                            };
                          };
                          thumbnail?: {
                            musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
                          };
                          flexColumns?: Array<{
                            musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: YtmRun[] } };
                          }>;
                        };
                      }>;
                    };
                    musicCarouselShelfRenderer?: {
                      header?: {
                        musicCarouselShelfBasicHeaderRenderer?: {
                          title?: { runs?: YtmRun[] };
                        };
                      };
                      contents?: Array<{
                        musicTwoRowItemRenderer?: {
                          title?: { runs?: YtmRun[] };
                          subtitle?: { runs?: YtmRun[] };
                          navigationEndpoint?: { browseEndpoint?: { browseId?: string } };
                          thumbnailRenderer?: {
                            musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
                          };
                        };
                      }>;
                    };
                  }>;
                };
              };
            };
          }>;
        };
      };
    };

    const header =
      root.header?.musicImmersiveHeaderRenderer || root.header?.musicVisualHeaderRenderer;
    const artistName = header?.title?.runs?.map((r) => r.text || '').join('').trim();
    if (artistName) {
      const coverUrl =
        header?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url ||
        '/src/assets/images/cover_midnight_synth_1797270672135.jpg';

      const secs =
        root.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
          ?.sectionListRenderer?.contents ?? [];

      const tracks: NormalizedTrack[] = [];
      const albums: SearchAlbumResult[] = [];
      const seenAlbumIds = new Set<string>();

      for (const sec of secs) {
        for (const it of sec.musicShelfRenderer?.contents ?? []) {
          const m = it.musicResponsiveListItemRenderer;
          const vid =
            m?.playlistItemData?.videoId ||
            m?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
              ?.playNavigationEndpoint?.watchEndpoint?.videoId;
          const title = m?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
            ?.map((r) => r.text || '')
            .join('')
            .trim();
          if (!title) continue;
          const albumRuns = m?.flexColumns?.[2]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs;
          const albumTitle = albumRuns?.map((r) => r.text || '').join('').trim() || 'Sencillo';
          const albumBrowseId = albumRuns?.find((r) =>
            r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('MPREb_'),
          )?.navigationEndpoint?.browseEndpoint?.browseId;
          const thumb =
            m?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || coverUrl;
          const { bpm, keyIndex } = deterministicAudioSeed(`${title}:${artistName}`);
          tracks.push({
            id: vid ? `yt_${vid}` : sanitizeSafeId(`${artistName}:${title}`, 'yt_tr'),
            title: title.slice(0, 200),
            artist: artistName.slice(0, 200),
            album: albumTitle.slice(0, 200),
            ...(albumBrowseId ? { albumId: `yt_al_${albumBrowseId}` } : {}),
            durationMs: 205000,
            coverUrl: thumb,
            genre: 'Catálogo',
            source: 'spotify',
            bpm,
            keyIndex,
          });
        }

        const carouselTitle =
          sec.musicCarouselShelfRenderer?.header?.musicCarouselShelfBasicHeaderRenderer?.title?.runs
            ?.map((r) => r.text || '')
            .join('') || '';
        if (/álbum|album|single|sencillo|ep/i.test(carouselTitle)) {
          for (const card of sec.musicCarouselShelfRenderer?.contents ?? []) {
            const tw = card.musicTwoRowItemRenderer;
            const alTitle = tw?.title?.runs?.map((r) => r.text || '').join('').trim();
            const bid = tw?.navigationEndpoint?.browseEndpoint?.browseId;
            if (!alTitle || !bid || !bid.startsWith('MPREb_')) continue;
            const idStr = `yt_al_${bid}`;
            if (seenAlbumIds.has(idStr)) continue;
            seenAlbumIds.add(idStr);
            const sub = tw?.subtitle?.runs?.map((r) => r.text || '').join('') || '';
            const yMatch = sub.match(/\b(19\d{2}|20\d{2})\b/);
            const year = yMatch ? Number(yMatch[1]) : undefined;
            const alCover =
              tw?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url ||
              coverUrl;
            albums.push({
              id: idStr,
              name: alTitle,
              artist: artistName,
              coverUrl: alCover,
              year,
              recordType: classifyReleaseType({
                title: alTitle,
                artistName,
                dzRecordType: /sencillo|single/i.test(carouselTitle) || /sencillo|single/i.test(sub)
                  ? 'single'
                  : /ep/i.test(sub)
                    ? 'ep'
                    : 'album',
              }),
            });
          }
        }
      }

      if (tracks.length > 0 || albums.length > 0) {
        const bioInfo = await getArtistBioInfo(artistName, []);
        return {
          artist: {
            id: `yt_ar_${browseId}`,
            name: artistName,
            coverUrl: albums[0]?.coverUrl || coverUrl,
            monthlyListeners: 25000,
            bio: bioInfo.bio,
            description: bioInfo.description,
            genres: bioInfo.genres,
            wikiUrl: bioInfo.wikiUrl,
          },
          tracks,
          albums,
        };
      }
    }
  }

  return fetchYouTubeChannelRssCatalog(browseId);
}

async function searchYouTubeChannelsForMusic(
  query: string,
): Promise<Array<SearchArtistResult & { description?: string; boost?: number }>> {
  const cleanQ = query.trim();
  if (cleanQ.length < 2) return [];

  const qLower = cleanQ.toLowerCase();
  const hasCue = MUSIC_CHANNEL_CUE_RE.test(qLower);
  const terms = hasCue
    ? [cleanQ, `${cleanQ} topic`]
    : [cleanQ, `${cleanQ} topic`, `${cleanQ} tema`, `${cleanQ} musica`, `${cleanQ} banda`];

  const qWords = normalizeMatchKey(cleanQ.replace(/^(el|la|los|las|the)\s+/i, ''))
    .split(' ')
    .filter((w) => w.length >= 2);
  const qNorm = normalizeMatchKey(cleanQ);

  const fetchChannelsForTerm = async (term: string, isMusicHintTerm: boolean) => {
    try {
      const resp = await fetch(
        `https://www.youtube.com/results?search_query=${encodeURIComponent(term)}&sp=EgIQAg%253D%253D`,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept-Language': 'es-ES,es;q=0.9',
          },
          signal: AbortSignal.timeout(3400),
        },
      );
      if (!resp.ok) return [];
      const html = await resp.text();
      const m = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
      if (!m?.[1]) return [];
      const parsed = JSON.parse(m[1]) as {
        contents?: {
          twoColumnSearchResultsRenderer?: {
            primaryContents?: {
              sectionListRenderer?: {
                contents?: Array<{
                  itemSectionRenderer?: {
                    contents?: Array<{
                      channelRenderer?: {
                        channelId?: string;
                        title?: { simpleText?: string };
                        descriptionSnippet?: { runs?: Array<{ text?: string }> };
                        thumbnail?: { thumbnails?: Array<{ url?: string }> };
                      };
                    }>;
                  };
                }>;
              };
            };
          };
        };
      };

      const secs =
        parsed.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
          ?.contents ?? [];
      const list: Array<SearchArtistResult & { description?: string; boost?: number }> = [];
      for (const sec of secs) {
        for (const item of sec.itemSectionRenderer?.contents ?? []) {
          const cr = item.channelRenderer;
          const cid = cr?.channelId;
          const title = cr?.title?.simpleText?.trim();
          if (!cid || !/^UC[A-Za-z0-9_-]{10,40}$/.test(cid) || !title) continue;
          const desc =
            cr?.descriptionSnippet?.runs?.map((r) => r.text || '').join('').trim() || '';
          const combined = `${title} ${desc}`;
          const isTopicChannel = /\s*-\s*(?:Topic|Tema)$/i.test(title);
          const isMusicDesc = isTopicChannel || MUSIC_CHANNEL_CUE_RE.test(combined);
          if (NON_MUSIC_CHANNEL_RE.test(combined) && !isMusicDesc) continue;
          if (!isMusicHintTerm && !isMusicDesc) continue;

          const cleanTitle = title.replace(/\s*-\s*(?:Topic|Tema)$/i, '').trim();
          const titleNorm = normalizeMatchKey(cleanTitle);
          const descNorm = normalizeMatchKey(desc);
          const hasWordHit =
            qWords.length === 0 ||
            qWords.some((w) => titleNorm.includes(w) || descNorm.includes(w));
          if (!hasWordHit) continue;

          const descWordHits = qWords.filter((w) => descNorm.includes(w)).length;
          const exactNameBonus =
            titleNorm === qNorm || artistNamesMatch(cleanTitle, cleanQ) ? 14000 : 0;

          let thumb = cr?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || '';
          if (thumb.startsWith('//')) thumb = `https:${thumb}`;
          thumb = thumb.replace(/=s\d+-c-k/, '=s500-c-k');

          list.push({
            id: `yt_ar_${cid}`,
            name: cleanTitle,
            coverUrl: thumb,
            monthlyListeners: isTopicChannel ? 28000 : isMusicDesc ? 22000 : 12000,
            genre: isTopicChannel ? 'Spotify / Topic' : isMusicDesc ? 'Banda / Música' : 'YouTube Music',
            description: desc,
            boost: (isTopicChannel ? 14000 : isMusicDesc ? 8000 : 0) + exactNameBonus + descWordHits * 10000,
          });
          if (list.length >= 6) break;
        }
      }
      return list;
    } catch {
      return [];
    }
  };

  // Fallback video search for auto-generated "Provided to YouTube" distributor uploads (DistroKid, TuneCore, Altafonte, etc.)
  const fetchProvidedToYouTubeChannels = async () => {
    try {
      const resp = await fetch(
        `https://www.youtube.com/results?search_query=${encodeURIComponent(`"${cleanQ}" "Provided to YouTube"`)}`,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept-Language': 'es-ES,es;q=0.9',
          },
          signal: AbortSignal.timeout(3400),
        },
      );
      if (!resp.ok) return [];
      const html = await resp.text();
      const m = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
      if (!m?.[1]) return [];
      const parsed = JSON.parse(m[1]) as {
        contents?: {
          twoColumnSearchResultsRenderer?: {
            primaryContents?: {
              sectionListRenderer?: {
                contents?: Array<{
                  itemSectionRenderer?: {
                    contents?: Array<{
                      videoRenderer?: {
                        ownerText?: {
                          runs?: Array<{
                            text?: string;
                            navigationEndpoint?: { browseEndpoint?: { browseId?: string } };
                          }>;
                        };
                        thumbnail?: { thumbnails?: Array<{ url?: string }> };
                      };
                    }>;
                  };
                }>;
              };
            };
          };
        };
      };

      const secs =
        parsed.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
          ?.contents ?? [];
      const out: Array<SearchArtistResult & { description?: string; boost?: number }> = [];
      const seen = new Set<string>();
      for (const sec of secs) {
        for (const item of sec.itemSectionRenderer?.contents ?? []) {
          const vr = item.videoRenderer;
          const ownerRun = vr?.ownerText?.runs?.[0];
          const cid = ownerRun?.navigationEndpoint?.browseEndpoint?.browseId;
          const ownerRaw = ownerRun?.text?.trim() || '';
          if (!cid || !/^UC[A-Za-z0-9_-]{10,40}$/.test(cid) || !ownerRaw || seen.has(cid)) continue;
          const cleanName = ownerRaw.replace(/\s*-\s*(?:Topic|Tema)$/i, '').trim();
          const nameNorm = normalizeMatchKey(cleanName);
          const matchesQuery =
            nameNorm === qNorm ||
            artistNamesMatch(cleanName, cleanQ) ||
            (qWords.length > 0 && qWords.every((w) => nameNorm.includes(w)));
          if (!matchesQuery) continue;
          seen.add(cid);
          let thumb = vr?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || '';
          if (thumb.startsWith('//')) thumb = `https:${thumb}`;
          out.push({
            id: `yt_ar_${cid}`,
            name: cleanName,
            coverUrl: thumb,
            monthlyListeners: 26000,
            genre: /\s*-\s*(?:Topic|Tema)$/i.test(ownerRaw) ? 'Spotify / Topic' : 'Banda / Música',
            boost: 18000,
          });
          if (out.length >= 4) break;
        }
      }
      return out;
    } catch {
      return [];
    }
  };

  const results = await Promise.all([
    ...terms.map((t, idx) => fetchChannelsForTerm(t, idx > 0 || hasCue)),
    fetchProvidedToYouTubeChannels(),
  ]);
  const byId = new Map<string, SearchArtistResult & { description?: string; boost?: number }>();
  for (const group of results) {
    for (const item of group) {
      const prev = byId.get(item.id);
      if (!prev || (item.boost || 0) > (prev.boost || 0)) {
        byId.set(item.id, item);
      }
    }
  }
  return Array.from(byId.values()).slice(0, 10);
}

async function searchYouTubeMusicCatalog(query: string): Promise<{
  artists: SearchArtistResult[];
  tracks: NormalizedTrack[];
  albums: SearchAlbumResult[];
}> {
  const [artistRes, songsRes, albumsRes, allRes] = await Promise.all([
    postYtmJson('search', { query, params: 'EgWKAQIgAWoKEAkQChADEAUQBA%3D%3D' }, 3200),
    postYtmJson('search', { query, params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV' }, 3200),
    postYtmJson('search', { query, params: 'EgWKAQIYAWoMEAMQBBAJEAoQBRAV' }, 3200),
    postYtmJson('search', { query }, 3200),
  ]);

  const foundArtists: SearchArtistResult[] = [];
  const foundTracks: NormalizedTrack[] = [];
  const foundAlbums: SearchAlbumResult[] = [];
  const seenArtistIds = new Set<string>();
  const seenTrackIds = new Set<string>();
  const seenAlbumIds = new Set<string>();

  type YtmRun = { text?: string; navigationEndpoint?: { browseEndpoint?: { browseId?: string } } };
  const extractSecs = (d: Record<string, unknown> | null) =>
    ((d as {
      contents?: {
        tabbedSearchResultsRenderer?: {
          tabs?: Array<{
            tabRenderer?: {
              content?: {
                sectionListRenderer?: {
                  contents?: Array<{
                    musicCardShelfRenderer?: {
                      title?: { runs?: YtmRun[] };
                      subtitle?: { runs?: YtmRun[] };
                      thumbnail?: {
                        musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
                      };
                    };
                    musicShelfRenderer?: {
                      contents?: Array<{
                        musicResponsiveListItemRenderer?: {
                          playlistItemData?: { videoId?: string };
                          navigationEndpoint?: { browseEndpoint?: { browseId?: string } };
                          overlay?: {
                            musicItemThumbnailOverlayRenderer?: {
                              content?: {
                                musicPlayButtonRenderer?: {
                                  playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
                                };
                              };
                            };
                          };
                          flexColumns?: Array<{
                            musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: YtmRun[] } };
                          }>;
                          thumbnail?: {
                            musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
                          };
                        };
                      }>;
                    };
                  }>;
                };
              };
            };
          }>;
        };
      };
    })?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer
      ?.contents) ?? [];

  const pushArtist = (ucId: string | undefined, name: string, coverUrl: string, listeners = 22000) => {
    if (!ucId || !/^UC[A-Za-z0-9_-]{10,40}$/.test(ucId) || !name || seenArtistIds.has(ucId)) return;
    seenArtistIds.add(ucId);
    foundArtists.push({
      id: `yt_ar_${ucId}`,
      name: name.replace(/\s*-\s*(?:Topic|Tema)$/i, '').trim(),
      coverUrl,
      monthlyListeners: listeners,
    });
  };

  for (const sec of [
    ...extractSecs(artistRes),
    ...extractSecs(songsRes),
    ...extractSecs(albumsRes),
    ...extractSecs(allRes),
  ]) {
    const card = sec.musicCardShelfRenderer;
    if (card) {
      const bid = card.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId;
      const title = card.title?.runs?.map((r) => r.text || '').join('').trim();
      const thumb =
        card.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || '';
      if (bid?.startsWith('UC') && title) {
        pushArtist(bid, title, thumb, 28000);
      } else if (bid?.startsWith('MPREb_') && title) {
        const alData = await buildYouTubeMusicAlbum(bid);
        if (alData?.artistUcId) {
          pushArtist(alData.artistUcId, alData.album.artist, alData.album.coverUrl || thumb, 26000);
        }
        if (alData && !seenAlbumIds.has(alData.album.id)) {
          seenAlbumIds.add(alData.album.id);
          foundAlbums.push(alData.album);
        }
      }
      for (const r of card.subtitle?.runs ?? []) {
        const subBid = r.navigationEndpoint?.browseEndpoint?.browseId;
        if (subBid?.startsWith('UC') && r.text?.trim()) {
          pushArtist(subBid, r.text.trim(), thumb, 22000);
        }
      }
    }

    for (const item of (sec.musicShelfRenderer?.contents ?? []).slice(0, 10)) {
      const m = item.musicResponsiveListItemRenderer;
      if (!m) continue;
      const bid = m.navigationEndpoint?.browseEndpoint?.browseId;
      const titleRuns = m.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
      const subRuns = m.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
      const albumRuns = m.flexColumns?.[2]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
      const name = titleRuns.map((r) => r.text || '').join('').trim();
      const subText = subRuns.map((r) => r.text || '').join('').trim();
      const thumb =
        m.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || '';

      if (bid?.startsWith('UC') && name && (!subText || /artista|artist/i.test(subText))) {
        pushArtist(bid, name, thumb, 18000);
      }

      // Extract clickable UC artist links embedded inside Songs & Albums rows
      for (const r of [...subRuns, ...albumRuns]) {
        const rBid = r.navigationEndpoint?.browseEndpoint?.browseId;
        if (rBid?.startsWith('UC') && r.text?.trim()) {
          pushArtist(rBid, r.text.trim(), thumb, 20000);
        }
      }

      // Extract YTM Album rows
      if (bid?.startsWith('MPREb_') && name && !seenAlbumIds.has(`yt_al_${bid}`)) {
        seenAlbumIds.add(`yt_al_${bid}`);
        const subParts = subText.split('•').map((p) => p.trim()).filter(Boolean);
        const artistFromRun =
          subRuns.find((r) => r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC'))?.text?.trim() ||
          subParts.find((p) => !/^(?:álbum|album|single|sencillo|ep|\d{4})$/i.test(p)) ||
          'Artista';
        const yearMatch = subText.match(/\b(19\d{2}|20\d{2})\b/);
        const year = yearMatch ? Number(yearMatch[1]) : undefined;
        foundAlbums.push({
          id: `yt_al_${bid}`,
          name,
          artist: artistFromRun,
          coverUrl: thumb || '/src/assets/images/cover_solar_chill_1797270672355.jpg',
          year,
          recordType: classifyReleaseType({
            title: name,
            artistName: artistFromRun,
            dzRecordType: /sencillo|single/i.test(subText) ? 'single' : /ep/i.test(subText) ? 'ep' : 'album',
          }),
        });
      }

      // Extract YTM Song rows
      const vid =
        m.playlistItemData?.videoId ||
        m.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
          ?.playNavigationEndpoint?.watchEndpoint?.videoId;
      if (vid && /^[a-zA-Z0-9_-]{11}$/.test(vid) && name && !seenTrackIds.has(vid)) {
        seenTrackIds.add(vid);
        const subParts = subText.split('•').map((p) => p.trim()).filter(Boolean);
        const durPart = subParts.find((p) => /^\d+(?::\d{2}){1,2}$/.test(p));
        const artistPart =
          subRuns.find((r) => r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC'))?.text?.trim() ||
          subParts.find(
            (p) =>
              p !== durPart &&
              !/^(?:canci[oó]n|song|v[ií]deo|video|reproducciones|plays|\d+(?:[\s.,]\d+)?\s*[KMkm]?\s*(?:de\s+)?reproducciones)$/i.test(
                p,
              ),
          ) ||
          'Artista';
        const alBid =
          subRuns.find((r) => r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('MPREb_'))
            ?.navigationEndpoint?.browseEndpoint?.browseId ||
          albumRuns.find((r) => r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('MPREb_'))
            ?.navigationEndpoint?.browseEndpoint?.browseId;
        const alName =
          albumRuns.map((r) => r.text || '').join('').trim() ||
          subRuns
            .find((r) => r.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('MPREb_'))
            ?.text?.trim() ||
          'Sencillo';
        const { bpm, keyIndex } = deterministicAudioSeed(`${name}:${artistPart}`);
        foundTracks.push({
          id: `yt_${vid}`,
          title: name.slice(0, 200),
          artist: artistPart.slice(0, 200),
          album: alName.slice(0, 200),
          ...(alBid ? { albumId: `yt_al_${alBid}` } : {}),
          durationMs: parseYtmDurationMs(durPart),
          coverUrl: thumb || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          genre: 'Catálogo',
          source: 'spotify',
          bpm,
          keyIndex,
        });
      }
    }
  }

  return {
    artists: foundArtists,
    tracks: foundTracks.slice(0, 16),
    albums: foundAlbums.slice(0, 10),
  };
}

async function searchYouTubeMusicArtists(query: string): Promise<SearchArtistResult[]> {
  const cat = await searchYouTubeMusicCatalog(query);
  return cat.artists;
}

async function findSpotifyArtistIdViaMusicBrainz(artistName: string): Promise<string | null> {
  const job = mbQueueTail.then(async () => {
    const clean = artistName.replace(/"/g, '').trim();
    if (!clean) return null;
    try {
      let picked: { id?: string; name?: string } | undefined;
      for (const qExpr of [`artist:"${clean}"`, `artist:${clean}`]) {
        const waitMs = Math.max(0, 1100 - (Date.now() - lastMbCallAt));
        if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
        lastMbCallAt = Date.now();
        const sr = await fetch(
          `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(qExpr)}&fmt=json&limit=5`,
          { headers: { 'User-Agent': MB_USER_AGENT }, signal: AbortSignal.timeout(2200) },
        );
        if (!sr.ok) continue;
        const sj = (await sr.json()) as {
          artists?: Array<{ id?: string; name?: string }>;
        };
        const list = sj.artists ?? [];
        if (list.length > 0) {
          picked = list.find((a) => a.name && artistNamesMatch(a.name, artistName)) ?? list[0];
          break;
        }
      }
      if (!picked?.id) return null;
      await new Promise((r) => setTimeout(r, 1100));
      lastMbCallAt = Date.now();
      const relResp = await fetch(
        `https://musicbrainz.org/ws/2/artist/${picked.id}?inc=url-rels&fmt=json`,
        { headers: { 'User-Agent': MB_USER_AGENT }, signal: AbortSignal.timeout(2200) },
      );
      if (!relResp.ok) return null;
      const relJson = (await relResp.json()) as {
        relations?: Array<{ url?: { resource?: string } }>;
      };
      for (const rel of relJson.relations ?? []) {
        const m = rel.url?.resource?.match(/open\.spotify\.com\/artist\/([a-zA-Z0-9]{10,40})/);
        if (m?.[1]) return m[1];
      }
      return null;
    } catch {
      return null;
    }
  });
  mbQueueTail = job.catch(() => null);
  return Promise.race([job, new Promise<null>((r) => setTimeout(() => r(null), 3800))]);
}

async function getItunesArtistAlbums(artistName: string): Promise<ItunesAlbumRow[]> {
  const key = normalizeArtistKey(artistName);
  if (!key) return [];
  const cached = itunesArtistCache.get(key);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1000) {
    return cached.rows;
  }
  try {
    const searchJson = await fetchItunesJson<{
      results?: Array<{ artistId?: number; artistName?: string }>;
    }>(
      `https://itunes.apple.com/search?term=${encodeURIComponent(artistName)}&media=music&entity=musicArtist&country=ES&limit=6`,
      3000,
    );
    const candidates = searchJson?.results ?? [];
    const picked =
      candidates.find((c) => c.artistName && artistNamesMatch(c.artistName, artistName)) ??
      candidates[0];
    if (!picked?.artistId) return [];

    const lookupJson = await fetchItunesJson<{
      results?: Array<ItunesAlbumRow & { wrapperType?: string }>;
    }>(
      `https://itunes.apple.com/lookup?id=${picked.artistId}&entity=album&country=ES&limit=200`,
      3500,
    );
    if (!lookupJson) return [];
    const rows = (lookupJson.results ?? []).filter(
      (r) => r.wrapperType === 'collection' && r.collectionName,
    );
    itunesArtistCache.set(key, { ts: Date.now(), rows });
    return rows;
  } catch {
    return [];
  }
}

async function searchItunesAlbumCandidates(
  albumName: string,
  artistName: string,
): Promise<ItunesAlbumRow[]> {
  const baseTitle = stripEditionTags(albumName) || albumName;
  const query = artistName ? `${baseTitle} ${artistName}` : baseTitle;
  try {
    const json = await fetchItunesJson<{ results?: ItunesAlbumRow[] }>(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=album&country=ES&limit=12`,
      2500,
    );
    const rows = json?.results ?? [];
    if (!artistName) return rows;
    return rows.filter((r) => r.artistName && artistNamesMatch(r.artistName, artistName));
  } catch {
    return [];
  }
}

function queryMusicBrainzFirstYear(albumName: string, artistName: string): Promise<number | null> {
  const baseTitle = stripEditionTags(albumName) || albumName;
  const cacheKey = `${normalizeArtistKey(artistName)}::${normalizeMatchKey(baseTitle)}`;
  if (mbAlbumCache.has(cacheKey)) {
    return Promise.resolve(mbAlbumCache.get(cacheKey) ?? null);
  }
  const job = mbQueueTail.then(async () => {
    if (mbAlbumCache.has(cacheKey)) return mbAlbumCache.get(cacheKey) ?? null;
    const waitMs = Math.max(0, 1150 - (Date.now() - lastMbCallAt));
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    lastMbCallAt = Date.now();
    try {
      const q = artistName
        ? `releasegroup:"${baseTitle.replace(/"/g, '')}" AND artist:"${artistName.replace(/"/g, '')}"`
        : `releasegroup:"${baseTitle.replace(/"/g, '')}"`;
      const resp = await fetch(
        `https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(q)}&fmt=json&limit=5`,
        {
          headers: { 'User-Agent': MB_USER_AGENT },
          signal: AbortSignal.timeout(1800),
        },
      );
      if (!resp.ok) {
        return null;
      }
      const json = (await resp.json()) as {
        'release-groups'?: Array<{
          title?: string;
          'first-release-date'?: string;
          'artist-credit'?: Array<{ name?: string }>;
        }>;
      };
      const groups = json['release-groups'] ?? [];
      const targetKey = normalizeMatchKey(baseTitle);
      const matched = groups.filter((g) => {
        const gKey = normalizeMatchKey(stripEditionTags(g.title || ''));
        const artOk =
          !artistName ||
          (g['artist-credit'] ?? []).some((ac) => ac.name && artistNamesMatch(ac.name, artistName));
        return artOk && (gKey === targetKey || gKey.includes(targetKey) || targetKey.includes(gKey));
      });
      const years = (matched.length > 0 ? matched : groups.slice(0, 1))
        .map((g) => parseValidYear(g['first-release-date']))
        .filter((y): y is number => typeof y === 'number');
      const best = years.length > 0 ? Math.min(...years) : null;
      mbAlbumCache.set(cacheKey, best);
      return best;
    } catch {
      return null;
    }
  });
  mbQueueTail = job.catch(() => null);
  return job;
}

function indexItunesRowsByAlbum(rows: ItunesAlbumRow[]): {
  exact: Map<string, ItunesAlbumRow[]>;
  base: Map<string, ItunesAlbumRow[]>;
} {
  const exact = new Map<string, ItunesAlbumRow[]>();
  const base = new Map<string, ItunesAlbumRow[]>();
  for (const row of rows) {
    if (!row.collectionName) continue;
    const ek = normalizeMatchKey(row.collectionName);
    const bk = normalizeMatchKey(stripEditionTags(row.collectionName));
    if (ek) {
      const list = exact.get(ek) ?? [];
      list.push(row);
      exact.set(ek, list);
    }
    if (bk) {
      const list = base.get(bk) ?? [];
      list.push(row);
      base.set(bk, list);
    }
  }
  return { exact, base };
}

function pickVerifiedAlbumInfo(params: {
  title: string;
  recordType?: string;
  dzReleaseDate?: string | null;
  dzLabel?: string | null;
  dzGenres?: string[];
  itRows: ItunesAlbumRow[];
  mbYear?: number | null;
}): VerifiedAlbumMetadata {
  const { title, recordType, dzReleaseDate, dzLabel, dzGenres, itRows, mbYear } = params;
  const dzYear = parseValidYear(dzReleaseDate);
  const compilation = isCompilationTitle(title, recordType);
  const reissueTitle = isReissueEditionTitle(title);

  // Pick matching iTunes rows: for reissues/remasters/studio albums, consider base-title matches
  // so we recover original release year (e.g. "Queen II" 1974 for "Queen II (Collector's Edition)")
  const exactKey = normalizeMatchKey(title);
  const baseKey = normalizeMatchKey(stripEditionTags(title));
  const exactRows = itRows.filter((r) => normalizeMatchKey(r.collectionName || '') === exactKey);
  const baseRows = itRows.filter(
    (r) => normalizeMatchKey(stripEditionTags(r.collectionName || '')) === baseKey,
  );
  const candidates = baseRows.length > 0 ? baseRows : exactRows;

  // Pick earliest valid releaseDate among matching iTunes editions
  let earliestItRow: ItunesAlbumRow | undefined;
  let earliestItYear: number | undefined;
  for (const r of candidates) {
    const ry = parseValidYear(r.releaseDate);
    if (!ry) continue;
    if (!earliestItYear || ry < earliestItYear) {
      earliestItYear = ry;
      earliestItRow = r;
    }
  }

  const exactItRow = exactRows[0] ?? earliestItRow;
  const earliestItCopyrightYear = extractCopyrightYear(earliestItRow?.copyright);
  const exactItCopyrightYear = extractCopyrightYear(exactItRow?.copyright);
  const itCopyrightYear = earliestItCopyrightYear ?? exactItCopyrightYear;
  const mbValid = mbYear && mbYear >= 1930 && mbYear <= CURRENT_MAX_YEAR ? mbYear : undefined;

  let verifiedYear: number | undefined;
  let verifiedDate: string | undefined;

  if (mbValid && (mbValid === earliestItYear || mbValid === dzYear || mbValid === itCopyrightYear)) {
    verifiedYear = mbValid;
  } else if (
    earliestItYear &&
    earliestItCopyrightYear &&
    earliestItYear === earliestItCopyrightYear &&
    !compilation
  ) {
    verifiedYear = earliestItYear;
  } else if (reissueTitle && earliestItYear && (!dzYear || earliestItYear < dzYear)) {
    verifiedYear = earliestItYear;
  } else if (dzYear && exactItCopyrightYear && dzYear === exactItCopyrightYear && !reissueTitle) {
    // Handles compilations like "Esencial Estopa" (2016) or "Canciones sin voz" (2004)
    verifiedYear = dzYear;
  } else if (compilation && dzYear && earliestItYear && earliestItYear < dzYear - 2) {
    verifiedYear = mbValid ?? itCopyrightYear ?? dzYear;
  } else if (
    earliestItYear &&
    (!dzYear ||
      (dzYear >= 2005 && earliestItYear < dzYear) ||
      (dzYear === 1992 && earliestItYear > dzYear))
  ) {
    verifiedYear = mbValid ?? earliestItYear;
  } else if (mbValid) {
    verifiedYear = mbValid;
  } else {
    verifiedYear = earliestItYear ?? dzYear ?? itCopyrightYear;
  }

  // Pick cleanest full YYYY-MM-DD date matching verifiedYear
  if (verifiedYear) {
    const matchingItDateRow = candidates.find(
      (r) => parseValidYear(r.releaseDate) === verifiedYear && r.releaseDate,
    );
    if (matchingItDateRow?.releaseDate) {
      verifiedDate = matchingItDateRow.releaseDate.slice(0, 10);
    } else if (dzReleaseDate && parseValidYear(dzReleaseDate) === verifiedYear) {
      verifiedDate = dzReleaseDate.slice(0, 10);
    } else {
      verifiedDate = `${verifiedYear}-01-01`;
    }
  }

  const editionYear =
    extractCopyrightYear(exactItRow?.copyright) ??
    parseValidYear(exactItRow?.releaseDate) ??
    dzYear;
  const reissueYear =
    reissueTitle && verifiedYear && editionYear && editionYear > verifiedYear + 1
      ? editionYear
      : undefined;

  const genresSet = new Set<string>();
  for (const g of dzGenres ?? []) {
    if (g && g !== 'Catálogo' && g !== 'Música') genresSet.add(g);
  }
  const itGenre = exactItRow?.primaryGenreName || earliestItRow?.primaryGenreName;
  if (itGenre && itGenre !== 'Music' && itGenre !== 'Música') {
    genresSet.add(itGenre);
  }

  const label = dzLabel?.trim() || undefined;
  const copyright = (exactItRow?.copyright || earliestItRow?.copyright)?.trim() || undefined;

  return {
    year: verifiedYear,
    releaseDate: verifiedDate,
    reissueYear,
    label,
    genres: Array.from(genresSet).slice(0, 3),
    copyright,
  };
}

function normalizeDeezerTrack(
  item: {
    id?: number;
    title?: string;
    duration?: number;
    preview?: string;
    explicit_lyrics?: boolean;
    rank?: number;
    artist?: { id?: number; name?: string; picture_big?: string; picture_medium?: string };
    album?: { id?: number; title?: string; cover_big?: string; cover_medium?: string };
  },
  fallbackAlbum?: { id?: string; title?: string; coverUrl?: string },
): NormalizedTrack | null {
  if (!item.title || !item.id) return null;
  const artistName = item.artist?.name || 'Artista';
  const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${artistName}`);
  const cover =
    item.album?.cover_big ||
    item.album?.cover_medium ||
    fallbackAlbum?.coverUrl ||
    item.artist?.picture_big ||
    '/src/assets/images/cover_urban_pulse_1797270673507.jpg';

  const resolvedAlbumId = item.album?.id ? String(item.album.id) : fallbackAlbum?.id;
  const track: NormalizedTrack & { plays?: number; explicit?: boolean; source?: 'spotify' } = {
    id: `dz_tr_${item.id}`,
    title: item.title.slice(0, 200),
    artist: artistName.slice(0, 200),
    album: (item.album?.title || fallbackAlbum?.title || 'Sencillo').slice(0, 200),
    durationMs: Math.min(3600000, Math.max(1000, (item.duration || 190) * 1000)),
    coverUrl: cover.slice(0, 500),
    genre: 'Catálogo',
    source: 'spotify',
    bpm,
    keyIndex,
  };
  if (resolvedAlbumId) track.albumId = resolvedAlbumId;
  if (item.preview) track.previewUrl = item.preview.slice(0, 800);
  if (item.explicit_lyrics) track.explicit = true;
  if (typeof item.rank === 'number') track.plays = item.rank * 35;
  return track;
}

async function resolveShortSpotifyUrl(input: string): Promise<string> {
  const shortMatches = Array.from(
    input.matchAll(/https?:\/\/(?:spotify\.link|spoti\.fi|spotify\.app\.link)\/[a-zA-Z0-9_-]+/g),
  );
  if (shortMatches.length === 0) return input;

  let expanded = input;
  for (const m of shortMatches.slice(0, 5)) {
    try {
      const resp = await fetch(m[0], {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' },
      });
      if (resp.url && resp.url.includes('open.spotify.com/')) {
        expanded += `\n${resp.url}`;
      }
    } catch {
      // Ignore unreachable shortlinks
    }
  }
  return expanded;
}

// Direct public Spotify playlist / user profile importer (no OAuth or Developer keys required)
app.post('/api/import/spotify', async (req, res) => {
  const rawInput = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
  if (!rawInput || rawInput.length > 4000) {
    res.status(400).json({ error: 'Pega un enlace de playlist o un usuario público de Spotify.' });
    return;
  }

  const expandedInput = await resolveShortSpotifyUrl(rawInput);

  // Extract all playlist IDs pasted (supports pasting multiple links at once!)
  const playlistIds = new Set<string>();
  for (const match of expandedInput.matchAll(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?playlist\/([a-zA-Z0-9]{10,40})|spotify:playlist:([a-zA-Z0-9]{10,40})/g,
  )) {
    const id = match[1] || match[2];
    if (id) playlistIds.add(id);
  }

  // Or extract user profile if no direct playlist links were pasted
  let username: string | null = null;
  if (playlistIds.size === 0) {
    const userUrlMatch = expandedInput.match(/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?user\/([a-zA-Z0-9._-]{1,120})/);
    const userUriMatch = expandedInput.match(/^spotify:user:([a-zA-Z0-9._-]{1,120})$/);
    if (userUrlMatch?.[1]) username = userUrlMatch[1];
    else if (userUriMatch?.[1]) username = userUriMatch[1];
    else if (/^[a-zA-Z0-9._-]{1,120}$/.test(rawInput)) username = rawInput;
  }

  if (playlistIds.size === 0 && username) {
    const discoveredIds = await fetchPublicProfilePlaylists(username);
    for (const id of discoveredIds) playlistIds.add(id);
  }

  if (playlistIds.size === 0) {
    res.status(400).json({
      error: username
        ? `No se encontraron listas públicas visibles en el perfil "${username}". Abre la lista en Spotify, pulsa Compartir → Copiar enlace de la lista y pégalo aquí.`
        : 'No se detectó un enlace de playlist válido de Spotify (por ejemplo: https://open.spotify.com/playlist/...).',
    });
    return;
  }

  try {
    const importedPlaylists: NormalizedPlaylist[] = [];
    for (const id of Array.from(playlistIds).slice(0, 10)) {
      const pl = await fetchPublicEmbedPlaylist(id);
      if (pl) importedPlaylists.push(pl);
    }

    if (importedPlaylists.length === 0) {
      res.status(404).json({
        error: 'No se pudo leer esa lista. Comprueba que la lista de Spotify sea pública.',
      });
      return;
    }

    res.json({ playlists: importedPlaylists });
  } catch (err) {
    console.error('Spotify direct import error:', err);
    res.status(500).json({
      error: 'Ocurrió un error al leer la lista de Spotify. Inténtalo de nuevo.',
    });
  }
});

function scoreArtistRelevance(artistName: string, query: string, fans: number): number {
  const na = normalizeMatchKey(artistName);
  const nq = normalizeMatchKey(query);
  if (!na || !nq) return 0;

  let tier = 0;
  if (na === nq) {
    tier = 50000;
  } else if (artistNamesMatch(artistName, query)) {
    tier = 40000;
  } else if (na.startsWith(`${nq} `) || na.startsWith(nq)) {
    tier = 30000;
  } else {
    const words = na.split(' ');
    const qWords = nq.split(' ');
    if (qWords.every((w) => words.includes(w))) {
      tier = 22000;
    } else if (na.includes(nq)) {
      tier = 12000;
    }
  }

  return tier + Math.round(Math.log10(Math.max(10, fans)) * 1000);
}

// Live Music Catalog Search (Deezer public API + iTunes ES + Wikidata/Spotify fallback with response caching)
app.get('/api/search', async (req, res) => {
  const q = typeof req.query['q'] === 'string' ? req.query['q'].trim().slice(0, 180) : '';
  if (!q) {
    res.json({ tracks: [], artists: [], albums: [], playlists: [] });
    return;
  }

  // 0. Direct Spotify Link / Short Link / URI in Search bar
  const qForLink = /spotify\.link|spoti\.fi|open\.spotify\.com|spotify:/i.test(q)
    ? await resolveShortSpotifyUrl(q)
    : q;
  const spArtistMatch = qForLink.match(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?artist\/([a-zA-Z0-9]{10,40})|spotify:artist:([a-zA-Z0-9]{10,40})/,
  );
  const explicitSpArtistId = spArtistMatch?.[1] || spArtistMatch?.[2];
  if (explicitSpArtistId) {
    const spData = await fetchSpotifyEmbedArtist(explicitSpArtistId);
    if (spData) {
      res.json({
        tracks: spData.tracks,
        artists: [spData.artist],
        albums: [],
        playlists: [],
      });
      return;
    }
  }

  const spAlbumMatch = qForLink.match(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?album\/([a-zA-Z0-9]{10,40})|spotify:album:([a-zA-Z0-9]{10,40})/,
  );
  const explicitSpAlbumId = spAlbumMatch?.[1] || spAlbumMatch?.[2];
  if (explicitSpAlbumId) {
    const spAl = await fetchSpotifyEmbedAlbum(explicitSpAlbumId);
    if (spAl) {
      res.json({
        tracks: spAl.tracks,
        artists: [],
        albums: [spAl.album],
        playlists: [],
      });
      return;
    }
  }

  const spTrackMatch = qForLink.match(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/([a-zA-Z0-9]{10,40})|spotify:track:([a-zA-Z0-9]{10,40})/,
  );
  const explicitSpTrackId = spTrackMatch?.[1] || spTrackMatch?.[2];
  if (explicitSpTrackId) {
    const spTr = await fetchSpotifyEmbedTrack(explicitSpTrackId);
    if (spTr) {
      res.json({
        tracks: [spTr],
        artists: [],
        albums: [],
        playlists: [],
      });
      return;
    }
  }

  const cacheKey = normalizeMatchKey(q) || q.toLowerCase();
  const cachedSearch = searchCache.get(cacheKey);
  if (cachedSearch && Date.now() - cachedSearch.ts < 15 * 60 * 1000) {
    res.json(cachedSearch.data);
    return;
  }

  try {
    const encoded = encodeURIComponent(q);
    const qNoArticle = q.replace(/^(el|la|los|las|the)\s+/i, '').trim();
    const hasLeadingArticle = Boolean(qNoArticle && qNoArticle.toLowerCase() !== q.toLowerCase());

    const [trackJson, artistJson, albumJson, playlistJson, itArtistJson] = await Promise.all([
      fetchDeezerJson<{ data?: Array<Parameters<typeof normalizeDeezerTrack>[0]> }>(
        `https://api.deezer.com/search/track?q=${encoded}&limit=20`,
      ),
      fetchDeezerJson<{
        data?: Array<{
          id?: number;
          name?: string;
          picture_big?: string;
          picture_medium?: string;
          nb_fan?: number;
        }>;
      }>(`https://api.deezer.com/search/artist?q=${encoded}&limit=25`),
      fetchDeezerJson<{
        data?: Array<{
          id?: number;
          title?: string;
          cover_big?: string;
          cover_medium?: string;
          record_type?: string;
          nb_tracks?: number;
          artist?: { name?: string };
        }>;
      }>(`https://api.deezer.com/search/album?q=${encoded}&limit=10`),
      fetchDeezerJson<{
        data?: Array<{
          id?: number;
          title?: string;
          nb_tracks?: number;
          picture_big?: string;
          picture_medium?: string;
          user?: { name?: string };
        }>;
      }>(`https://api.deezer.com/search/playlist?q=${encoded}&limit=8`),
      fetchItunesJson<{
        results?: Array<{ artistId?: number; artistName?: string; primaryGenreName?: string }>;
      }>(
        `https://itunes.apple.com/search?term=${encoded}&media=music&entity=musicArtist&country=ES&limit=12`,
      ),
    ]);

    const tracks: NormalizedTrack[] = [];
    const albums: SearchAlbumResult[] = [];
    const playlists: SearchPlaylistResult[] = [];
    const rawArtistsById = new Map<
      string,
      SearchArtistResult & { score: number; source: 'dz' | 'it' | 'sp' | 'yt'; exactFans?: boolean }
    >();

    const effectiveMatchQuery = hasLeadingArticle ? qNoArticle : q;

    const upsertArtistCandidate = (
      id: string,
      name: string,
      coverUrl: string,
      fans: number,
      source: 'dz' | 'it' | 'sp' | 'yt',
      exactFans = false,
      genre?: string,
    ) => {
      if (!id || !name) return;
      const prev = rawArtistsById.get(id);
      const resolvedFans =
        exactFans || !prev?.exactFans
          ? exactFans
            ? fans
            : Math.max(fans, prev?.monthlyListeners || 0)
          : prev.monthlyListeners;
      const score = Math.max(
        scoreArtistRelevance(name, q, resolvedFans),
        hasLeadingArticle ? scoreArtistRelevance(name, qNoArticle, resolvedFans) : 0,
      );
      rawArtistsById.set(id, {
        id,
        name,
        coverUrl: coverUrl || prev?.coverUrl || '',
        monthlyListeners: resolvedFans,
        score,
        source,
        exactFans: Boolean(exactFans || prev?.exactFans),
        genre: genre || prev?.genre,
      });
    };

    for (const item of trackJson?.data ?? []) {
      const norm = normalizeDeezerTrack(item);
      if (norm) tracks.push(norm);
      if (item.artist?.id && item.artist?.name) {
        const na = normalizeMatchKey(item.artist.name);
        const nq = normalizeMatchKey(effectiveMatchQuery);
        if (na === nq || artistNamesMatch(item.artist.name, effectiveMatchQuery) || na.includes(nq)) {
          upsertArtistCandidate(
            String(item.artist.id),
            item.artist.name,
            item.artist.picture_big || item.artist.picture_medium || '',
            25000,
            'dz',
            false,
          );
        }
      }
    }

    for (const a of artistJson?.data ?? []) {
      if (!a.id || !a.name) continue;
      upsertArtistCandidate(
        String(a.id),
        a.name,
        a.picture_big || a.picture_medium || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
        a.nb_fan || 0,
        'dz',
        true,
      );
    }

    // Leading article fallback ("los everglades" -> "everglades")
    const normQuery = normalizeMatchKey(effectiveMatchQuery);
    if (hasLeadingArticle && rawArtistsById.size < 3) {
      const encNoArt = encodeURIComponent(qNoArticle);
      const [dzNoArt, itNoArt] = await Promise.all([
        fetchDeezerJson<{
          data?: Array<{
            id?: number;
            name?: string;
            picture_big?: string;
            picture_medium?: string;
            nb_fan?: number;
          }>;
        }>(`https://api.deezer.com/search/artist?q=${encNoArt}&limit=15`, 2500),
        fetchItunesJson<{
          results?: Array<{ artistId?: number; artistName?: string; primaryGenreName?: string }>;
        }>(
          `https://itunes.apple.com/search?term=${encNoArt}&media=music&entity=musicArtist&country=ES&limit=10`,
          2500,
        ),
      ]);
      for (const a of dzNoArt?.data ?? []) {
        if (!a.id || !a.name) continue;
        upsertArtistCandidate(
          String(a.id),
          a.name,
          a.picture_big || a.picture_medium || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
          a.nb_fan || 0,
          'dz',
          true,
        );
      }
      if (itArtistJson?.results && itNoArt?.results) {
        itArtistJson.results.push(...itNoArt.results);
      }
    }

    // Check Wikidata alias if no high-fan exact match yet (e.g. "La M.O.D.A." -> "La Maravillosa Orquesta del Alcohol")
    const hasStrongExactDz = Array.from(rawArtistsById.values()).some(
      (a) =>
        a.source === 'dz' &&
        (normalizeMatchKey(a.name) === normQuery || artistNamesMatch(a.name, effectiveMatchQuery)) &&
        a.monthlyListeners >= 5000,
    );
    if (!hasStrongExactDz) {
      const aliasLabel = await resolveWikidataArtistAlias(q);
      if (aliasLabel) {
        const aj = await fetchDeezerJson<{
          data?: Array<{
            id?: number;
            name?: string;
            picture_big?: string;
            picture_medium?: string;
            nb_fan?: number;
          }>;
        }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(aliasLabel)}&limit=5`, 2500);
        for (const a of aj?.data ?? []) {
          if (!a.id || !a.name) continue;
          const boostScore = artistNamesMatch(a.name, aliasLabel)
            ? 46000 + Math.round(Math.log10(Math.max(10, a.nb_fan || 1000)) * 1000)
            : scoreArtistRelevance(a.name, q, a.nb_fan || 0);
          rawArtistsById.set(String(a.id), {
            id: String(a.id),
            name: a.name,
            coverUrl:
              a.picture_big ||
              a.picture_medium ||
              '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
            monthlyListeners: a.nb_fan || 5000,
            score: boostScore,
            source: 'dz',
            exactFans: true,
          });
        }
      }
    }

    // Merge distinct artists from iTunes (preserve homonyms with different genres/catalogs!)
    const seenItIds = new Set<number>();
    const countByArtistName = new Map<string, number>();
    for (const a of rawArtistsById.values()) {
      const k = normalizeArtistKey(a.name);
      if (a.monthlyListeners >= 2000 && a.exactFans) {
        countByArtistName.set(k, (countByArtistName.get(k) || 0) + 1);
      }
    }
    const itArtistsToHydrate: Array<{ artistId: number; artistName: string; genre?: string }> = [];
    for (const ia of itArtistJson?.results ?? []) {
      if (!ia.artistId || !ia.artistName || seenItIds.has(ia.artistId)) continue;
      seenItIds.add(ia.artistId);
      const k = normalizeArtistKey(ia.artistName);
      if (!k) continue;
      const existingSameName = countByArtistName.get(k) || 0;
      if (existingSameName >= 3) continue;
      const na = normalizeMatchKey(ia.artistName);
      if (
        na === normQuery ||
        artistNamesMatch(ia.artistName, effectiveMatchQuery) ||
        na.startsWith(normQuery) ||
        rawArtistsById.size < 6
      ) {
        countByArtistName.set(k, existingSameName + 1);
        itArtistsToHydrate.push({
          artistId: ia.artistId,
          artistName: ia.artistName,
          genre: ia.primaryGenreName && ia.primaryGenreName !== 'Music' ? ia.primaryGenreName : undefined,
        });
      }
      if (itArtistsToHydrate.length >= 5) break;
    }

    if (itArtistsToHydrate.length > 0) {
      await Promise.all(
        itArtistsToHydrate.map(async (ia) => {
          let cover = '/src/assets/images/cover_midnight_synth_1797270672135.jpg';
          const lj = await fetchItunesJson<{
            results?: Array<{ wrapperType?: string; artworkUrl100?: string }>;
          }>(
            `https://itunes.apple.com/lookup?id=${ia.artistId}&entity=album&country=ES&limit=1`,
            1800,
          );
          const col = (lj?.results ?? []).find(
            (r) => r.wrapperType === 'collection' && r.artworkUrl100,
          );
          if (col?.artworkUrl100) {
            cover = col.artworkUrl100.replace('100x100bb', '500x500bb');
          }
          // Give distinct homonyms with real artwork clean relevance without erasing Deezer entries
          upsertArtistCandidate(
            `it_ar_${ia.artistId}`,
            ia.artistName,
            cover,
            ia.genre ? 600 : 400,
            'it',
            false,
            ia.genre,
          );
        }),
      );
    }

    // Multi-source discovery for Spotify-only / indie / band-channel / homonym artists
    const discoveredYtBandIds: string[] = [];
    let ytmCatalog: {
      artists: SearchArtistResult[];
      tracks: NormalizedTrack[];
      albums: SearchAlbumResult[];
    } = { artists: [], tracks: [], albums: [] };

    if (q.length >= 3) {
      const needExpandedDiscovery = !hasStrongExactDz || rawArtistsById.size < 4;
      const [ytmRes, ytChannels, itUsArtists, spOfficialArtists, wd] = await Promise.all([
        searchYouTubeMusicCatalog(q),
        needExpandedDiscovery ? searchYouTubeChannelsForMusic(q) : Promise.resolve([]),
        needExpandedDiscovery
          ? fetchItunesJson<{
              results?: Array<{ artistId?: number; artistName?: string; primaryGenreName?: string }>;
            }>(
              `https://itunes.apple.com/search?term=${encoded}&media=music&entity=musicArtist&country=US&limit=8`,
              2400,
            )
          : Promise.resolve(null),
        needExpandedDiscovery ? searchSpotifyOfficial(q) : Promise.resolve([]),
        needExpandedDiscovery
          ? getWikidataEntityForArtist(effectiveMatchQuery)
          : Promise.resolve({} as Awaited<ReturnType<typeof getWikidataEntityForArtist>>),
      ]);

      ytmCatalog = ytmRes;
      for (const ya of ytmRes.artists) {
        upsertArtistCandidate(
          ya.id,
          ya.name,
          ya.coverUrl || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
          ya.monthlyListeners,
          'yt',
          false,
          'YouTube Music',
        );
      }
      for (const yc of ytChannels) {
        upsertArtistCandidate(
          yc.id,
          yc.name,
          yc.coverUrl || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
          yc.monthlyListeners,
          'yt',
          false,
          yc.genre || 'Banda / Música',
        );
        if (yc.boost) {
          const curr = rawArtistsById.get(yc.id);
          if (curr) curr.score += yc.boost;
        }
        discoveredYtBandIds.push(yc.id);
      }
      for (const ia of itUsArtists?.results ?? []) {
        if (!ia.artistId || !ia.artistName) continue;
        const idKey = `it_ar_${ia.artistId}`;
        if (!rawArtistsById.has(idKey) && artistNamesMatch(ia.artistName, effectiveMatchQuery)) {
          upsertArtistCandidate(
            idKey,
            ia.artistName,
            '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
            1200,
            'it',
            false,
            ia.primaryGenreName && ia.primaryGenreName !== 'Music' ? ia.primaryGenreName : 'Catálogo',
          );
        }
      }
      for (const sa of spOfficialArtists) {
        upsertArtistCandidate(
          sa.id,
          sa.name,
          sa.coverUrl,
          sa.monthlyListeners,
          'sp',
          true,
          sa.genre || 'Spotify',
        );
      }

      if (needExpandedDiscovery) {
        const spId =
          wd.spotifyArtistId ||
          (spOfficialArtists.length === 0
            ? await findSpotifyArtistIdViaMusicBrainz(effectiveMatchQuery)
            : null);
        if (spId) {
          const spData = await fetchSpotifyEmbedArtist(spId);
          if (spData) {
            upsertArtistCandidate(
              spData.artist.id,
              spData.artist.name,
              spData.artist.coverUrl,
              spData.artist.monthlyListeners,
              'sp',
              false,
              'Spotify',
            );
            tracks.push(...spData.tracks);
          }
        }
      }
    }

    // Only drop empty 0-fan Deezer ghost entries when a major (>5000 exact fans) Deezer artist shares the exact name
    const majorDzFansByName = new Map<string, number>();
    for (const a of rawArtistsById.values()) {
      if (a.source === 'dz' && a.exactFans) {
        const k = normalizeMatchKey(a.name);
        const curr = majorDzFansByName.get(k) ?? 0;
        if (a.monthlyListeners > curr) majorDzFansByName.set(k, a.monthlyListeners);
      }
    }

    const artists: SearchArtistResult[] = Array.from(rawArtistsById.values())
      .filter((a) => {
        if (a.source === 'dz' && a.exactFans && a.monthlyListeners === 0) {
          const major = majorDzFansByName.get(normalizeMatchKey(a.name)) ?? 0;
          if (major >= 5000) return false;
        }
        return true;
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map((a) => ({
        id: a.id,
        name: a.name,
        coverUrl: a.coverUrl || '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
        monthlyListeners: a.monthlyListeners > 0 ? a.monthlyListeners : 15000,
        ...(a.genre ? { genre: a.genre } : {}),
      }));

    // Classify search albums directly from Deezer response (no 20-request per-album spam!)
    const seenAlbumKeys = new Set<string>();
    const pushSearchAlbum = (al: SearchAlbumResult) => {
      const k = `${normalizeMatchKey(al.name)}::${normalizeArtistKey(al.artist)}`;
      if (!al.name || seenAlbumKeys.has(k)) return;
      seenAlbumKeys.add(k);
      albums.push(al);
    };

    for (const al of albumJson?.data ?? []) {
      if (!al.id || !al.title) continue;
      const alId = String(al.id);
      const alArtist = al.artist?.name || 'Varios artistas';
      const cached = verifiedAlbumCache.get(`dz_${alId}`);
      const rType =
        cached?.data.recordType ||
        classifyReleaseType({
          title: al.title,
          artistName: alArtist,
          dzRecordType: al.record_type,
          dzTrackCount: al.nb_tracks,
        });
      pushSearchAlbum({
        id: alId,
        name: al.title,
        artist: alArtist,
        coverUrl:
          al.cover_big ||
          al.cover_medium ||
          '/src/assets/images/cover_solar_chill_1797270672355.jpg',
        year: cached?.data.year,
        reissueYear: cached?.data.reissueYear,
        recordType: rType,
        releaseDate: cached?.data.releaseDate,
      });
    }
    for (const yAl of ytmCatalog.albums) {
      pushSearchAlbum(yAl);
    }

    for (const pl of playlistJson?.data ?? []) {
      if (!pl.id || !pl.title) continue;
      playlists.push({
        id: `dz_pl_${pl.id}`,
        name: pl.title,
        owner: pl.user?.name || 'Comunidad',
        coverUrl:
          pl.picture_big ||
          pl.picture_medium ||
          '/src/assets/images/cover_latin_groove_1797270671409.jpg',
        trackCount: pl.nb_tracks || 0,
      });
    }

    const scoreSearchTrackRelevance = (tr: NormalizedTrack): number => {
      const nt = normalizeMatchKey(tr.title);
      const na = normalizeMatchKey(tr.artist);
      const nqFull = normalizeMatchKey(q);
      const nqCore = normalizeMatchKey(effectiveMatchQuery);
      let s = 0;
      if (na === nqFull || artistNamesMatch(tr.artist, q)) {
        s += 75000;
      } else if (artistNamesMatch(tr.artist, effectiveMatchQuery) || (nqCore && na === nqCore)) {
        s += 58000;
      } else if (nqFull && na.includes(nqFull)) {
        s += 36000;
      } else if (nqCore && na.includes(nqCore)) {
        s += 28000;
      }
      if (nt === nqFull) {
        s += 45000;
      } else if (nqCore && nt === nqCore) {
        s += hasLeadingArticle ? 28000 : 42000;
      } else if (nqCore && nt.includes(nqCore)) {
        s += 18000;
      }
      const coreWords = nqCore.split(' ').filter((w) => w.length >= 3);
      if (coreWords.length > 0) {
        const hits = coreWords.filter((w) => nt.includes(w) || na.includes(w)).length;
        if (hits === coreWords.length) s += 15000;
        else s += hits * 4000;
      }
      return s;
    };

    const relevantDzTrackCount = tracks.filter((t) => artistNamesMatch(t.artist, q) || scoreSearchTrackRelevance(t) >= 40000).length;

    // Fallback to iTunes Search API (ES + US) when Deezer has few or unrelated tracks
    if (tracks.length === 0 || relevantDzTrackCount < 3) {
      const [itEs, itUs] = await Promise.all([
        fetchItunesJson<{
          results?: Array<{
            trackId?: number;
            trackName?: string;
            artistName?: string;
            collectionId?: number;
            collectionName?: string;
            trackTimeMillis?: number;
            artworkUrl100?: string;
            previewUrl?: string;
            primaryGenreName?: string;
            trackExplicitness?: string;
          }>;
        }>(`https://itunes.apple.com/search?term=${encoded}&media=music&entity=song&country=ES&limit=18`),
        fetchItunesJson<{
          results?: Array<{
            trackId?: number;
            trackName?: string;
            artistName?: string;
            collectionId?: number;
            collectionName?: string;
            trackTimeMillis?: number;
            artworkUrl100?: string;
            previewUrl?: string;
            primaryGenreName?: string;
            trackExplicitness?: string;
          }>;
        }>(`https://itunes.apple.com/search?term=${encoded}&media=music&entity=song&country=US&limit=18`),
      ]);
      for (const item of [...(itEs?.results ?? []), ...(itUs?.results ?? [])]) {
        if (!item.trackId || !item.trackName) continue;
        const artist = item.artistName || 'Artista';
        const { bpm, keyIndex } = deterministicAudioSeed(`${item.trackName}:${artist}`);
        const cover = item.artworkUrl100
          ? item.artworkUrl100.replace('100x100bb', '500x500bb')
          : '/src/assets/images/cover_urban_pulse_1797270673507.jpg';
        const track: NormalizedTrack & { explicit?: boolean } = {
          id: `it_tr_${item.trackId}`,
          title: item.trackName.slice(0, 200),
          artist: artist.slice(0, 200),
          album: (item.collectionName || 'Sencillo').slice(0, 200),
          durationMs: Math.min(3600000, Math.max(1000, item.trackTimeMillis || 195000)),
          coverUrl: cover,
          genre: item.primaryGenreName || 'Pop',
          source: 'spotify',
          bpm,
          keyIndex,
        };
        if (item.collectionId) track.albumId = `it_al_${item.collectionId}`;
        if (item.previewUrl) track.previewUrl = item.previewUrl;
        if (item.trackExplicitness === 'explicit') track.explicit = true;
        tracks.push(track);
      }
    }

    // Merge YouTube Music songs when they match the query or supplement sparse catalogs
    for (const ytTr of ytmCatalog.tracks) {
      if (scoreSearchTrackRelevance(ytTr) >= 15000 || tracks.length < 6) {
        tracks.push(ytTr);
      }
    }

    // Hydrate top tracks from matching YouTube/Topic band channel(s) when artist tracks are missing
    const exactArtistTrackCount = tracks.filter(
      (t) => artistNamesMatch(t.artist, q) || artistNamesMatch(t.artist, effectiveMatchQuery),
    ).length;
    if (exactArtistTrackCount < 3) {
      const topYtBandId =
        artists.find(
          (a) =>
            a.id.startsWith('yt_ar_') &&
            (normalizeMatchKey(a.name) === normalizeMatchKey(q) || artistNamesMatch(a.name, q)),
        )?.id ||
        discoveredYtBandIds[0] ||
        artists.find(
          (a) => a.id.startsWith('yt_ar_') && artistNamesMatch(a.name, effectiveMatchQuery),
        )?.id;
      if (topYtBandId) {
        const chCat = await buildYouTubeMusicArtistCatalog(topYtBandId);
        if (chCat?.tracks.length) {
          tracks.push(...chCat.tracks.slice(0, 8));
        }
        if (chCat?.albums.length) {
          for (const chAl of chCat.albums.slice(0, 6)) {
            pushSearchAlbum(chAl);
          }
        }
      }
    }

    // Deduplicate and rank tracks by relevance to query
    const dedupedTracks: NormalizedTrack[] = [];
    const seenTrackIds = new Set<string>();
    const seenTrackMeta = new Set<string>();
    const scoredTracks = tracks
      .map((tr, idx) => ({ tr, idx, score: scoreSearchTrackRelevance(tr) }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx);
    for (const { tr } of scoredTracks) {
      const metaKey = `${normalizeMatchKey(tr.title)}::${normalizeArtistKey(tr.artist)}`;
      if (seenTrackIds.has(tr.id) || (metaKey !== '::' && seenTrackMeta.has(metaKey))) continue;
      seenTrackIds.add(tr.id);
      if (metaKey !== '::') seenTrackMeta.add(metaKey);
      dedupedTracks.push(tr);
      if (dedupedTracks.length >= 25) break;
    }

    const payload = { tracks: dedupedTracks, artists, albums: albums.slice(0, 12), playlists };
    if (dedupedTracks.length > 0 || artists.length > 0 || albums.length > 0) {
      if (searchCache.size > 200) {
        const oldestKey = searchCache.keys().next().value;
        if (oldestKey) searchCache.delete(oldestKey);
      }
      searchCache.set(cacheKey, { ts: Date.now(), data: payload });
    }
    res.json(payload);
  } catch (err) {
    console.error('Search API error:', err);
    res.status(500).json({ error: 'No se pudo completar la búsqueda.' });
  }
});

async function buildItunesArtistCatalog(artistQuery: string, explicitItArtistId?: string) {
  let itArtistId = explicitItArtistId;
  let resolvedArtistName = artistQuery;
  let resolvedCountry: 'ES' | 'US' = 'ES';

  if (!itArtistId) {
    const targetKey = normalizeMatchKey(artistQuery);
    for (const country of ['ES', 'US'] as const) {
      const sj = await fetchItunesJson<{
        results?: Array<{ artistId?: number; artistName?: string }>;
      }>(
        `https://itunes.apple.com/search?term=${encodeURIComponent(artistQuery)}&media=music&entity=musicArtist&country=${country}&limit=8`,
        3200,
      );
      const candidates = sj?.results ?? [];
      const picked =
        candidates.find((c) => c.artistName && normalizeMatchKey(c.artistName) === targetKey) ??
        candidates.find((c) => c.artistName && artistNamesMatch(c.artistName, artistQuery));
      if (picked?.artistId) {
        itArtistId = String(picked.artistId);
        if (picked.artistName) resolvedArtistName = picked.artistName;
        resolvedCountry = country;
        break;
      }
    }
    if (!itArtistId) return null;
  }

  const [sj, aj, mbTypesMap] = await Promise.all([
    fetchItunesJson<{
      results?: Array<{
        wrapperType?: string;
        artistName?: string;
        trackId?: number;
        trackName?: string;
        collectionId?: number;
        collectionName?: string;
        trackTimeMillis?: number;
        artworkUrl100?: string;
        previewUrl?: string;
        primaryGenreName?: string;
        trackExplicitness?: string;
      }>;
    }>(`https://itunes.apple.com/lookup?id=${itArtistId}&entity=song&country=${resolvedCountry}&limit=25`, 4000),
    fetchItunesJson<{ results?: Array<ItunesAlbumRow & { wrapperType?: string }> }>(
      `https://itunes.apple.com/lookup?id=${itArtistId}&entity=album&country=${resolvedCountry}&limit=200`,
      4500,
    ),
    getArtistMbSecondaryTypes(resolvedArtistName),
  ]);

  const tracks: NormalizedTrack[] = [];
  const genreCounts = new Map<string, number>();
  for (const item of sj?.results ?? []) {
    if (item.wrapperType === 'artist' && item.artistName) {
      resolvedArtistName = item.artistName;
    }
    if (item.wrapperType !== 'track' || !item.trackId || !item.trackName) continue;
    if (item.primaryGenreName && item.primaryGenreName !== 'Music') {
      genreCounts.set(item.primaryGenreName, (genreCounts.get(item.primaryGenreName) || 0) + 1);
    }
    const trArtist = item.artistName || resolvedArtistName;
    const { bpm, keyIndex } = deterministicAudioSeed(`${item.trackName}:${trArtist}`);
    const cover = item.artworkUrl100
      ? item.artworkUrl100.replace('100x100bb', '500x500bb')
      : '/src/assets/images/cover_urban_pulse_1797270673507.jpg';
    const track: NormalizedTrack & { explicit?: boolean } = {
      id: `it_tr_${item.trackId}`,
      title: item.trackName.slice(0, 200),
      artist: trArtist.slice(0, 200),
      album: (item.collectionName || 'Sencillo').slice(0, 200),
      durationMs: Math.min(3600000, Math.max(1000, item.trackTimeMillis || 195000)),
      coverUrl: cover,
      genre: item.primaryGenreName || 'Catálogo',
      source: 'spotify',
      bpm,
      keyIndex,
    };
    if (item.collectionId) track.albumId = `it_al_${item.collectionId}`;
    if (item.previewUrl) track.previewUrl = item.previewUrl;
    if (item.trackExplicitness === 'explicit') track.explicit = true;
    tracks.push(track);
  }

  const albumRows: ItunesAlbumRow[] = [];
  for (const r of aj?.results ?? []) {
    if (r.wrapperType === 'collection' && r.collectionName && r.collectionId) {
      albumRows.push(r);
      if (r.primaryGenreName && r.primaryGenreName !== 'Music') {
        genreCounts.set(r.primaryGenreName, (genreCounts.get(r.primaryGenreName) || 0) + 1);
      }
    }
  }

  const itIndex = indexItunesRowsByAlbum(albumRows);
  const albumsMap = new Map<string, SearchAlbumResult>();
  for (const r of albumRows) {
    const idStr = `it_al_${r.collectionId}`;
    const title = r.collectionName!;
    const exactIt = itIndex.exact.get(normalizeMatchKey(title)) ?? [r];
    const baseIt = itIndex.base.get(normalizeMatchKey(stripEditionTags(title))) ?? [];
    const matchedIt = Array.from(new Set([...exactIt, ...baseIt]));
    const mbSec =
      mbTypesMap.get(normalizeMatchKey(title)) ??
      mbTypesMap.get(normalizeMatchKey(stripEditionTags(title))) ??
      [];

    const rType = classifyReleaseType({
      title,
      artistName: resolvedArtistName,
      dzTrackCount: r.trackCount,
      itRows: matchedIt,
      mbSecondaryTypes: mbSec,
    });
    const verified = pickVerifiedAlbumInfo({
      title,
      recordType: rType,
      itRows: matchedIt,
    });
    albumsMap.set(idStr, {
      id: idStr,
      name: title,
      artist: resolvedArtistName,
      coverUrl: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '500x500bb') : '',
      year: verified.year,
      reissueYear: verified.reissueYear,
      recordType: rType,
      releaseDate: verified.releaseDate,
    });
  }

  if (tracks.length === 0 && albumsMap.size === 0) return null;
  const albums = Array.from(albumsMap.values()).sort((a, b) => {
    const da = a.releaseDate || (a.year ? `${a.year}-01-01` : '0000-00-00');
    const db = b.releaseDate || (b.year ? `${b.year}-01-01` : '0000-00-00');
    return db.localeCompare(da);
  });

  const topGenres = Array.from(genreCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([g]) => g)
    .slice(0, 3);
  const bioInfo = await getArtistBioInfo(resolvedArtistName, topGenres);

  return {
    artist: {
      id: `it_ar_${itArtistId}`,
      name: resolvedArtistName,
      coverUrl: albums[0]?.coverUrl || tracks[0]?.coverUrl || '',
      monthlyListeners: 120000,
      bio: bioInfo.bio,
      description: bioInfo.description,
      genres: bioInfo.genres,
      wikiUrl: bioInfo.wikiUrl,
    },
    tracks,
    albums,
  };
}

async function fetchArtistAppearingPlaylists(
  artistName: string,
  dzArtistId?: number,
): Promise<{ playlists: SearchPlaylistResult[]; compilations: SearchAlbumResult[] }> {
  const isSeasonalNoise = (title: string) =>
    /\b(christmas|weihnacht|navidad|no[eë]l|xmas|holiday|feliz navidad)\b/i.test(title);

  type DzPlRow = {
    id?: number;
    title?: string;
    nb_tracks?: number;
    picture_big?: string;
    picture_medium?: string;
    user?: { name?: string };
    creator?: { name?: string };
  };

  const [dzArtistPls, dzSearchPls, itCompSongs] = await Promise.all([
    dzArtistId
      ? fetchDeezerJson<{ data?: DzPlRow[] }>(
          `https://api.deezer.com/artist/${dzArtistId}/playlists?limit=20`,
          3500,
        )
      : Promise.resolve(null),
    !dzArtistId
      ? fetchDeezerJson<{ data?: DzPlRow[] }>(
          `https://api.deezer.com/search/playlist?q=${encodeURIComponent(artistName)}&limit=16`,
          3500,
        )
      : Promise.resolve(null),
    artistName
      ? fetchItunesJson<{
          results?: Array<{
            artistName?: string;
            collectionId?: number;
            collectionName?: string;
            collectionArtistName?: string;
            artworkUrl100?: string;
            releaseDate?: string;
            trackCount?: number;
          }>;
        }>(
          `https://itunes.apple.com/search?term=${encodeURIComponent(
            artistName,
          )}&entity=song&country=es&limit=40`,
          3500,
        )
      : Promise.resolve(null),
  ]);

  let plRows = (dzArtistPls?.data ?? []).filter(
    (p) => Boolean(p.id && p.title && (p.picture_big || p.picture_medium)) && !isSeasonalNoise(p.title || ''),
  );

  if (plRows.length === 0 && dzSearchPls?.data?.length) {
    plRows = dzSearchPls.data.filter(
      (p) =>
        Boolean(p.id && p.title && (p.picture_big || p.picture_medium)) &&
        (p.nb_tracks || 0) >= 5 &&
        !isSeasonalNoise(p.title || ''),
    );
  }

  const seenPl = new Set<string>();
  const playlists: SearchPlaylistResult[] = [];
  for (const p of plRows) {
    if (!p.id || !p.title) continue;
    const plId = `dz_pl_${p.id}`;
    if (seenPl.has(plId)) continue;
    seenPl.add(plId);
    playlists.push({
      id: plId,
      name: p.title,
      owner: p.user?.name || p.creator?.name || 'Comunidad',
      coverUrl: p.picture_big || p.picture_medium || '',
      trackCount: p.nb_tracks || 0,
    });
    if (playlists.length >= 12) break;
  }

  const compMap = new Map<string, SearchAlbumResult>();
  for (const row of itCompSongs?.results ?? []) {
    if (!row.collectionId || !row.collectionName || !row.artistName) continue;
    if (!artistNamesMatch(row.artistName, artistName)) continue;
    const colArtist = row.collectionArtistName || '';
    const isCompilation =
      /various|varios/i.test(colArtist) ||
      (colArtist.length > 0 && !artistNamesMatch(colArtist, artistName)) ||
      /\b(recopil|greatest hits|best of|essentials|antolog|collection|éxitos|hits|banda sonora|soundtrack)\b/i.test(
        row.collectionName,
      );
    if (!isCompilation) continue;
    const colKey = normalizeMatchKey(row.collectionName);
    if (!colKey || compMap.has(colKey)) continue;
    const rel = (row.releaseDate || '').slice(0, 10);
    const yr = rel ? Number(rel.slice(0, 4)) : undefined;
    compMap.set(colKey, {
      id: `it_al_${row.collectionId}`,
      name: row.collectionName,
      artist: colArtist && !/various|varios/i.test(colArtist) ? colArtist : 'Varios artistas',
      coverUrl: row.artworkUrl100 ? row.artworkUrl100.replace('100x100bb', '500x500bb') : '',
      year: yr && !Number.isNaN(yr) ? yr : undefined,
      recordType: 'compile',
      releaseDate: rel || undefined,
    });
    if (compMap.size >= 10) break;
  }

  return { playlists, compilations: Array.from(compMap.values()) };
}

function mergeArtistCompilations(
  albums: SearchAlbumResult[],
  compilations: SearchAlbumResult[],
): SearchAlbumResult[] {
  const seenKeys = new Set(albums.map((a) => normalizeMatchKey(a.name)));
  const merged = [...albums];
  for (const comp of compilations) {
    const k = normalizeMatchKey(comp.name);
    if (!k || seenKeys.has(k)) continue;
    seenKeys.add(k);
    merged.push(comp);
  }
  return merged;
}

// Hydrate any artist's top tracks, bio & complete discography dynamically
app.get('/api/catalog/artist', async (req, res) => {
  const rawId = typeof req.query['id'] === 'string' ? req.query['id'].trim().slice(0, 60) : '';
  const rawName = typeof req.query['name'] === 'string' ? req.query['name'].trim().slice(0, 120) : '';
  if (!rawName && !rawId) {
    res.status(400).json({ error: 'Nombre de artista requerido' });
    return;
  }

  const artistCacheKey = `${rawId}::${normalizeMatchKey(rawName)}`;
  const cachedArtist = artistCatalogCache.get(artistCacheKey);
  if (cachedArtist && Date.now() - cachedArtist.ts < 30 * 60 * 1000) {
    res.json(cachedArtist.data);
    return;
  }

  const primaryName = rawName.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || rawName;

  async function findDeezerArtist(queryName: string, excludeId?: number) {
    const json = await fetchDeezerJson<{
      data?: Array<{
        id?: number;
        name?: string;
        picture_big?: string;
        nb_fan?: number;
      }>;
    }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(queryName)}&limit=20`, 4000);
    const candidates = (json?.data ?? []).filter((c) => c.id && c.id !== excludeId);
    if (candidates.length === 0) return null;

    const targetNorm = normalizeMatchKey(queryName);
    const exactMatches = candidates.filter((c) => normalizeMatchKey(c.name || '') === targetNorm);
    if (exactMatches.length > 0) {
      return exactMatches.sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
    }

    const fuzzyMatches = candidates.filter((c) => c.name && artistNamesMatch(c.name, queryName));
    if (fuzzyMatches.length > 0) {
      return fuzzyMatches.sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
    }

    return null;
  }

  try {
    // 1. Direct Spotify, YouTube Music, or iTunes artist ID if requested
    if (rawId.startsWith('sp_ar_')) {
      const spCatalog = await fetchSpotifyEmbedArtist(rawId.replace(/^sp_ar_/, ''));
      if (spCatalog) {
        const [bioInfo, appearances] = await Promise.all([
          getArtistBioInfo(spCatalog.artist.name, ['Spotify']),
          fetchArtistAppearingPlaylists(spCatalog.artist.name),
        ]);
        const payload = {
          artist: { ...spCatalog.artist, ...bioInfo },
          tracks: spCatalog.tracks,
          albums: mergeArtistCompilations(spCatalog.albums, appearances.compilations),
          playlists: appearances.playlists,
        };
        artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
        res.json(payload);
        return;
      }
    }

    if (rawId.startsWith('yt_ar_')) {
      const ytCatalog = await buildYouTubeMusicArtistCatalog(rawId);
      if (ytCatalog) {
        const appearances = await fetchArtistAppearingPlaylists(
          ytCatalog.artist.name || rawName || primaryName,
        );
        const payload = {
          ...ytCatalog,
          albums: mergeArtistCompilations(ytCatalog.albums, appearances.compilations),
          playlists: appearances.playlists,
        };
        artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
        res.json(payload);
        return;
      }
    }

    if (rawId.startsWith('it_ar_')) {
      const itCatalog = await buildItunesArtistCatalog(rawName || 'Artista', rawId.replace(/^it_ar_/, ''));
      if (itCatalog) {
        const appearances = await fetchArtistAppearingPlaylists(itCatalog.artist.name);
        const payload = {
          ...itCatalog,
          albums: mergeArtistCompilations(itCatalog.albums, appearances.compilations),
          playlists: appearances.playlists,
        };
        artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
        res.json(payload);
        return;
      }
    }

    type DzArtist = { id?: number; name?: string; picture_big?: string; nb_fan?: number };
    let artist: DzArtist | null = null;

    if (/^\d+$/.test(rawId)) {
      const dj = await fetchDeezerJson<DzArtist>(`https://api.deezer.com/artist/${rawId}`, 3500);
      if (dj?.id) artist = dj;
    }

    if (!artist?.id && rawName) {
      artist = await findDeezerArtist(rawName);
      if (!artist?.id) {
        const aliasLabel = await resolveWikidataArtistAlias(rawName);
        if (aliasLabel) artist = await findDeezerArtist(aliasLabel);
      }
      if (!artist?.id && primaryName.toLowerCase() !== rawName.toLowerCase()) {
        artist = await findDeezerArtist(primaryName);
      }
    }

    const hydrateDeezerArtist = async (dzArtist: DzArtist) => {
      const resolvedArtistName = dzArtist.name || rawName || 'Artista';
      const [topJson, page1Json, page2Json, itunesArtistRows, mbTypesMap] = await Promise.all([
        fetchDeezerJson<{ data?: Array<Parameters<typeof normalizeDeezerTrack>[0]> }>(
          `https://api.deezer.com/artist/${dzArtist.id}/top?limit=25`,
        ),
        fetchDeezerJson<{
          data?: Array<{
            id?: number;
            title?: string;
            cover_big?: string;
            cover_medium?: string;
            release_date?: string;
            record_type?: string;
            nb_tracks?: number;
          }>;
        }>(`https://api.deezer.com/artist/${dzArtist.id}/albums?limit=100&index=0`),
        fetchDeezerJson<{
          data?: Array<{
            id?: number;
            title?: string;
            cover_big?: string;
            cover_medium?: string;
            release_date?: string;
            record_type?: string;
            nb_tracks?: number;
          }>;
        }>(`https://api.deezer.com/artist/${dzArtist.id}/albums?limit=100&index=100`),
        getItunesArtistAlbums(resolvedArtistName),
        getArtistMbSecondaryTypes(resolvedArtistName),
      ]);

      const itIndex = indexItunesRowsByAlbum(itunesArtistRows);
      const tracks: NormalizedTrack[] = [];
      const albumsMap = new Map<string, SearchAlbumResult>();
      const genreCounts = new Map<string, number>();

      for (const item of topJson?.data ?? []) {
        const norm = normalizeDeezerTrack(item);
        if (norm) tracks.push(norm);
      }

      for (const alJson of [page1Json, page2Json]) {
        for (const al of alJson?.data ?? []) {
          if (!al.id || !al.title) continue;
          const idStr = String(al.id);
          if (albumsMap.has(idStr)) continue;

          const exactIt = itIndex.exact.get(normalizeMatchKey(al.title)) ?? [];
          const baseIt = itIndex.base.get(normalizeMatchKey(stripEditionTags(al.title))) ?? [];
          const matchedIt = Array.from(new Set([...exactIt, ...baseIt]));
          for (const itR of matchedIt) {
            if (itR.primaryGenreName && itR.primaryGenreName !== 'Music') {
              genreCounts.set(itR.primaryGenreName, (genreCounts.get(itR.primaryGenreName) || 0) + 1);
            }
          }
          const mbSec =
            mbTypesMap.get(normalizeMatchKey(al.title)) ??
            mbTypesMap.get(normalizeMatchKey(stripEditionTags(al.title))) ??
            [];

          const rType = classifyReleaseType({
            title: al.title,
            artistName: resolvedArtistName,
            dzRecordType: al.record_type,
            dzTrackCount: al.nb_tracks,
            itRows: matchedIt,
            mbSecondaryTypes: mbSec,
          });

          const verified = pickVerifiedAlbumInfo({
            title: al.title,
            recordType: rType,
            dzReleaseDate: al.release_date,
            itRows: matchedIt,
          });

          albumsMap.set(idStr, {
            id: idStr,
            name: al.title,
            artist: resolvedArtistName,
            coverUrl: al.cover_big || al.cover_medium || dzArtist.picture_big || '',
            year: verified.year,
            reissueYear: verified.reissueYear,
            recordType: rType,
            releaseDate: verified.releaseDate,
          });
        }
      }

      // If Deezer returned 0 albums (e.g. quota throttle or sparse catalog), merge iTunes albums cleanly
      if (albumsMap.size === 0 && itunesArtistRows.length > 0) {
        for (const r of itunesArtistRows) {
          if (!r.collectionId || !r.collectionName) continue;
          const idStr = `it_al_${r.collectionId}`;
          if (albumsMap.has(idStr)) continue;
          if (r.primaryGenreName && r.primaryGenreName !== 'Music') {
            genreCounts.set(r.primaryGenreName, (genreCounts.get(r.primaryGenreName) || 0) + 1);
          }
          const mbSec =
            mbTypesMap.get(normalizeMatchKey(r.collectionName)) ??
            mbTypesMap.get(normalizeMatchKey(stripEditionTags(r.collectionName))) ??
            [];
          const rType = classifyReleaseType({
            title: r.collectionName,
            artistName: resolvedArtistName,
            dzTrackCount: r.trackCount,
            itRows: [r],
            mbSecondaryTypes: mbSec,
          });
          const verified = pickVerifiedAlbumInfo({
            title: r.collectionName,
            recordType: rType,
            itRows: [r],
          });
          albumsMap.set(idStr, {
            id: idStr,
            name: r.collectionName,
            artist: resolvedArtistName,
            coverUrl: r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '500x500bb') : '',
            year: verified.year,
            reissueYear: verified.reissueYear,
            recordType: rType,
            releaseDate: verified.releaseDate,
          });
        }
      }

      const topGenres = Array.from(genreCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([g]) => g)
        .slice(0, 3);

      return { dzArtist, resolvedArtistName, tracks, albumsMap, topGenres };
    };

    if (artist?.id) {
      let hydrated = await hydrateDeezerArtist(artist);
      if (hydrated.tracks.length === 0 && hydrated.albumsMap.size === 0 && rawName) {
        const altArtist = await findDeezerArtist(rawName, artist.id);
        if (altArtist?.id) {
          const altHydrated = await hydrateDeezerArtist(altArtist);
          if (altHydrated.tracks.length > 0 || altHydrated.albumsMap.size > 0) {
            hydrated = altHydrated;
          }
        }
      }

      if (hydrated.tracks.length > 0 || hydrated.albumsMap.size > 0) {
        const sortedAlbums = Array.from(hydrated.albumsMap.values()).sort((a, b) => {
          const da = a.releaseDate || (a.year ? `${a.year}-01-01` : '0000-00-00');
          const db = b.releaseDate || (b.year ? `${b.year}-01-01` : '0000-00-00');
          return db.localeCompare(da);
        });

        const [bioInfo, appearances] = await Promise.all([
          getArtistBioInfo(hydrated.resolvedArtistName, hydrated.topGenres),
          fetchArtistAppearingPlaylists(hydrated.resolvedArtistName, hydrated.dzArtist.id),
        ]);
        const albums = mergeArtistCompilations(sortedAlbums, appearances.compilations);
        const payload = {
          artist: {
            id: String(hydrated.dzArtist.id),
            name: hydrated.resolvedArtistName,
            coverUrl: hydrated.dzArtist.picture_big || albums[0]?.coverUrl || '',
            monthlyListeners: hydrated.dzArtist.nb_fan || 850000,
            bio: bioInfo.bio,
            description: bioInfo.description,
            genres: bioInfo.genres,
            wikiUrl: bioInfo.wikiUrl,
          },
          tracks: hydrated.tracks,
          albums,
          playlists: appearances.playlists,
        };
        artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
        res.json(payload);
        return;
      }
    }

    // Fallback to full iTunes artist catalog when Deezer has no artist or 0 albums/tracks
    const itCatalog = await buildItunesArtistCatalog(rawName || primaryName);
    if (itCatalog) {
      const appearances = await fetchArtistAppearingPlaylists(itCatalog.artist.name);
      const payload = {
        ...itCatalog,
        albums: mergeArtistCompilations(itCatalog.albums, appearances.compilations),
        playlists: appearances.playlists,
      };
      artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
      res.json(payload);
      return;
    }

    // Last resort: Spotify public artist embed via Wikidata/MusicBrainz or YouTube Music + Topic/Band channel catalog
    if (rawName) {
      const wd = await getWikidataEntityForArtist(rawName);
      const spId = wd.spotifyArtistId || (await findSpotifyArtistIdViaMusicBrainz(rawName));
      if (spId) {
        const spCatalog = await fetchSpotifyEmbedArtist(spId);
        if (spCatalog) {
          const [bioInfo, appearances] = await Promise.all([
            getArtistBioInfo(spCatalog.artist.name, ['Spotify']),
            fetchArtistAppearingPlaylists(spCatalog.artist.name),
          ]);
          const payload = {
            artist: { ...spCatalog.artist, ...bioInfo },
            tracks: spCatalog.tracks,
            albums: mergeArtistCompilations(spCatalog.albums, appearances.compilations),
            playlists: appearances.playlists,
          };
          artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
          res.json(payload);
          return;
        }
      }
      const [ytMatches, ytChannels] = await Promise.all([
        searchYouTubeMusicArtists(rawName),
        searchYouTubeChannelsForMusic(rawName),
      ]);
      const combinedYt = [...ytMatches, ...ytChannels];
      const exactYt =
        combinedYt.find((a) => normalizeMatchKey(a.name) === normalizeMatchKey(rawName)) ??
        combinedYt.find((a) => artistNamesMatch(a.name, rawName)) ??
        combinedYt[0];
      if (exactYt) {
        const ytCatalog = await buildYouTubeMusicArtistCatalog(exactYt.id);
        if (ytCatalog) {
          const appearances = await fetchArtistAppearingPlaylists(
            ytCatalog.artist.name || rawName,
          );
          const payload = {
            ...ytCatalog,
            albums: mergeArtistCompilations(ytCatalog.albums, appearances.compilations),
            playlists: appearances.playlists,
          };
          artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
          res.json(payload);
          return;
        }
      }
    }

    res.json({ artist: null, tracks: [], albums: [], playlists: [] });
  } catch (err) {
    console.error('Artist lookup error:', err);
    res.json({ artist: null, tracks: [], albums: [], playlists: [] });
  }
});

// Lightweight cached artist bio endpoint for RightPanel "Acerca del artista"
app.get('/api/catalog/artist-info', async (req, res) => {
  const rawName = typeof req.query['name'] === 'string' ? req.query['name'].trim().slice(0, 120) : '';
  if (!rawName) {
    res.status(400).json({ error: 'Nombre requerido' });
    return;
  }
  const primaryName = rawName.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || rawName;
  try {
    const [bioInfo, dzSearch] = await Promise.all([
      getArtistBioInfo(primaryName),
      fetchDeezerJson<{
        data?: Array<{ id?: number; name?: string; picture_big?: string; nb_fan?: number }>;
      }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(primaryName)}&limit=5`, 2500),
    ]);
    const targetNorm = normalizeMatchKey(primaryName);
    const candidates = dzSearch?.data ?? [];
    const matchedDz =
      candidates
        .filter((c) => normalizeMatchKey(c.name || '') === targetNorm)
        .sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0] ??
      candidates
        .filter((c) => c.name && artistNamesMatch(c.name, primaryName))
        .sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];

    res.json({
      name: matchedDz?.name || primaryName,
      coverUrl: matchedDz?.picture_big || undefined,
      monthlyListeners: matchedDz?.nb_fan || undefined,
      bio: bioInfo.bio,
      description: bioInfo.description,
      genres: bioInfo.genres,
      wikiUrl: bioInfo.wikiUrl,
    });
  } catch {
    res.json({ name: primaryName });
  }
});

function cleanLyricsTrackTitle(title: string): string {
  return stripEditionTags(title)
    .replace(/\((?:[^)]*(?:live|directo|en\s+directo|en\s+vivo|ao\s+vivo|feat\.?|ft\.?|version|versi[oó]n|acoustic|ac[uú]stico|radio\s+edit)[^)]*)\)/gi, '')
    .replace(/\[(?:[^\]]*(?:live|directo|en\s+vivo|feat\.?|ft\.?)[^\]]*)\]/gi, '')
    .replace(/\s*[-–]\s*(?:live|en\s+directo|directo|en\s+vivo|remaster(?:ed)?|single|acoustic).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseLrcText(lrc: string): Array<{ timeSec: number; text: string }> {
  const lines: Array<{ timeSec: number; text: string }> = [];
  for (const rawLine of lrc.split(/\r?\n/)) {
    const matches = Array.from(rawLine.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g));
    if (matches.length === 0) continue;
    const text = rawLine.replace(/\[[^\]]+\]/g, '').trim();
    if (!text) continue;
    for (const m of matches) {
      const mins = Number(m[1]);
      const secs = Number(m[2]);
      const msPart = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0;
      const timeSec = Math.round((mins * 60 + secs + msPart) * 100) / 100;
      lines.push({ timeSec, text });
    }
  }
  return lines.sort((a, b) => a.timeSec - b.timeSec);
}

// Synchronized & plain lyrics via LRCLIB
app.get('/api/catalog/lyrics', async (req, res) => {
  const title = typeof req.query['title'] === 'string' ? req.query['title'].trim().slice(0, 160) : '';
  const artist = typeof req.query['artist'] === 'string' ? req.query['artist'].trim().slice(0, 140) : '';
  const album = typeof req.query['album'] === 'string' ? req.query['album'].trim().slice(0, 160) : '';
  const durationSec = Number(req.query['durationSec']) || 0;

  if (!title || !artist) {
    res.status(400).json({ error: 'Título y artista requeridos' });
    return;
  }

  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const primaryArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b/i)[0].trim() || artist;
  const cacheKey = `${normalizeMatchKey(primaryArtist)}::${normalizeMatchKey(cleanTitle)}`;
  const cached = lyricsCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) {
    res.json(cached.data);
    return;
  }

  try {
    type LrcRecord = {
      trackName?: string;
      artistName?: string;
      syncedLyrics?: string;
      plainLyrics?: string;
      instrumental?: boolean;
    };

    const tryGet = async (t: string, a: string, al?: string, dur?: number): Promise<LrcRecord | null> => {
      const p = new URLSearchParams({ artist_name: a, track_name: t });
      if (al) p.set('album_name', al);
      if (dur && dur > 35) p.set('duration', String(Math.round(dur)));
      try {
        const resp = await fetch(`https://lrclib.net/api/get?${p.toString()}`, {
          headers: { 'User-Agent': MB_USER_AGENT },
          signal: AbortSignal.timeout(2400),
        });
        if (!resp.ok) return null;
        return (await resp.json()) as LrcRecord;
      } catch {
        return null;
      }
    };

    const trySearch = async (t: string, a: string): Promise<LrcRecord | null> => {
      try {
        const sResp = await fetch(
          `https://lrclib.net/api/search?q=${encodeURIComponent(`${t} ${a}`)}`,
          { headers: { 'User-Agent': MB_USER_AGENT }, signal: AbortSignal.timeout(2600) },
        );
        if (!sResp.ok) return null;
        const list = (await sResp.json()) as LrcRecord[];
        const targetT = normalizeMatchKey(t);
        const matched = list.filter((item) => {
          const itT = normalizeMatchKey(cleanLyricsTrackTitle(item.trackName || ''));
          const itA = item.artistName || '';
          return (
            (itT === targetT || itT.includes(targetT) || targetT.includes(itT)) &&
            (artistNamesMatch(itA, a) ||
              normalizeArtistKey(itA).includes(normalizeArtistKey(a)))
          );
        });
        const pool = matched.length > 0 ? matched : list;
        return (
          pool.find((x) => Boolean(x.syncedLyrics)) ??
          pool.find((x) => Boolean(x.plainLyrics)) ??
          null
        );
      } catch {
        return null;
      }
    };

    const [exactWithAlbum, searchHit] = await Promise.all([
      tryGet(cleanTitle, primaryArtist, album || undefined, durationSec || undefined),
      trySearch(cleanTitle, primaryArtist),
    ]);

    let record: LrcRecord | null =
      (exactWithAlbum && (exactWithAlbum.syncedLyrics || exactWithAlbum.plainLyrics)
        ? exactWithAlbum
        : null) ??
      (searchHit && (searchHit.syncedLyrics || searchHit.plainLyrics) ? searchHit : null);

    if (!record) {
      record = await tryGet(cleanTitle, primaryArtist);
    }

    const lines = record?.syncedLyrics ? parseLrcText(record.syncedLyrics) : [];
    let plainLines = record?.plainLyrics
      ? record.plainLyrics
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];

    if (lines.length === 0 && plainLines.length === 0) {
      try {
        const ovhResp = await fetch(
          `https://api.lyrics.ovh/v1/${encodeURIComponent(primaryArtist)}/${encodeURIComponent(cleanTitle)}`,
          { headers: { 'User-Agent': MB_USER_AGENT }, signal: AbortSignal.timeout(2400) },
        );
        if (ovhResp.ok) {
          const ovhJson = (await ovhResp.json()) as { lyrics?: string };
          if (ovhJson.lyrics) {
            plainLines = ovhJson.lyrics
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean);
          }
        }
      } catch {
        // Ignore fallback error
      }
    }

    const result = {
      synced: lines.length > 0,
      lines,
      plainLines,
    };
    lyricsCache.set(cacheKey, { ts: Date.now(), data: result });
    res.json(result);
  } catch {
    res.json({ synced: false, lines: [], plainLines: [] });
  }
});

function parseDurationTextToSec(text?: string): number | undefined {
  if (!text) return undefined;
  const clean = text.trim();
  if (!/^\d+(?::\d{2}){1,2}$/.test(clean)) return undefined;
  const parts = clean.split(':').map((n) => Number(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return undefined;
}

async function isYouTubeEmbedPlayable(videoId: string): Promise<boolean> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return false;
  try {
    const resp = await fetch(`https://www.youtube.com/embed/${encodeURIComponent(videoId)}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'es-ES,es;q=0.9',
      },
      signal: AbortSignal.timeout(2400),
    });
    if (!resp.ok) return false;
    const html = await resp.text();
    if (
      html.includes('Playback on other websites has been disabled') ||
      html.includes('Video unavailable')
    ) {
      return false;
    }
    const idx = html.indexOf('ytcfg.set({');
    if (idx !== -1) {
      let depth = 0;
      const start = idx + 10;
      let end = start;
      for (let i = start; i < html.length; i += 1) {
        if (html[i] === '{') depth += 1;
        else if (html[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            end = i + 1;
            break;
          }
        }
      }
      if (end > start) {
        const cfg = JSON.parse(html.slice(start, end)) as {
          PLAYER_VARS?: { embedded_player_response?: string };
        };
        const eprRaw = cfg.PLAYER_VARS?.embedded_player_response;
        if (eprRaw) {
          const epr = JSON.parse(eprRaw) as {
            previewPlayabilityStatus?: { status?: string };
          };
          const status = epr.previewPlayabilityStatus?.status;
          if (status) return status === 'OK';
        }
      }
    }
    const oe = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`,
      { signal: AbortSignal.timeout(1800) },
    );
    return oe.ok;
  } catch {
    return false;
  }
}

// Resolve full-length playable track IDs via YouTube Music / YouTube search
app.get('/api/catalog/full-track', async (req, res) => {
  const rawTitle = typeof req.query['title'] === 'string' ? req.query['title'].trim().slice(0, 160) : '';
  const rawArtist = typeof req.query['artist'] === 'string' ? req.query['artist'].trim().slice(0, 160) : '';
  const durationSecRaw = Number(req.query['durationSec'] || 0);
  const expectedDuration = Number.isFinite(durationSecRaw) && durationSecRaw > 35 ? durationSecRaw : 0;

  if (!rawTitle) {
    res.status(400).json({ error: 'Título requerido' });
    return;
  }

  const primaryArtist =
    rawArtist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || rawArtist;
  const cleanTitle = cleanLyricsTrackTitle(rawTitle) || rawTitle;
  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${
    expectedDuration > 0 ? Math.round(expectedDuration / 10) : 0
  }`;

  const cached = fullTrackCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 6 * 60 * 60 * 1000) {
    res.json(cached.data);
    return;
  }

  const normWantRaw = normalizeClassificationText(rawTitle);
  const wantLive = /\b(live|directo|en\s+directo|en\s+vivo|ao\s+vivo|unplugged|acustico|acoustic)\b/i.test(
    normWantRaw,
  );
  const wantRemix = /\b(remix|mix|rework|dub|version)\b/i.test(normWantRaw);
  const wantAltAudio = /\b(karaoke|instrumental|cover|tributo|tribute|piano)\b/i.test(normWantRaw);
  const targetTitleNorm = normalizeMatchKey(cleanTitle);
  const targetArtistNorm = normalizeMatchKey(primaryArtist);

  interface CandidateVideo {
    videoId: string;
    title: string;
    channel: string;
    durationSec?: number;
    isMusicShelf: boolean;
    score: number;
  }

  const scoreCandidate = (cand: Omit<CandidateVideo, 'score'>): number => {
    let score = cand.isMusicShelf ? 30 : 10;
    const rawCandTitle = cand.title || '';
    const normCandFull = normalizeClassificationText(rawCandTitle);
    const cleanCandNorm = normalizeMatchKey(cleanLyricsTrackTitle(rawCandTitle) || rawCandTitle);
    const candTitleNorm = normalizeMatchKey(rawCandTitle);
    const candChannelNorm = normalizeMatchKey(cand.channel || '');

    if (!wantAltAudio && /\b(karaoke|instrumental|cover|tributo|tribute|reaction|reaccion|tutorial|8-bit|nightcore|slowed|sped up)\b/i.test(normCandFull)) {
      score -= 85;
    }
    if (!wantRemix && /\b(remix|hardcore mix|dj mix|mashup)\b/i.test(normCandFull)) {
      score -= 45;
    }
    if (!wantLive && /\b(live|directo|en directo|en vivo|ao vivo|concierto)\b/i.test(normCandFull)) {
      score -= 38;
    }
    if (wantLive && /\b(live|directo|en directo|en vivo|ao vivo)\b/i.test(normCandFull)) {
      score += 20;
    }

    if (cleanCandNorm === targetTitleNorm || candTitleNorm === targetTitleNorm) {
      score += 48;
    } else if (
      targetTitleNorm.length >= 3 &&
      (cleanCandNorm.includes(targetTitleNorm) || targetTitleNorm.includes(cleanCandNorm))
    ) {
      score += 26;
    } else {
      score -= 15;
    }

    if (targetArtistNorm) {
      if (
        artistNamesMatch(cand.channel || '', primaryArtist) ||
        candChannelNorm.includes(targetArtistNorm) ||
        candTitleNorm.includes(targetArtistNorm)
      ) {
        score += 42;
      } else {
        score -= 12;
      }
      if (candChannelNorm.endsWith('topic') || candChannelNorm.includes(`${targetArtistNorm} topic`)) {
        score += 12;
      }
    }

    if (cand.durationSec) {
      if (cand.durationSec < 45) {
        score -= 70;
      } else if (expectedDuration > 45) {
        const diff = Math.abs(cand.durationSec - expectedDuration);
        if (diff <= 8) score += 32;
        else if (diff <= 20) score += 18;
        else if (diff > 90) score -= 32;
      } else if (cand.durationSec > 90 && cand.durationSec < 540) {
        score += 10;
      }
    }

    return score;
  };

  try {
    const candidatesById = new Map<string, CandidateVideo>();
    const searchQuery = primaryArtist ? `${primaryArtist} ${cleanTitle}` : cleanTitle;

    // 1. Primary: YouTube Music Songs search
    try {
      const ytmResp = await fetch('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Origin: 'https://music.youtube.com',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: '1.20241118.01.00',
              hl: 'es',
              gl: 'ES',
            },
          },
          query: searchQuery,
          params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV',
        }),
        signal: AbortSignal.timeout(3000),
      });
      if (ytmResp.ok) {
        const ytmJson = (await ytmResp.json()) as {
          contents?: {
            tabbedSearchResultsRenderer?: {
              tabs?: Array<{
                tabRenderer?: {
                  content?: {
                    sectionListRenderer?: {
                      contents?: Array<{
                        musicShelfRenderer?: {
                          contents?: Array<{
                            musicResponsiveListItemRenderer?: {
                              playlistItemData?: { videoId?: string };
                              flexColumns?: Array<{
                                musicResponsiveListItemFlexColumnRenderer?: {
                                  text?: { runs?: Array<{ text?: string }> };
                                };
                              }>;
                            };
                          }>;
                        };
                      }>;
                    };
                  };
                };
              }>;
            };
          };
        };
        const sections =
          ytmJson.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content
            ?.sectionListRenderer?.contents ?? [];
        const shelfItems = sections.flatMap((s) => s.musicShelfRenderer?.contents ?? []);
        for (const item of shelfItems.slice(0, 8)) {
          const r = item.musicResponsiveListItemRenderer;
          const vid = r?.playlistItemData?.videoId;
          if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid)) continue;
          const flex = r?.flexColumns ?? [];
          const title = (flex[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
            .map((x) => x.text || '')
            .join('');
          const metaParts = (flex[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
            .map((x) => x.text || '')
            .join('')
            .split('•')
            .map((p) => p.trim());
          const channel = metaParts[0] || '';
          const durText = metaParts.find((p) => /^\d+(?::\d{2}){1,2}$/.test(p));
          const durationSec = parseDurationTextToSec(durText);
          const base = { videoId: vid, title, channel, durationSec, isMusicShelf: true };
          candidatesById.set(vid, { ...base, score: scoreCandidate(base) });
        }
      }
    } catch {
      // Fallback to standard YouTube search below
    }

    const bestYtmScore = Array.from(candidatesById.values()).reduce(
      (max, c) => Math.max(max, c.score),
      -999,
    );

    // 2. Fallback: standard YouTube search if YTM found nothing strong
    if (candidatesById.size === 0 || bestYtmScore < 55) {
      try {
        const ytHtml = await fetch(
          `https://www.youtube.com/results?search_query=${encodeURIComponent(`${searchQuery} audio`)}`,
          {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              'Accept-Language': 'es-ES,es;q=0.9',
            },
            signal: AbortSignal.timeout(3000),
          },
        ).then((r) => (r.ok ? r.text() : ''));
        const dataMatch = ytHtml.match(/var ytInitialData = (\{.+?\});<\/script>/);
        if (dataMatch?.[1]) {
          const parsed = JSON.parse(dataMatch[1]) as {
            contents?: {
              twoColumnSearchResultsRenderer?: {
                primaryContents?: {
                  sectionListRenderer?: {
                    contents?: Array<{
                      itemSectionRenderer?: {
                        contents?: Array<{
                          videoRenderer?: {
                            videoId?: string;
                            title?: { runs?: Array<{ text?: string }> };
                            ownerText?: { runs?: Array<{ text?: string }> };
                            lengthText?: { simpleText?: string };
                          };
                        }>;
                      };
                    }>;
                  };
                };
              };
            };
          };
          const items =
            parsed.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
              ?.contents?.[0]?.itemSectionRenderer?.contents ?? [];
          for (const entry of items.slice(0, 8)) {
            const v = entry.videoRenderer;
            const vid = v?.videoId;
            if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid) || candidatesById.has(vid)) continue;
            const title = (v.title?.runs ?? []).map((x) => x.text || '').join('');
            const channel = (v.ownerText?.runs ?? []).map((x) => x.text || '').join('');
            const durationSec = parseDurationTextToSec(v.lengthText?.simpleText);
            if (durationSec && durationSec > 900 && (!expectedDuration || expectedDuration < 600)) {
              continue; // skip full albums / 1-hour compilations
            }
            const base = { videoId: vid, title, channel, durationSec, isMusicShelf: false };
            candidatesById.set(vid, { ...base, score: scoreCandidate(base) });
          }
        }
      } catch {
        // Ignore fallback failure
      }
    }

    const sorted = Array.from(candidatesById.values())
      .filter((c) => c.score >= 10)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);

    const playableFlags = await Promise.all(sorted.map((c) => isYouTubeEmbedPlayable(c.videoId)));
    const playable = sorted.filter((_, idx) => playableFlags[idx]);
    const finalList = playable.length > 0 ? playable : sorted.slice(0, 2);

    const payload = {
      videoIds: finalList.slice(0, 3).map((c) => c.videoId),
      durationSec: finalList[0]?.durationSec,
    };
    fullTrackCache.set(cacheKey, { ts: Date.now(), data: payload });
    res.json(payload);
  } catch {
    res.json({ videoIds: [] });
  }
});

const directAudioUrlCache = new Map<
  string,
  { ts: number; url: string; mimeType: string }
>();

async function resolveDirectYouTubeAudioUrl(
  videoId: string,
  forceRefresh = false,
): Promise<{ url: string; mimeType: string } | null> {
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
  if (!forceRefresh) {
    const cached = directAudioUrlCache.get(videoId);
    if (cached && Date.now() - cached.ts < 60 * 60 * 1000) {
      return { url: cached.url, mimeType: cached.mimeType };
    }
  }

  try {
    const resp = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; Quest 3) gzip',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'ANDROID_VR',
            clientVersion: '1.60.19',
            deviceMake: 'Oculus',
            deviceModel: 'Quest 3',
            osName: 'Android',
            osVersion: '12L',
            hl: 'es',
            gl: 'ES',
          },
        },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      }),
      signal: AbortSignal.timeout(4500),
    });
    if (!resp.ok) return null;

    const json = (await resp.json()) as {
      playabilityStatus?: { status?: string };
      streamingData?: {
        adaptiveFormats?: Array<{
          url?: string;
          mimeType?: string;
          bitrate?: number;
          audioQuality?: string;
        }>;
        formats?: Array<{
          url?: string;
          mimeType?: string;
          bitrate?: number;
        }>;
      };
    };

    if (json.playabilityStatus?.status && json.playabilityStatus.status !== 'OK') {
      return null;
    }

    const adaptiveAudio = (json.streamingData?.adaptiveFormats ?? []).filter(
      (f) => typeof f.url === 'string' && f.url.startsWith('https://') && f.mimeType?.startsWith('audio/'),
    );

    adaptiveAudio.sort((a, b) => {
      const aMp4 = a.mimeType?.includes('audio/mp4') ? 1 : 0;
      const bMp4 = b.mimeType?.includes('audio/mp4') ? 1 : 0;
      if (aMp4 !== bMp4) return bMp4 - aMp4;
      return (b.bitrate ?? 0) - (a.bitrate ?? 0);
    });

    const picked =
      adaptiveAudio[0] ??
      (json.streamingData?.formats ?? []).find(
        (f) => typeof f.url === 'string' && f.url.startsWith('https://'),
      );

    if (!picked?.url) return null;

    const entry = {
      ts: Date.now(),
      url: picked.url,
      mimeType: (picked.mimeType || 'audio/mp4').split(';')[0].trim(),
    };
    if (directAudioUrlCache.size > 200) {
      const oldest = directAudioUrlCache.keys().next().value;
      if (oldest) directAudioUrlCache.delete(oldest);
    }
    directAudioUrlCache.set(videoId, entry);
    return { url: entry.url, mimeType: entry.mimeType };
  } catch {
    return null;
  }
}

app.get('/api/catalog/audio-stream', async (req, res) => {
  const videoId = typeof req.query['videoId'] === 'string' ? req.query['videoId'].trim() : '';
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    res.status(400).json({ error: 'videoId inválido' });
    return;
  }

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    let resolved = await resolveDirectYouTubeAudioUrl(videoId, false);
    if (!resolved) {
      res.status(404).json({ error: 'Audio no disponible' });
      return;
    }

    const fetchUpstream = (targetUrl: string) => {
      const headers: Record<string, string> = {
        'User-Agent':
          'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; Quest 3) gzip',
        Accept: '*/*',
      };
      const rangeHeader = req.headers.range;
      if (typeof rangeHeader === 'string' && rangeHeader.trim()) {
        headers.Range = rangeHeader;
      }
      return fetch(targetUrl, {
        headers,
        signal: controller.signal,
      });
    };

    let upstream = await fetchUpstream(resolved.url);
    if (upstream.status === 403 || upstream.status === 410) {
      await upstream.body?.cancel().catch(() => undefined);
      resolved = await resolveDirectYouTubeAudioUrl(videoId, true);
      if (!resolved) {
        res.status(404).json({ error: 'Audio expirado' });
        return;
      }
      upstream = await fetchUpstream(resolved.url);
    }

    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel().catch(() => undefined);
      res.status(502).json({ error: 'Error al obtener audio' });
      return;
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || resolved.mimeType || 'audio/mp4');
    res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    const nodeStream = Readable.fromWeb(
      upstream.body as unknown as import('node:stream/web').ReadableStream,
    );
    nodeStream.on('error', () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    nodeStream.pipe(res);
  } catch (err) {
    if ((err as Error).name !== 'AbortError' && !res.headersSent) {
      res.status(502).json({ error: 'No se pudo transmitir el audio' });
    }
  }
});

// Hydrate any album's full tracklist & cross-verified real metadata
app.get('/api/catalog/album', async (req, res) => {
  const id = typeof req.query['id'] === 'string' ? req.query['id'].trim() : '';
  const name = typeof req.query['name'] === 'string' ? req.query['name'].trim().slice(0, 120) : '';
  const artist = typeof req.query['artist'] === 'string' ? req.query['artist'].trim().slice(0, 120) : '';

  try {
    if (id.startsWith('yt_al_')) {
      const ytAlbum = await buildYouTubeMusicAlbum(id);
      if (ytAlbum && ytAlbum.tracks.length > 0) {
        res.json({ album: ytAlbum.album, tracks: ytAlbum.tracks });
        return;
      }
    }

    if (id.startsWith('sp_al_')) {
      const spAlbum = await fetchSpotifyEmbedAlbum(id.replace(/^sp_al_/, ''));
      if (spAlbum && spAlbum.tracks.length > 0) {
        res.json({ album: spAlbum.album, tracks: spAlbum.tracks });
        return;
      }
    }

    const itExplicitId = /^it_al_(\d+)$/.exec(id)?.[1];
    let albumId = /^\d+$/.test(id) ? id : '';
    if (!albumId && !itExplicitId && name) {
      const cleanArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
      const q = cleanArtist ? `${name} ${cleanArtist}` : name;
      const sr = await fetch(`https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&limit=10`);
      if (sr.ok) {
        const sj = (await sr.json()) as {
          data?: Array<{
            id?: number;
            title?: string;
            nb_tracks?: number;
            artist?: { name?: string };
          }>;
        };
        const candidates = sj.data ?? [];
        const artistFiltered = cleanArtist
          ? candidates.filter((c) => c.artist?.name && artistNamesMatch(c.artist.name, cleanArtist))
          : candidates;
        const pool = artistFiltered.length > 0 ? artistFiltered : candidates;
        const targetKey = normalizeMatchKey(name);
        const exact = pool.find(
          (c) => normalizeMatchKey(c.title || '') === targetKey && (c.nb_tracks || 0) > 1,
        );
        const multiTrack = pool.find((c) => (c.nb_tracks || 0) > 1);
        const picked = exact ?? multiTrack ?? pool[0];
        if (picked?.id) albumId = String(picked.id);
      }
    }

    let albumMeta: {
      id: string;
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
    } | null = null;
    const tracks: NormalizedTrack[] = [];
    const seenIds = new Set<string>();

    type DeezerAlbumMeta = {
      id?: number;
      title?: string;
      cover_big?: string;
      cover_medium?: string;
      release_date?: string;
      record_type?: string;
      nb_tracks?: number;
      label?: string;
      genres?: { data?: Array<{ name?: string }> };
      artist?: { name?: string };
      tracks?: { data?: Array<Parameters<typeof normalizeDeezerTrack>[0]> };
    };
    let al: DeezerAlbumMeta | null = null;

    if (albumId) {
      const [metaResp, tracksP1Resp, tracksP2Resp] = await Promise.all([
        fetch(`https://api.deezer.com/album/${albumId}`),
        fetch(`https://api.deezer.com/album/${albumId}/tracks?limit=100&index=0`),
        fetch(`https://api.deezer.com/album/${albumId}/tracks?limit=100&index=100`),
      ]);

      if (metaResp.ok) {
        al = (await metaResp.json()) as DeezerAlbumMeta;
      }

      const resolvedTitle = al?.title || name;
      const resolvedArtist = al?.artist?.name || artist || 'Artista';
      const resolvedCover = al?.cover_big || al?.cover_medium || '';

      // Cross-verify metadata against iTunes (and MusicBrainz if sources disagree)
      const [itSearchRows, itArtistRows] = await Promise.all([
        resolvedTitle ? searchItunesAlbumCandidates(resolvedTitle, resolvedArtist) : Promise.resolve([]),
        resolvedArtist && resolvedArtist !== 'Artista' ? getItunesArtistAlbums(resolvedArtist) : Promise.resolve([]),
      ]);
      const combinedItRows = [...itSearchRows, ...itArtistRows];
      const rType = classifyReleaseType({
        title: resolvedTitle,
        artistName: resolvedArtist,
        dzRecordType: al?.record_type,
        dzTrackCount: al?.nb_tracks,
        itRows: combinedItRows,
      });

      const dzYear = parseValidYear(al?.release_date);
      const preliminary = pickVerifiedAlbumInfo({
        title: resolvedTitle,
        recordType: rType,
        dzReleaseDate: al?.release_date,
        dzLabel: al?.label,
        dzGenres: (al?.genres?.data ?? []).map((g) => g.name || '').filter(Boolean),
        itRows: combinedItRows,
      });

      let mbYear: number | null = null;
      if (
        resolvedTitle &&
        (!preliminary.year || (dzYear && preliminary.year && Math.abs(dzYear - preliminary.year) > 1))
      ) {
        mbYear = await queryMusicBrainzFirstYear(resolvedTitle, resolvedArtist);
      }

      const verified = mbYear
        ? pickVerifiedAlbumInfo({
            title: resolvedTitle,
            recordType: rType,
            dzReleaseDate: al?.release_date,
            dzLabel: al?.label,
            dzGenres: (al?.genres?.data ?? []).map((g) => g.name || '').filter(Boolean),
            itRows: combinedItRows,
            mbYear,
          })
        : preliminary;

      if (al?.title) {
        albumMeta = {
          id: String(al.id || albumId),
          name: al.title,
          artist: resolvedArtist,
          coverUrl: resolvedCover,
          year: verified.year,
          reissueYear: verified.reissueYear,
          releaseDate: verified.releaseDate,
          recordType: rType,
          label: verified.label,
          genres: verified.genres,
          copyright: verified.copyright,
        };
      }

      const fallbackInfo = {
        id: albumMeta?.id || albumId,
        title: albumMeta?.name || name,
        coverUrl: albumMeta?.coverUrl || '',
      };

      for (const trResp of [tracksP1Resp, tracksP2Resp]) {
        if (!trResp.ok) continue;
        const trJson = (await trResp.json()) as {
          data?: Array<Parameters<typeof normalizeDeezerTrack>[0]>;
        };
        for (const t of trJson.data ?? []) {
          const norm = normalizeDeezerTrack(t, fallbackInfo);
          if (norm) {
            if (verified.year) norm.year = verified.year;
            if (verified.genres?.[0]) norm.genre = verified.genres[0];
            if (!seenIds.has(norm.id)) {
              seenIds.add(norm.id);
              tracks.push(norm);
            }
          }
        }
      }

      // If /tracks returned nothing, check embedded tracks on /album/{id}
      if (tracks.length === 0 && al?.tracks?.data?.length) {
        for (const t of al.tracks.data) {
          const norm = normalizeDeezerTrack(t, fallbackInfo);
          if (norm) {
            if (verified.year) norm.year = verified.year;
            if (verified.genres?.[0]) norm.genre = verified.genres[0];
            if (!seenIds.has(norm.id)) {
              seenIds.add(norm.id);
              tracks.push(norm);
            }
          }
        }
      }
    }

    // Fallback to iTunes Search + Lookup API if explicit it_al_ ID OR Deezer had 0 tracks
    if ((itExplicitId || tracks.length === 0) && (itExplicitId || name || albumMeta?.name)) {
      const targetName = albumMeta?.name || name;
      const targetArtist = albumMeta?.artist || artist;
      try {
        let collectionId = itExplicitId;
        let candidates: ItunesAlbumRow[] = [];
        let chosen: ItunesAlbumRow | undefined;

        if (!collectionId) {
          candidates = await searchItunesAlbumCandidates(targetName, targetArtist);
          const targetKey = normalizeMatchKey(targetName);
          chosen =
            candidates.find(
              (c) =>
                normalizeMatchKey(c.collectionName || '') === targetKey && (c.trackCount || 0) > 1,
            ) ??
            candidates.find((c) => (c.trackCount || 0) > 1) ??
            candidates[0];
          if (chosen?.collectionId) collectionId = String(chosen.collectionId);
        }

        if (collectionId) {
          const lookupResp = await fetch(
            `https://itunes.apple.com/lookup?id=${collectionId}&entity=song&limit=200`,
          );
          if (lookupResp.ok) {
            const lookupJson = (await lookupResp.json()) as {
              results?: Array<
                ItunesAlbumRow & {
                  wrapperType?: string;
                  trackId?: number;
                  trackName?: string;
                  artistName?: string;
                  collectionName?: string;
                  trackTimeMillis?: number;
                  artworkUrl100?: string;
                  previewUrl?: string;
                  primaryGenreName?: string;
                  trackExplicitness?: string;
                }
              >;
            };
            const colRow =
              (lookupJson.results ?? []).find((r) => r.wrapperType === 'collection') ?? chosen;
            const rowsForVerify = colRow ? [colRow, ...candidates] : candidates;
            const resolvedColName = colRow?.collectionName || targetName;
            const resolvedColArtist = colRow?.artistName || targetArtist || 'Artista';
            const cover = colRow?.artworkUrl100
              ? colRow.artworkUrl100.replace('100x100bb', '500x500bb')
              : albumMeta?.coverUrl || '';
            const verified = pickVerifiedAlbumInfo({
              title: resolvedColName,
              dzReleaseDate: al?.release_date,
              dzLabel: al?.label,
              itRows: rowsForVerify,
            });
            const fallbackType = classifyReleaseType({
              title: resolvedColName,
              artistName: resolvedColArtist,
              dzRecordType: al?.record_type,
              dzTrackCount: colRow?.trackCount,
              itRows: rowsForVerify,
            });
            if (!albumMeta) {
              albumMeta = {
                id: `it_al_${collectionId}`,
                name: resolvedColName,
                artist: resolvedColArtist,
                coverUrl: cover,
                year: verified.year,
                reissueYear: verified.reissueYear,
                releaseDate: verified.releaseDate,
                recordType: fallbackType,
                label: verified.label,
                genres: verified.genres,
                copyright: verified.copyright || colRow?.copyright,
              };
            }
            for (const item of lookupJson.results ?? []) {
              if (item.wrapperType !== 'track' || !item.trackId || !item.trackName) continue;
              const trArtist = item.artistName || albumMeta.artist;
              const { bpm, keyIndex } = deterministicAudioSeed(`${item.trackName}:${trArtist}`);
              const track: NormalizedTrack & { explicit?: boolean } = {
                id: `it_tr_${item.trackId}`,
                title: item.trackName.slice(0, 200),
                artist: trArtist.slice(0, 200),
                album: (item.collectionName || albumMeta.name).slice(0, 200),
                albumId: albumMeta.id,
                durationMs: Math.min(3600000, Math.max(1000, item.trackTimeMillis || 195000)),
                coverUrl: cover,
                genre: item.primaryGenreName || 'Catálogo',
                source: 'spotify',
                bpm,
                keyIndex,
                year: verified.year,
              };
              if (item.previewUrl) track.previewUrl = item.previewUrl;
              if (item.trackExplicitness === 'explicit') track.explicit = true;
              tracks.push(track);
            }
          }
        }
      } catch {
        // Ignore iTunes fallback error
      }
    }

    // Track-level live detection: if >=45% of loaded tracks carry (Live)/(Directo) tags, enforce 'live'
    if (
      albumMeta &&
      albumMeta.recordType !== 'single' &&
      albumMeta.recordType !== 'ep' &&
      hasLiveTrackTitles(tracks.map((t) => t.title))
    ) {
      albumMeta.recordType = 'live';
    }

    res.json({
      album: albumMeta,
      tracks,
    });
  } catch (err) {
    console.error('Album lookup error:', err);
    res.json({ album: null, tracks: [] });
  }
});

// Recommended playlists grouped by musical styles for Home screen
app.get('/api/catalog/recommended-styles', async (_req, res) => {
  if (
    recommendedStylesCache.styles.length > 0 &&
    Date.now() - recommendedStylesCache.ts < 6 * 60 * 60 * 1000
  ) {
    res.json({ styles: recommendedStylesCache.styles });
    return;
  }

  const styleConfigs = [
    { id: 'rock', label: 'Rock', queries: ['rock', 'rock español'] },
    { id: 'pop', label: 'Pop y Éxitos', queries: ['pop', 'pop español exitos'] },
    { id: 'urbano', label: 'Urbano y Hip-Hop', queries: ['rap hip hop', 'urbano español'] },
    { id: 'indie', label: 'Indie y Alternativo', queries: ['indie', 'indie español'] },
    { id: 'electronica', label: 'Electrónica y Dance', queries: ['electronica', 'electronic dance'] },
    { id: 'latino', label: 'Latino y Reguetón', queries: ['reggaeton', 'exitos latinos'] },
    { id: 'metal', label: 'Heavy y Metal', queries: ['metal', 'heavy metal rock'] },
    { id: 'acustico', label: 'Acústico, Jazz y Relax', queries: ['jazz chill', 'acoustic chill'] },
  ];

  const isSeasonalNoise = (title: string) =>
    /\b(christmas|weihnacht|navidad|no[eë]l|xmas|holiday|feliz navidad)\b/i.test(title);

  try {
    const styles = await Promise.all(
      styleConfigs.map(async (cfg) => {
        const responses = await Promise.all(
          cfg.queries.map((q) =>
            fetchDeezerJson<{
              data?: Array<{
                id?: number;
                title?: string;
                nb_tracks?: number;
                picture_big?: string;
                picture_medium?: string;
                user?: { name?: string };
              }>;
            }>(
              `https://api.deezer.com/search/playlist?q=${encodeURIComponent(q)}&limit=30`,
              3500,
            ),
          ),
        );

        const combined = responses
          .flatMap((dz) => dz?.data ?? [])
          .filter(
            (p) =>
              Boolean(p.id && p.title) &&
              (p.nb_tracks || 0) >= 12 &&
              Boolean(p.picture_big || p.picture_medium) &&
              !isSeasonalNoise(p.title || ''),
          )
          .sort((a, b) => (b.nb_tracks || 0) - (a.nb_tracks || 0));

        const seenIds = new Set<number>();
        const seenNames = new Set<string>();
        const playlists: Array<{
          id: string;
          name: string;
          owner: string;
          coverUrl: string;
          trackCount: number;
        }> = [];
        for (const p of combined) {
          if (!p.id || !p.title || seenIds.has(p.id)) continue;
          const cover = p.picture_big || p.picture_medium || '';
          if (!cover) continue;
          const normTitle = normalizeMatchKey(p.title);
          if (!normTitle || seenNames.has(normTitle)) continue;
          seenIds.add(p.id);
          seenNames.add(normTitle);
          playlists.push({
            id: `dz_pl_${p.id}`,
            name: p.title,
            owner: p.user?.name || 'Comunidad',
            coverUrl: cover,
            trackCount: p.nb_tracks || 0,
          });
          if (playlists.length >= 6) break;
        }
        return {
          id: cfg.id,
          label: cfg.label,
          playlists,
        };
      }),
    );

    const nonEmpty = styles.filter((s) => s.playlists.length > 0);
    if (nonEmpty.length > 0) {
      recommendedStylesCache.ts = Date.now();
      recommendedStylesCache.styles = nonEmpty;
    }
    res.json({ styles: nonEmpty });
  } catch {
    res.json({ styles: recommendedStylesCache.styles });
  }
});

// Hydrate any searched public playlist dynamically so clicking it opens its real tracks
app.get('/api/catalog/playlist/:id', async (req, res) => {
  const rawId = req.params['id'] || '';
  const cleanId = rawId.replace(/^dz_pl_/, '');
  if (!/^\d{1,20}$/.test(cleanId)) {
    res.status(400).json({ error: 'ID de playlist inválido' });
    return;
  }

  try {
    const [pl, tracksPage] = await Promise.all([
      fetchDeezerJson<{
        id?: number;
        title?: string;
        description?: string;
        picture_big?: string;
        creator?: { name?: string };
        tracks?: { data?: Array<Parameters<typeof normalizeDeezerTrack>[0]> };
      }>(`https://api.deezer.com/playlist/${cleanId}`, 4000),
      fetchDeezerJson<{
        data?: Array<Parameters<typeof normalizeDeezerTrack>[0]>;
      }>(`https://api.deezer.com/playlist/${cleanId}/tracks?limit=100`, 4000),
    ]);

    if (!pl) {
      res.status(404).json({ error: 'Playlist no encontrada' });
      return;
    }

    const rawTracks =
      (tracksPage?.data?.length ?? 0) >= (pl.tracks?.data?.length ?? 0)
        ? tracksPage?.data ?? []
        : pl.tracks?.data ?? [];

    const tracks: NormalizedTrack[] = [];
    for (const t of rawTracks) {
      const norm = normalizeDeezerTrack(t, {
        title: pl.title,
        coverUrl: pl.picture_big,
      });
      if (norm) tracks.push(norm);
    }

    res.json({
      playlist: {
        id: `dz_pl_${cleanId}`,
        name: pl.title || 'Playlist',
        description: pl.description || 'Playlist pública',
        coverUrl: pl.picture_big || tracks[0]?.coverUrl || '',
        spotifyOwner: pl.creator?.name || 'Comunidad',
        source: 'spotify',
        tracks,
      },
    });
  } catch (err) {
    console.error('Playlist lookup error:', err);
    res.status(500).json({ error: 'No se pudo cargar la playlist.' });
  }
});

// Latest releases from followed artists and within the user's musical styles
app.post('/api/catalog/new-releases', async (req, res) => {
  const body = (req.body || {}) as {
    artists?: unknown;
    styles?: unknown;
    artistRefs?: unknown;
  };

  const parsedRefs: FollowedArtistRef[] = [];
  const seenRefKeys = new Set<string>();
  if (Array.isArray(body.artistRefs)) {
    for (const entry of body.artistRefs) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      if (name.length <= 1) continue;
      const key = normalizeMatchKey(name);
      if (!key || seenRefKeys.has(key)) continue;
      seenRefKeys.add(key);
      parsedRefs.push({
        name,
        id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 60) : undefined,
        genres: Array.isArray(obj.genres)
          ? obj.genres.filter((g): g is string => typeof g === 'string' && g.trim().length > 0).slice(0, 5)
          : undefined,
        knownTitles: Array.isArray(obj.knownTitles)
          ? obj.knownTitles.filter((t): t is string => typeof t === 'string' && t.trim().length > 1).slice(0, 12)
          : undefined,
      });
      if (parsedRefs.length >= 10) break;
    }
  }

  const rawArtists = Array.isArray(body.artists)
    ? body.artists
        .filter((a): a is string => typeof a === 'string' && a.trim().length > 1)
        .map((a) => a.trim())
        .slice(0, 10)
    : [];

  for (const name of rawArtists) {
    const key = normalizeMatchKey(name);
    if (!key || seenRefKeys.has(key)) continue;
    seenRefKeys.add(key);
    parsedRefs.push({ name });
    if (parsedRefs.length >= 10) break;
  }

  const rawStyles = Array.isArray(body.styles)
    ? body.styles
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 1)
        .map((s) => s.trim())
        .slice(0, 5)
    : [];

  if (parsedRefs.length === 0 && rawStyles.length === 0) {
    res.json({ items: [] });
    return;
  }

  const refsFingerprint = parsedRefs
    .map(
      (r) =>
        `${normalizeMatchKey(r.name)}#${r.id || ''}:${(r.knownTitles || [])
          .slice(0, 3)
          .map(normalizeMatchKey)
          .join(',')}`,
    )
    .sort()
    .join('|');
  const cacheKey = `${refsFingerprint}::${rawStyles
    .map(normalizeMatchKey)
    .sort()
    .join('|')}`;
  const cached = newReleasesCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) {
    res.json({ items: cached.items });
    return;
  }

  const DEEZER_GENRE_STYLE: Record<number, string> = {
    152: 'Rock',
    132: 'Pop',
    85: 'Indie',
    116: 'Urbano',
    106: 'Electrónica',
    113: 'Dance',
    464: 'Metal',
    466: 'Acústico',
    129: 'Jazz',
    197: 'Latino',
    144: 'Reggae',
    165: 'R&B',
  };

  const STYLE_SEARCH_MAP: Array<{ match: RegExp; label: string; query: string }> = [
    { match: /rock|punk|grunge/i, label: 'Rock', query: 'rock español' },
    { match: /indie|alternativ/i, label: 'Indie', query: 'indie español' },
    { match: /pop|balada|cantautor/i, label: 'Pop', query: 'pop español' },
    { match: /metal|heavy|thrash|hard rock/i, label: 'Metal', query: 'heavy metal' },
    { match: /urban|rap|hip/i, label: 'Urbano', query: 'rap urbano español' },
    { match: /electr|dance|house|techno/i, label: 'Electrónica', query: 'electronic dance' },
    { match: /latin|reggaet|salsa|cumbia|mestiz/i, label: 'Latino', query: 'musica latina' },
    { match: /ac[uú]stic|folk|jazz|chill|relax/i, label: 'Acústico y Jazz', query: 'acoustic jazz' },
  ];

  const resolveStyleMeta = (input: string): { label: string; query: string } => {
    for (const entry of STYLE_SEARCH_MAP) {
      if (entry.match.test(input)) return { label: entry.label, query: entry.query };
    }
    return { label: input, query: input };
  };

  const scoreKnownTitleOverlap = (candidateTitles: string[], knownTitles?: string[]): number => {
    if (!knownTitles || knownTitles.length === 0 || candidateTitles.length === 0) return 0;
    const knownKeys = new Set<string>();
    for (const kt of knownTitles) {
      const k1 = normalizeMatchKey(kt);
      const k2 = normalizeMatchKey(stripEditionTags(kt));
      if (k1.length >= 3) knownKeys.add(k1);
      if (k2.length >= 3) knownKeys.add(k2);
    }
    if (knownKeys.size === 0) return 0;

    let matches = 0;
    const seenMatched = new Set<string>();
    for (const ct of candidateTitles) {
      const c1 = normalizeMatchKey(ct);
      const c2 = normalizeMatchKey(stripEditionTags(ct));
      for (const kk of knownKeys) {
        if (seenMatched.has(kk)) continue;
        if (
          c1 === kk ||
          c2 === kk ||
          (kk.length >= 6 && c2.length >= 6 && (c2.includes(kk) || kk.includes(c2)))
        ) {
          matches += 1;
          seenMatched.add(kk);
          break;
        }
      }
    }
    return matches;
  };

  const scoreGenreOverlap = (candidateGenres: string[], artistGenres?: string[]): number => {
    if (!artistGenres || artistGenres.length === 0 || candidateGenres.length === 0) return 0;
    const normArtist = artistGenres.map((g) => normalizeMatchKey(g)).filter(Boolean);
    let score = 0;
    for (const cg of candidateGenres) {
      const ncg = normalizeMatchKey(cg);
      if (!ncg) continue;
      if (normArtist.some((ag) => ag === ncg || ag.includes(ncg) || ncg.includes(ag))) {
        score += 1;
      }
    }
    return score;
  };

  const currentYear = new Date().getFullYear();
  const inferredStyles = new Set<string>();
  for (const s of rawStyles) inferredStyles.add(s);

  const followedItems: NewReleaseItem[] = [];
  const styleItems: NewReleaseItem[] = [];
  const seenKey = new Set<string>();

  const pushUnique = (target: NewReleaseItem[], item: NewReleaseItem) => {
    if (!item.title || !item.artist || !item.coverUrl) return;
    const key = `${normalizeMatchKey(item.title)}::${normalizeMatchKey(item.artist)}`;
    if (!key || seenKey.has(key)) return;
    seenKey.add(key);
    target.push(item);
  };

  type DzAlbumRow = {
    id?: number;
    title?: string;
    cover_big?: string;
    cover_medium?: string;
    release_date?: string;
    record_type?: string;
    genre_id?: number;
  };

  const emitDeezerAlbums = (
    dzArtistName: string,
    rows: DzAlbumRow[],
  ): number => {
    const sorted = rows
      .filter((a) => Boolean(a.id && a.title && a.release_date))
      .sort((a, b) => (b.release_date || '').localeCompare(a.release_date || ''));
    let picked = 0;
    for (const al of sorted) {
      if (al.genre_id && DEEZER_GENRE_STYLE[al.genre_id]) {
        inferredStyles.add(DEEZER_GENRE_STYLE[al.genre_id]);
      }
      const rt = classifyReleaseType({
        title: al.title || '',
        dzRecordType: al.record_type,
      });
      const year = al.release_date ? Number(al.release_date.slice(0, 4)) : undefined;
      pushUnique(followedItems, {
        id: String(al.id),
        title: al.title || '',
        artist: dzArtistName,
        coverUrl: al.cover_big || al.cover_medium || '',
        releaseDate: al.release_date || '',
        year: year && !Number.isNaN(year) ? year : undefined,
        recordType: rt,
        styleLabel: 'Sigues a este artista',
        sourceType: 'followed',
      });
      picked += 1;
      if (picked >= 2) break;
    }
    return picked;
  };

  try {
    // 1) Fetch latest releases for each followed artist with strict identity / homonym verification
    await Promise.all(
      parsedRefs.map(async (ref) => {
        const artistName = ref.name;
        const explicitId = ref.id || '';

        // 1A. Direct ID resolution when followed artist ID was captured from profile
        if (explicitId.startsWith('yt_ar_')) {
          const ytCat = await buildYouTubeMusicArtistCatalog(explicitId);
          if (ytCat) {
            const relName = ytCat.artist.name || artistName;
            for (const al of ytCat.albums.slice(0, 2)) {
              const yr = al.year;
              pushUnique(followedItems, {
                id: al.id,
                title: al.name,
                artist: al.artist || relName,
                coverUrl: al.coverUrl,
                releaseDate: al.releaseDate || (yr ? `${yr}-01-01` : ''),
                year: yr,
                recordType: al.recordType || 'album',
                styleLabel: 'Sigues a este artista',
                sourceType: 'followed',
              });
            }
            if (ytCat.albums.length === 0) {
              for (const tr of ytCat.tracks.slice(0, 2)) {
                pushUnique(followedItems, {
                  id: tr.id,
                  title: tr.title,
                  artist: tr.artist || relName,
                  coverUrl: tr.coverUrl,
                  releaseDate: tr.year ? `${tr.year}-01-01` : '',
                  year: tr.year,
                  recordType: 'single',
                  styleLabel: 'Sigues a este artista',
                  sourceType: 'followed',
                });
              }
            }
            return;
          }
        }

        if (explicitId.startsWith('sp_ar_')) {
          const spCat = await fetchSpotifyEmbedArtist(explicitId.replace(/^sp_ar_/, ''));
          if (spCat) {
            for (const al of spCat.albums.slice(0, 2)) {
              pushUnique(followedItems, {
                id: al.id,
                title: al.name,
                artist: al.artist || spCat.artist.name || artistName,
                coverUrl: al.coverUrl,
                releaseDate: al.releaseDate || (al.year ? `${al.year}-01-01` : ''),
                year: al.year,
                recordType: al.recordType || 'album',
                styleLabel: 'Sigues a este artista',
                sourceType: 'followed',
              });
            }
            if (spCat.albums.length === 0) {
              for (const tr of spCat.tracks.slice(0, 2)) {
                pushUnique(followedItems, {
                  id: tr.id,
                  title: tr.title,
                  artist: tr.artist || spCat.artist.name || artistName,
                  coverUrl: tr.coverUrl,
                  releaseDate: tr.year ? `${tr.year}-01-01` : '',
                  year: tr.year,
                  recordType: 'single',
                  styleLabel: 'Sigues a este artista',
                  sourceType: 'followed',
                });
              }
            }
            return;
          }
        }

        if (explicitId.startsWith('it_ar_')) {
          const itId = explicitId.replace(/^it_ar_/, '');
          const itLookup = await fetchItunesJson<{
            results?: Array<{
              wrapperType?: string;
              collectionId?: number;
              collectionName?: string;
              artistName?: string;
              artworkUrl100?: string;
              releaseDate?: string;
              primaryGenreName?: string;
              trackCount?: number;
            }>;
          }>(`https://itunes.apple.com/lookup?id=${encodeURIComponent(itId)}&entity=album&limit=25`, 3500);
          const itRows = (itLookup?.results ?? [])
            .filter((r) => r.wrapperType === 'collection' && r.collectionId && r.collectionName)
            .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));
          let pickedItExplicit = 0;
          for (const al of itRows.slice(0, 2)) {
            if (al.primaryGenreName) inferredStyles.add(al.primaryGenreName);
            const rel = (al.releaseDate || '').slice(0, 10);
            const year = rel ? Number(rel.slice(0, 4)) : undefined;
            pushUnique(followedItems, {
              id: `it_al_${al.collectionId}`,
              title: al.collectionName || '',
              artist: al.artistName || artistName,
              coverUrl: (al.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
              releaseDate: rel,
              year: year && !Number.isNaN(year) ? year : undefined,
              recordType: classifyReleaseType({
                title: al.collectionName || '',
                dzTrackCount: al.trackCount,
              }),
              styleLabel: 'Sigues a este artista',
              sourceType: 'followed',
            });
            pickedItExplicit += 1;
          }
          if (pickedItExplicit > 0) return;
        }

        if (/^\d+$/.test(explicitId)) {
          const [dzArtistMeta, dzAlbums] = await Promise.all([
            fetchDeezerJson<{ id?: number; name?: string }>(
              `https://api.deezer.com/artist/${explicitId}`,
              3000,
            ),
            fetchDeezerJson<{ data?: DzAlbumRow[] }>(
              `https://api.deezer.com/artist/${explicitId}/albums?limit=25`,
              3500,
            ),
          ]);
          const resolvedName = dzArtistMeta?.name || artistName;
          const picked = emitDeezerAlbums(resolvedName, dzAlbums?.data ?? []);
          if (picked > 0) return;
        }

        // 1B. Name-based resolution with homonym disambiguation via knownTitles & genres
        const hasKnownTitles = (ref.knownTitles?.length ?? 0) > 0;
        const dzSearch = await fetchDeezerJson<{
          data?: Array<{ id?: number; name?: string; nb_fan?: number }>;
        }>(
          `https://api.deezer.com/search/artist?q=${encodeURIComponent(artistName)}&limit=10`,
          3200,
        );
        const targetNorm = normalizeMatchKey(artistName);
        const dzCandidates = (dzSearch?.data ?? [])
          .filter((c) => Boolean(c.id && c.name) && artistNamesMatch(c.name!, artistName))
          .sort((a, b) => {
            const aExact = normalizeMatchKey(a.name || '') === targetNorm ? 1 : 0;
            const bExact = normalizeMatchKey(b.name || '') === targetNorm ? 1 : 0;
            if (bExact !== aExact) return bExact - aExact;
            return (b.nb_fan || 0) - (a.nb_fan || 0);
          });

        if (dzCandidates.length > 0) {
          const inspectPool = dzCandidates.slice(0, dzCandidates.length > 1 || hasKnownTitles ? 4 : 1);
          const candidatePayloads = await Promise.all(
            inspectPool.map(async (cand) => {
              const [albumsRes, topRes] = await Promise.all([
                fetchDeezerJson<{ data?: DzAlbumRow[] }>(
                  `https://api.deezer.com/artist/${cand.id}/albums?limit=${hasKnownTitles ? 40 : 20}`,
                  3500,
                ),
                hasKnownTitles || inspectPool.length > 1
                  ? fetchDeezerJson<{ data?: Array<{ title?: string; album?: { title?: string } }> }>(
                      `https://api.deezer.com/artist/${cand.id}/top?limit=20`,
                      3000,
                    )
                  : Promise.resolve(null),
              ]);
              const alRows = albumsRes?.data ?? [];
              const candTitles = [
                ...alRows.map((a) => a.title || ''),
                ...(topRes?.data ?? []).flatMap((t) => [t.title || '', t.album?.title || '']),
              ].filter(Boolean);
              const overlap = scoreKnownTitleOverlap(candTitles, ref.knownTitles);
              const candGenres = alRows
                .map((a) => (a.genre_id ? DEEZER_GENRE_STYLE[a.genre_id] || '' : ''))
                .filter(Boolean);
              const genreScore = scoreGenreOverlap(candGenres, ref.genres);
              const exactBonus = normalizeMatchKey(cand.name || '') === targetNorm ? 1 : 0;
              return { cand, alRows, overlap, genreScore, exactBonus };
            }),
          );

          candidatePayloads.sort(
            (a, b) =>
              b.overlap - a.overlap ||
              b.genreScore - a.genreScore ||
              b.exactBonus - a.exactBonus ||
              (b.cand.nb_fan || 0) - (a.cand.nb_fan || 0),
          );

          const best = candidatePayloads[0];
          // Reject Deezer homonym if user has known songs/albums for this artist that have zero overlap on Deezer
          const deezerHomonymRejected = hasKnownTitles && best.overlap === 0;
          if (!deezerHomonymRejected && best.alRows.length > 0) {
            const picked = emitDeezerAlbums(best.cand.name || artistName, best.alRows);
            if (picked > 0) return;
          }
        }

        // Fallback to iTunes (ES + US), grouping by artistId to avoid mixing homonyms
        let pickedIt = 0;
        for (const country of ['es', 'us'] as const) {
          const it = await fetchItunesJson<{
            results?: Array<{
              artistId?: number;
              collectionId?: number;
              collectionName?: string;
              artistName?: string;
              artworkUrl100?: string;
              releaseDate?: string;
              primaryGenreName?: string;
              trackCount?: number;
            }>;
          }>(
            `https://itunes.apple.com/search?term=${encodeURIComponent(
              artistName,
            )}&entity=album&attribute=artistTerm&country=${country}&limit=25`,
            3200,
          );
          const matchingRows = (it?.results ?? []).filter(
            (r) =>
              r.collectionId &&
              r.collectionName &&
              r.artistName &&
              artistNamesMatch(r.artistName, artistName),
          );
          if (matchingRows.length === 0) continue;

          // Group by iTunes artistId when distinct homonym artists exist
          const byArtistId = new Map<string, typeof matchingRows>();
          for (const row of matchingRows) {
            const gid = row.artistId ? String(row.artistId) : normalizeMatchKey(row.artistName || artistName);
            const bucket = byArtistId.get(gid) ?? [];
            bucket.push(row);
            byArtistId.set(gid, bucket);
          }

          const scoredGroups = Array.from(byArtistId.values()).map((rows) => {
            const titles = rows.map((r) => r.collectionName || '');
            const genres = rows.map((r) => r.primaryGenreName || '').filter(Boolean);
            const overlap = scoreKnownTitleOverlap(titles, ref.knownTitles);
            const genreScore = scoreGenreOverlap(genres, ref.genres);
            return { rows, overlap, genreScore };
          });
          scoredGroups.sort((a, b) => b.overlap - a.overlap || b.genreScore - a.genreScore);

          const chosenGroup = scoredGroups[0];
          if (!chosenGroup) continue;
          if (hasKnownTitles && chosenGroup.overlap === 0 && scoredGroups.length > 1) {
            continue;
          }
          // If knownTitles was provided and doesn't match iTunes albums either, let's check YTM before accepting an unverified homonym
          if (hasKnownTitles && chosenGroup.overlap === 0 && (!ref.genres?.length || chosenGroup.genreScore === 0)) {
            break;
          }

          const itSorted = [...chosenGroup.rows].sort((a, b) =>
            (b.releaseDate || '').localeCompare(a.releaseDate || ''),
          );
          for (const al of itSorted.slice(0, 2)) {
            if (al.primaryGenreName) inferredStyles.add(al.primaryGenreName);
            const rel = (al.releaseDate || '').slice(0, 10);
            const year = rel ? Number(rel.slice(0, 4)) : undefined;
            pushUnique(followedItems, {
              id: `it_al_${al.collectionId}`,
              title: al.collectionName || '',
              artist: al.artistName || artistName,
              coverUrl: (al.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
              releaseDate: rel,
              year: year && !Number.isNaN(year) ? year : undefined,
              recordType: classifyReleaseType({
                title: al.collectionName || '',
                dzTrackCount: al.trackCount,
              }),
              styleLabel: 'Sigues a este artista',
              sourceType: 'followed',
            });
            pickedIt += 1;
          }
          if (pickedIt > 0) break;
        }
        if (pickedIt > 0) return;

        // Fallback to YouTube Music / Topic channel, verifying homonym via knownTitles
        const [ytArtists, ytChannels] = await Promise.all([
          searchYouTubeMusicArtists(artistName),
          searchYouTubeChannelsForMusic(artistName),
        ]);
        const ytMatching = [...ytArtists, ...ytChannels].filter((a) =>
          artistNamesMatch(a.name, artistName),
        );
        if (ytMatching.length > 0) {
          const ytCats = await Promise.all(
            ytMatching.slice(0, hasKnownTitles ? 3 : 1).map((cand) => buildYouTubeMusicArtistCatalog(cand.id)),
          );
          const scoredYt = ytCats
            .filter((cat): cat is NonNullable<typeof cat> => Boolean(cat))
            .map((cat) => {
              const titles = [
                ...cat.albums.map((a) => a.name),
                ...cat.tracks.map((t) => t.title),
              ];
              return {
                cat,
                overlap: scoreKnownTitleOverlap(titles, ref.knownTitles),
              };
            })
            .sort((a, b) => b.overlap - a.overlap);

          const bestYt = scoredYt[0]?.cat;
          if (bestYt) {
            for (const al of bestYt.albums.slice(0, 2)) {
              const yr = al.year;
              pushUnique(followedItems, {
                id: al.id,
                title: al.name,
                artist: al.artist || artistName,
                coverUrl: al.coverUrl,
                releaseDate: al.releaseDate || (yr ? `${yr}-01-01` : ''),
                year: yr,
                recordType: al.recordType || 'album',
                styleLabel: 'Sigues a este artista',
                sourceType: 'followed',
              });
            }
            if (bestYt.albums.length === 0) {
              for (const tr of bestYt.tracks.slice(0, 2)) {
                pushUnique(followedItems, {
                  id: tr.id,
                  title: tr.title,
                  artist: tr.artist || artistName,
                  coverUrl: tr.coverUrl,
                  releaseDate: tr.year ? `${tr.year}-01-01` : '',
                  year: tr.year,
                  recordType: 'single',
                  styleLabel: 'Sigues a este artista',
                  sourceType: 'followed',
                });
              }
            }
          }
        }
      }),
    );

    // 2) Only fetch style/RSS releases when styles were explicitly requested!
    if (rawStyles.length > 0) {
      const activeStyleSeeds = Array.from(inferredStyles).slice(0, 4);
      const styleQueries = activeStyleSeeds.map(resolveStyleMeta);
      const seenQueries = new Set<string>();
      const uniqueStyleQueries = styleQueries.filter((sq) => {
        if (seenQueries.has(sq.query)) return false;
        seenQueries.add(sq.query);
        return true;
      });

      await Promise.all([
        ...uniqueStyleQueries.slice(0, 3).map(async (sq) => {
          const it = await fetchItunesJson<{
            results?: Array<{
              collectionId?: number;
              collectionName?: string;
              artistName?: string;
              artworkUrl100?: string;
              releaseDate?: string;
              primaryGenreName?: string;
              trackCount?: number;
            }>;
          }>(
            `https://itunes.apple.com/search?term=${encodeURIComponent(
              sq.query,
            )}&entity=album&country=es&limit=18`,
            3500,
          );
          const recent = (it?.results ?? [])
            .filter((r) => {
              if (!r.collectionId || !r.collectionName || !r.artistName) return false;
              if (/various artists|varios artistas/i.test(r.artistName)) return false;
              const yr = Number((r.releaseDate || '').slice(0, 4));
              return !Number.isNaN(yr) && yr >= currentYear - 2;
            })
            .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));

          for (const al of recent.slice(0, 4)) {
            const rel = (al.releaseDate || '').slice(0, 10);
            const yr = rel ? Number(rel.slice(0, 4)) : undefined;
            pushUnique(styleItems, {
              id: `it_al_${al.collectionId}`,
              title: al.collectionName || '',
              artist: al.artistName || '',
              coverUrl: (al.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
              releaseDate: rel,
              year: yr && !Number.isNaN(yr) ? yr : undefined,
              recordType: classifyReleaseType({
                title: al.collectionName || '',
                dzTrackCount: al.trackCount,
              }),
              styleLabel: sq.label,
              sourceType: 'style',
            });
          }
        }),
        // Also check Apple Music ES top releases RSS for genuine recent chart releases
        fetchItunesJson<{
          feed?: {
            entry?: Array<{
              id?: { attributes?: { ['im:id']?: string } };
              ['im:name']?: { label?: string };
              ['im:artist']?: { label?: string };
              ['im:image']?: Array<{ label?: string }>;
              ['im:releaseDate']?: { label?: string };
              category?: { attributes?: { label?: string } };
            }>;
          };
        }>('https://itunes.apple.com/es/rss/topalbums/limit=25/json', 3500).then((rss) => {
          const entries = (rss?.feed?.entry ?? [])
            .filter((e) => {
              const artist = e['im:artist']?.label || '';
              if (/varios artistas|various artists/i.test(artist)) return false;
              const yr = Number((e['im:releaseDate']?.label || '').slice(0, 4));
              return !Number.isNaN(yr) && yr >= currentYear - 1;
            })
            .sort((a, b) =>
              (b['im:releaseDate']?.label || '').localeCompare(a['im:releaseDate']?.label || ''),
            );
          for (const e of entries.slice(0, 6)) {
            const cid = e.id?.attributes?.['im:id'];
            const imgs = e['im:image'] ?? [];
            const cover = imgs[imgs.length - 1]?.label || imgs[0]?.label || '';
            const rel = (e['im:releaseDate']?.label || '').slice(0, 10);
            const yr = rel ? Number(rel.slice(0, 4)) : undefined;
            const genre = e.category?.attributes?.label || 'Novedad';
            if (!cid) continue;
            pushUnique(styleItems, {
              id: `it_al_${cid}`,
              title: e['im:name']?.label || '',
              artist: e['im:artist']?.label || '',
              coverUrl: cover.replace(/\/\d+x\d+bb/, '/600x600bb'),
              releaseDate: rel,
              year: yr && !Number.isNaN(yr) ? yr : undefined,
              recordType: classifyReleaseType({ title: e['im:name']?.label || '' }),
              styleLabel: genre,
              sourceType: 'style',
            });
          }
        }),
      ]);
    }

    followedItems.sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
    styleItems.sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));

    const items = (rawStyles.length === 0 ? followedItems : [...followedItems, ...styleItems]).slice(0, 18);
    if (items.length > 0) {
      if (newReleasesCache.size > 40) {
        const oldestKey = newReleasesCache.keys().next().value;
        if (oldestKey) newReleasesCache.delete(oldestKey);
      }
      newReleasesCache.set(cacheKey, { ts: Date.now(), items });
    }
    res.json({ items });
  } catch (err) {
    console.error('New releases error:', err);
    res.json({ items: cached?.items ?? [] });
  }
});

// =============================================================================
// LIVE RADIO STATIONS (Radio Browser API + SSRF-hardened audio stream proxy)
// =============================================================================
interface RadioDialEntry {
  freq: string;
  city: string;
}

interface RadioStationItem {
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

interface CuratedSpanishStation extends RadioStationItem {
  aliases: string[];
  searchTags: string[];
}

const SPANISH_FM_STATIONS: CuratedSpanishStation[] = [
  {
    id: 'radio_es_rockfm',
    name: 'Rock FM',
    aliases: ['rockfm', 'rock fm espana', 'cope rock fm'],
    streamUrl: 'https://rockfm-cope-rrcast.flumotion.com/cope/rockfm-low.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.rockfm.fm&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Rock', 'Classic Rock', 'Clásicos'],
    searchTags: ['rock', '80s', 'classic rock', 'clásicos'],
    bitrate: 96,
    codec: 'MP3',
    homepage: 'https://www.rockfm.fm',
    dials: [
      { freq: '101.7', city: 'Madrid' },
      { freq: '101.6', city: 'Madrid Norte' },
      { freq: '89.8', city: 'Barcelona' },
      { freq: '93.1', city: 'Valencia' },
      { freq: '93.0', city: 'Sevilla' },
      { freq: '104.8', city: 'Bilbao' },
      { freq: '89.7', city: 'Zaragoza' },
      { freq: '101.1', city: 'Málaga' },
      { freq: '100.0', city: 'Marbella' },
      { freq: '90.4', city: 'Alicante' },
      { freq: '90.2', city: 'Murcia' },
      { freq: '104.7', city: 'Palma' },
      { freq: '105.9', city: 'Vigo' },
    ],
  },
  {
    id: 'radio_es_los40',
    name: 'LOS40',
    aliases: ['los 40', 'los40', 'los 40 principales', '40 principales'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/LOS40.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://los40.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Pop', 'Éxitos', 'Top 40'],
    searchTags: ['pop', 'hits', 'top40'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://los40.com',
    dials: [
      { freq: '93.9', city: 'Madrid' },
      { freq: '93.9', city: 'Barcelona' },
      { freq: '94.2', city: 'Valencia' },
      { freq: '97.1', city: 'Sevilla' },
      { freq: '95.3', city: 'Zaragoza' },
      { freq: '89.5', city: 'Bilbao' },
      { freq: '102.8', city: 'Málaga' },
      { freq: '91.3', city: 'Murcia' },
      { freq: '91.0', city: 'Alicante' },
      { freq: '94.1', city: 'Palma' },
      { freq: '90.9', city: 'Valladolid' },
    ],
  },
  {
    id: 'radio_es_cadena100',
    name: 'Cadena 100',
    aliases: ['cadena100', 'cadena cien', 'c100'],
    streamUrl: 'http://cadena100-streamers-mp3.flumotion.com/cope/cadena100.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.cadena100.es&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Pop', 'Variedad', 'Éxitos'],
    searchTags: ['pop', 'hits', 'rock'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.cadena100.es',
    dials: [
      { freq: '99.5', city: 'Madrid' },
      { freq: '100.0', city: 'Barcelona' },
      { freq: '99.0', city: 'Valencia' },
      { freq: '105.5', city: 'Sevilla' },
      { freq: '97.9', city: 'Zaragoza' },
      { freq: '103.7', city: 'Bilbao' },
      { freq: '89.4', city: 'Málaga' },
      { freq: '89.7', city: 'Murcia' },
      { freq: '95.6', city: 'Alicante' },
      { freq: '97.6', city: 'Palma' },
      { freq: '88.5', city: 'Valladolid' },
    ],
  },
  {
    id: 'radio_es_kissfm',
    name: 'Kiss FM',
    aliases: ['kissfm', 'kiss fm espana'],
    streamUrl: 'https://bbkissfm.kissfmradio.cires21.com/bbkissfm.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.kissfm.es&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['80s & 90s', 'Pop', 'Clásicos'],
    searchTags: ['80s', 'pop', 'oldies', 'classic'],
    bitrate: 64,
    codec: 'MP3',
    homepage: 'https://www.kissfm.es',
    dials: [
      { freq: '102.7', city: 'Madrid' },
      { freq: '95.5', city: 'Barcelona' },
      { freq: '101.7', city: 'Valencia' },
      { freq: '100.3', city: 'Sevilla' },
      { freq: '105.8', city: 'Zaragoza' },
      { freq: '99.7', city: 'Bilbao' },
      { freq: '90.1', city: 'Málaga' },
      { freq: '96.7', city: 'Murcia' },
      { freq: '89.2', city: 'Alicante' },
      { freq: '89.5', city: 'Palma' },
      { freq: '99.4', city: 'Valladolid' },
    ],
  },
  {
    id: 'radio_es_europafm',
    name: 'Europa FM',
    aliases: ['europafm', 'europa fm espana'],
    streamUrl: 'https://one.cloudstreaming.eu/proxy/europa/stream',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.europafm.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Pop', 'Éxitos', 'Actualidad'],
    searchTags: ['pop', 'hits', 'electronic'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.europafm.com',
    dials: [
      { freq: '91.0', city: 'Madrid' },
      { freq: '94.9', city: 'Barcelona' },
      { freq: '103.2', city: 'Valencia' },
      { freq: '89.2', city: 'Sevilla' },
      { freq: '100.5', city: 'Zaragoza' },
      { freq: '98.4', city: 'Bilbao' },
      { freq: '96.3', city: 'Málaga' },
      { freq: '92.4', city: 'Murcia' },
      { freq: '93.9', city: 'Alicante' },
      { freq: '91.2', city: 'Palma' },
      { freq: '94.4', city: 'Valladolid' },
    ],
  },
  {
    id: 'radio_es_los40classic',
    name: 'LOS40 Classic',
    aliases: ['los 40 classic', 'm80', 'los40 classic'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/LOS40_CLASSIC.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://los40.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['80s', 'Pop Rock', 'Clásicos'],
    searchTags: ['80s', 'rock', 'pop', 'classic'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://los40.com',
    dials: [
      { freq: '89.0', city: 'Madrid' },
      { freq: '90.5', city: 'Barcelona' },
      { freq: '96.1', city: 'Valencia' },
      { freq: '94.8', city: 'Sevilla' },
      { freq: '90.5', city: 'Zaragoza' },
      { freq: '98.8', city: 'Bilbao' },
      { freq: '88.5', city: 'Málaga' },
    ],
  },
  {
    id: 'radio_es_cadenaser',
    name: 'Cadena SER',
    aliases: ['ser', 'cadena ser madrid', 'radio madrid'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/CADENASER.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://cadenaser.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Noticias', 'Actualidad', 'Deportes'],
    searchTags: ['news', 'noticias', 'talk', 'sports'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://cadenaser.com',
    dials: [
      { freq: '105.4', city: 'Madrid' },
      { freq: '96.9', city: 'Barcelona' },
      { freq: '103.5', city: 'Barcelona SER+' },
      { freq: '100.4', city: 'Valencia' },
      { freq: '103.2', city: 'Sevilla' },
      { freq: '93.5', city: 'Zaragoza' },
      { freq: '93.2', city: 'Bilbao' },
      { freq: '103.4', city: 'Málaga' },
      { freq: '103.9', city: 'Murcia' },
      { freq: '91.7', city: 'Alicante' },
      { freq: '103.2', city: 'Palma' },
      { freq: '99.5', city: 'Valladolid' },
    ],
  },
  {
    id: 'radio_es_cope',
    name: 'COPE',
    aliases: ['cadena cope', 'cope nacional', 'cope madrid'],
    streamUrl: 'https://net1-cope-rrcast.flumotion.com/cope/net1-low.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.cope.es&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Noticias', 'Actualidad', 'Deportes'],
    searchTags: ['news', 'noticias', 'talk', 'sports'],
    bitrate: 96,
    codec: 'MP3',
    homepage: 'https://www.cope.es',
    dials: [
      { freq: '106.3', city: 'Madrid' },
      { freq: '99.9', city: 'Madrid Norte' },
      { freq: '102.0', city: 'Barcelona' },
      { freq: '93.4', city: 'Valencia' },
      { freq: '99.6', city: 'Sevilla' },
      { freq: '97.5', city: 'Zaragoza' },
      { freq: '97.8', city: 'Bilbao' },
      { freq: '89.8', city: 'Málaga' },
      { freq: '89.2', city: 'Murcia' },
      { freq: '89.6', city: 'Alicante' },
      { freq: '99.2', city: 'Palma' },
      { freq: '104.5', city: 'Valladolid' },
    ],
  },
  {
    id: 'radio_es_ondacero',
    name: 'Onda Cero',
    aliases: ['ondacero', 'onda cero nacional', 'onda cero madrid'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/OCAAC_SC',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.ondacero.es&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Noticias', 'Actualidad', 'Magacín'],
    searchTags: ['news', 'noticias', 'talk', 'sports'],
    bitrate: 128,
    codec: 'AAC',
    homepage: 'https://www.ondacero.es',
    dials: [
      { freq: '98.0', city: 'Madrid' },
      { freq: '97.6', city: 'Madrid Centro' },
      { freq: '93.5', city: 'Barcelona' },
      { freq: '101.2', city: 'Valencia' },
      { freq: '95.9', city: 'Sevilla' },
      { freq: '99.4', city: 'Zaragoza' },
      { freq: '101.5', city: 'Bilbao' },
      { freq: '90.8', city: 'Málaga' },
      { freq: '97.7', city: 'Murcia' },
      { freq: '106.5', city: 'Alicante' },
      { freq: '95.1', city: 'Palma' },
      { freq: '105.2', city: 'Valladolid' },
    ],
  },
  {
    id: 'radio_es_rner3',
    name: 'RNE Radio 3',
    aliases: ['radio 3', 'radio3', 'rne 3', 'rtve radio 3'],
    streamUrl: 'https://dispatcher.rndfnk.com/crtve/rner3/main/mp3/high',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.rtve.es/play/radio/radio-3/&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Indie', 'Alternativa', 'Rock'],
    searchTags: ['indie', 'rock', 'electronic', 'jazz', 'alternative'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.rtve.es/play/radio/radio-3/',
    dials: [
      { freq: '93.2', city: 'Madrid' },
      { freq: '95.8', city: 'Madrid Sierra' },
      { freq: '99.2', city: 'Barcelona' },
      { freq: '95.1', city: 'Valencia' },
      { freq: '98.8', city: 'Sevilla' },
      { freq: '102.1', city: 'Bilbao' },
      { freq: '106.2', city: 'Zaragoza' },
    ],
  },
  {
    id: 'radio_es_rne1',
    name: 'RNE Radio Nacional',
    aliases: ['rne', 'rne 1', 'rne1', 'radio nacional', 'radio 1'],
    streamUrl: 'https://dispatcher.rndfnk.com/crtve/rne1/main/mp3/high',
    coverUrl: 'https://img2.rtve.es/a/3893534/square/?h=320',
    country: 'España',
    countryCode: 'ES',
    tags: ['Noticias', 'Generalista', 'RNE'],
    searchTags: ['news', 'noticias', 'talk'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.rtve.es/play/radio/radio-nacional/',
    dials: [
      { freq: '88.2', city: 'Madrid' },
      { freq: '88.3', city: 'Barcelona' },
      { freq: '90.5', city: 'Valencia' },
      { freq: '91.2', city: 'Sevilla' },
      { freq: '100.7', city: 'Bilbao' },
      { freq: '94.5', city: 'Zaragoza' },
    ],
  },
  {
    id: 'radio_es_cadenadial',
    name: 'Cadena Dial',
    aliases: ['cadenadial', 'dial'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/CADENADIAL.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.cadenadial.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Pop Español', 'Latino', 'Baladas'],
    searchTags: ['pop', 'latin', 'latino'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.cadenadial.com',
    dials: [
      { freq: '91.7', city: 'Madrid' },
      { freq: '99.4', city: 'Barcelona' },
      { freq: '98.4', city: 'Valencia' },
      { freq: '102.4', city: 'Sevilla' },
      { freq: '97.1', city: 'Zaragoza' },
      { freq: '92.7', city: 'Bilbao' },
      { freq: '91.4', city: 'Málaga' },
      { freq: '88.4', city: 'Murcia' },
      { freq: '93.2', city: 'Alicante' },
      { freq: '98.4', city: 'Palma' },
      { freq: '100.4', city: 'Valladolid' },
    ],
  },
  {
    id: 'radio_es_melodiafm',
    name: 'Melodía FM',
    aliases: ['melodia fm', 'melodiafm'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/MELODIAFMAAC_SC',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.melodia-fm.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['80s & 90s', 'Soft Pop', 'Clásicos'],
    searchTags: ['80s', 'pop', 'oldies'],
    bitrate: 128,
    codec: 'AAC',
    homepage: 'https://www.melodia-fm.com',
    dials: [
      { freq: '94.6', city: 'Madrid' },
      { freq: '106.8', city: 'Madrid Centro' },
      { freq: '88.7', city: 'Barcelona' },
      { freq: '90.9', city: 'Valencia' },
      { freq: '106.5', city: 'Sevilla' },
    ],
  },
  {
    id: 'radio_es_megastar',
    name: 'MegaStar FM',
    aliases: ['megastarfm', 'mega star'],
    streamUrl: 'http://flucast-bl05.flumotion.com/cope/megastar.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.megastar.fm&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Pop', 'Dance', 'Éxitos'],
    searchTags: ['pop', 'electronic', 'hits'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.megastar.fm',
    dials: [
      { freq: '100.7', city: 'Madrid' },
      { freq: '100.3', city: 'Madrid Sierra' },
      { freq: '92.0', city: 'Valencia' },
      { freq: '105.8', city: 'Sevilla' },
      { freq: '100.0', city: 'Murcia' },
    ],
  },
  {
    id: 'radio_es_hitfm',
    name: 'Hit FM',
    aliases: ['hitfm', 'hit fm espana'],
    streamUrl: 'https://hitfm.kissfmradio.cires21.com/hitfm.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.hitfm.es&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Pop', 'Éxitos', 'Internacional'],
    searchTags: ['pop', 'hits', 'electronic'],
    bitrate: 64,
    codec: 'MP3',
    homepage: 'https://www.hitfm.es',
    dials: [
      { freq: '89.9', city: 'Madrid' },
      { freq: '101.7', city: 'Valencia' },
      { freq: '90.9', city: 'Sevilla' },
    ],
  },
  {
    id: 'radio_es_los40urban',
    name: 'LOS40 Urban',
    aliases: ['los 40 urban', 'ke buena', '40 urban'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/LOS40_URBAN.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://los40.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Urbano', 'Latino', 'Reggaetón'],
    searchTags: ['latin', 'latino', 'urban', 'pop'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://los40.com',
    dials: [
      { freq: '103.9', city: 'Madrid' },
      { freq: '92.0', city: 'Zaragoza' },
      { freq: '95.7', city: 'Valencia' },
      { freq: '104.7', city: 'Sevilla' },
      { freq: '94.1', city: 'Málaga' },
    ],
  },
  {
    id: 'radio_es_los40dance',
    name: 'LOS40 Dance',
    aliases: ['los 40 dance', 'maxima fm', '40 dance'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/LOS40_DANCE.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://los40.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Electrónica', 'Dance', 'House'],
    searchTags: ['electronic', 'dance', 'house'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://los40.com',
    dials: [
      { freq: '92.0', city: 'Zaragoza' },
      { freq: '96.0', city: 'Pontevedra' },
    ],
  },
  {
    id: 'radio_es_radiole',
    name: 'Radiolé',
    aliases: ['radiole', 'radio ole'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/RADIOLE.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.radiole.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Flamenco', 'Copla', 'Latino'],
    searchTags: ['latin', 'latino', 'pop'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.radiole.com',
    dials: [
      { freq: '92.4', city: 'Madrid' },
      { freq: '96.0', city: 'Barcelona' },
      { freq: '101.5', city: 'Sevilla' },
      { freq: '104.2', city: 'Valencia' },
    ],
  },
  {
    id: 'radio_es_radiomarca',
    name: 'Radio Marca',
    aliases: ['marca', 'radio marca nacional'],
    streamUrl:
      'https://playerservices.streamtheworld.com/api/livestream-redirect/RADIOMARCA_NACIONAL.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.marca.com/radio.html&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Deportes', 'Fútbol', 'Actualidad'],
    searchTags: ['news', 'sports', 'noticias'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.marca.com/radio.html',
    dials: [
      { freq: '103.5', city: 'Madrid' },
      { freq: '89.1', city: 'Barcelona' },
      { freq: '98.7', city: 'Valencia' },
      { freq: '94.0', city: 'Sevilla' },
    ],
  },
  {
    id: 'radio_es_esradio',
    name: 'esRadio',
    aliases: ['es radio', 'esradio madrid'],
    streamUrl: 'https://libertaddigital-radio-live1.flumotion.com/libertaddigital/ld-live1-low.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://esradio.libertaddigital.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Noticias', 'Debate', 'Actualidad'],
    searchTags: ['news', 'noticias', 'talk'],
    bitrate: 64,
    codec: 'MP3',
    homepage: 'https://esradio.libertaddigital.com',
    dials: [
      { freq: '99.1', city: 'Madrid' },
      { freq: '90.5', city: 'Valencia' },
      { freq: '106.9', city: 'Sevilla' },
    ],
  },
  {
    id: 'radio_es_rne5',
    name: 'RNE Radio 5',
    aliases: ['radio 5', 'rne5', 'radio5', 'rne 5 todo noticias'],
    streamUrl: 'https://dispatcher.rndfnk.com/crtve/rne5/main/mp3/high',
    coverUrl: 'https://img2.rtve.es/a/3893534/square/?h=320',
    country: 'España',
    countryCode: 'ES',
    tags: ['Noticias', 'Todo Noticias', 'RNE'],
    searchTags: ['news', 'noticias', 'talk'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.rtve.es/play/radio/radio-5/',
    dials: [
      { freq: '90.3', city: 'Madrid' },
      { freq: '91.0', city: 'Barcelona' },
      { freq: '88.2', city: 'Valencia' },
      { freq: '90.0', city: 'Sevilla' },
    ],
  },
  {
    id: 'radio_es_rne_clasica',
    name: 'RNE Radio Clásica',
    aliases: ['radio clasica', 'rne clasica', 'radio 2'],
    streamUrl: 'https://dispatcher.rndfnk.com/crtve/rnerc/main/mp3/high',
    coverUrl: 'https://img2.rtve.es/a/3893534/square/?h=320',
    country: 'España',
    countryCode: 'ES',
    tags: ['Clásica', 'Jazz', 'Cultura'],
    searchTags: ['jazz', 'classical', 'clasica'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.rtve.es/play/radio/radio-clasica/',
    dials: [
      { freq: '96.5', city: 'Madrid' },
      { freq: '93.0', city: 'Barcelona' },
      { freq: '106.6', city: 'Valencia' },
      { freq: '93.7', city: 'Sevilla' },
    ],
  },
  {
    id: 'radio_es_rac1',
    name: 'RAC1',
    aliases: ['rac 1'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/RAC_1.mp3',
    coverUrl: 'https://www.rac1.cat/apple-touch-icon-120x120.png',
    country: 'España',
    countryCode: 'ES',
    tags: ['Noticias', 'Catalunya', 'Deportes'],
    searchTags: ['news', 'noticias', 'sports', 'talk'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.rac1.cat',
    dials: [
      { freq: '87.7', city: 'Barcelona' },
      { freq: '100.1', city: 'Girona' },
      { freq: '99.7', city: 'Tarragona' },
      { freq: '90.3', city: 'Lleida' },
    ],
  },
  {
    id: 'radio_es_rac105',
    name: 'RAC105',
    aliases: ['rac 105'],
    streamUrl: 'https://playerservices.streamtheworld.com/api/livestream-redirect/RAC105.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.rac105.cat&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Pop', 'Éxitos', 'Catalunya'],
    searchTags: ['pop', 'hits'],
    bitrate: 128,
    codec: 'MP3',
    homepage: 'https://www.rac105.cat',
    dials: [
      { freq: '105.0', city: 'Barcelona' },
      { freq: '91.9', city: 'Girona' },
      { freq: '93.3', city: 'Tarragona' },
      { freq: '101.3', city: 'Lleida' },
    ],
  },
  {
    id: 'radio_es_catradio',
    name: 'Catalunya Ràdio',
    aliases: ['catalunya radio', 'catradio'],
    streamUrl: 'https://shoutcast.ccma.cat/ccma/catalunyaradioHD.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.3cat.cat/catradio/&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Noticias', 'Catalunya', 'Actualidad'],
    searchTags: ['news', 'noticias', 'talk'],
    bitrate: 128,
    codec: 'AAC',
    homepage: 'https://www.3cat.cat/catradio/',
    dials: [
      { freq: '102.8', city: 'Barcelona' },
      { freq: '102.2', city: 'Girona' },
      { freq: '102.5', city: 'Tarragona' },
      { freq: '100.7', city: 'Lleida' },
    ],
  },
  {
    id: 'radio_es_flaixfm',
    name: 'Flaix FM',
    aliases: ['flaix', 'flaixfm'],
    streamUrl: 'https://stream.flaixfm.cat/icecast',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.flaixfm.cat&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Electrónica', 'Dance', 'Urbano'],
    searchTags: ['electronic', 'dance', 'latin'],
    bitrate: 128,
    codec: 'AAC',
    homepage: 'https://www.flaixfm.cat',
    dials: [
      { freq: '105.7', city: 'Barcelona' },
      { freq: '99.6', city: 'Girona' },
      { freq: '101.8', city: 'Tarragona' },
      { freq: '104.1', city: 'Lleida' },
    ],
  },
  {
    id: 'radio_es_flaixbac',
    name: 'Radio Flaixbac',
    aliases: ['flaixbac'],
    streamUrl: 'https://stream.flaixbac.cat/icecast',
    coverUrl: 'https://flaixbac.cat/icons/icon-512x512.png',
    country: 'España',
    countryCode: 'ES',
    tags: ['Pop', 'Éxitos', 'Catalunya'],
    searchTags: ['pop', 'hits'],
    bitrate: 128,
    codec: 'AAC',
    homepage: 'https://www.flaixbac.cat',
    dials: [
      { freq: '106.1', city: 'Barcelona' },
      { freq: '100.7', city: 'Girona' },
      { freq: '101.0', city: 'Tarragona' },
      { freq: '95.3', city: 'Lleida' },
    ],
  },
  {
    id: 'radio_es_canalfiesta',
    name: 'Canal Fiesta Radio',
    aliases: ['canal fiesta', 'fiesta radio'],
    streamUrl: 'https://rtva-live-radio.flumotion.com/rtva/cfr.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.canalsur.es&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Pop Español', 'Andalucía', 'Latino'],
    searchTags: ['pop', 'latin', 'latino'],
    bitrate: 320,
    codec: 'MP3',
    homepage: 'https://www.canalsur.es',
    dials: [
      { freq: '103.9', city: 'Sevilla' },
      { freq: '105.8', city: 'Málaga' },
      { freq: '97.1', city: 'Granada' },
      { freq: '101.3', city: 'Córdoba' },
    ],
  },
  {
    id: 'radio_es_canalsur',
    name: 'Canal Sur Radio',
    aliases: ['canal sur', 'canalsur'],
    streamUrl: 'https://rtva-live-radio.flumotion.com/rtva/csr.mp3',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.canalsur.es&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Noticias', 'Andalucía', 'Actualidad'],
    searchTags: ['news', 'noticias', 'talk'],
    bitrate: 320,
    codec: 'MP3',
    homepage: 'https://www.canalsur.es',
    dials: [
      { freq: '105.1', city: 'Sevilla' },
      { freq: '104.6', city: 'Málaga' },
      { freq: '104.9', city: 'Granada' },
      { freq: '103.6', city: 'Córdoba' },
    ],
  },
  {
    id: 'radio_es_locafm',
    name: 'Loca FM',
    aliases: ['locafm', 'loca fm live'],
    streamUrl: 'http://s3.we4stream.com:8045/liv',
    coverUrl:
      'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://www.locafm.com&size=256',
    country: 'España',
    countryCode: 'ES',
    tags: ['Electrónica', 'Dance', 'Techno'],
    searchTags: ['electronic', 'dance', 'techno'],
    bitrate: 160,
    codec: 'MP3',
    homepage: 'https://www.locafm.com',
    dials: [
      { freq: '96.0', city: 'Madrid' },
      { freq: '103.7', city: 'Salamanca' },
      { freq: '101.0', city: 'Zaragoza' },
    ],
  },
];

function formatRadioDialLabel(
  dials?: RadioDialEntry[],
  preferredDial?: string | null,
  preferredCity?: string | null,
): string | undefined {
  if (!dials || dials.length === 0) return undefined;
  const ordered = [...dials].sort((a, b) => {
    const aCity = preferredCity && normalizeMatchKey(a.city).includes(preferredCity) ? 2 : 0;
    const bCity = preferredCity && normalizeMatchKey(b.city).includes(preferredCity) ? 2 : 0;
    const aFreq =
      preferredDial &&
      (a.freq === preferredDial ||
        Math.abs(Number.parseFloat(a.freq) - Number.parseFloat(preferredDial)) <= 0.15)
        ? 4
        : 0;
    const bFreq =
      preferredDial &&
      (b.freq === preferredDial ||
        Math.abs(Number.parseFloat(b.freq) - Number.parseFloat(preferredDial)) <= 0.15)
        ? 4
        : 0;
    return bFreq + bCity - (aFreq + aCity);
  });
  return ordered
    .slice(0, 3)
    .map((d) => `${d.freq} FM ${d.city}`)
    .join(' · ');
}

interface ParsedRadioQuery {
  raw: string;
  dialToken: string | null;
  dialNum: number | null;
  textQuery: string;
}

function parseRadioSearchQuery(rawInput: string): ParsedRadioQuery {
  const raw = rawInput.trim();
  if (!raw) return { raw: '', dialToken: null, dialNum: null, textQuery: '' };

  const cleaned = raw
    .replace(/(\d+),(\d+)/g, '$1.$2')
    .replace(/\b(?:fm|am|mhz|hz|dial)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Detect FM dial numbers (either decimals like 101.7 / 93.9 or FM band integers 87..108)
  const decimalMatch = cleaned.match(/\b(\d{2,3}\.\d{1,2})\b/);
  let dialToken: string | null = null;
  let dialNum: number | null = null;
  let textWithoutDial = cleaned;

  if (decimalMatch) {
    dialToken = decimalMatch[1];
    dialNum = Number.parseFloat(dialToken);
    textWithoutDial = cleaned.replace(decimalMatch[0], ' ').replace(/\s+/g, ' ').trim();
  } else {
    const intMatch = cleaned.match(/^\s*(\d{2,3})\s*(?:[\p{L}\s]*)$/u);
    if (intMatch) {
      const candidate = Number.parseInt(intMatch[1], 10);
      if (candidate >= 87 && candidate <= 108) {
        dialToken = intMatch[1];
        dialNum = candidate;
        textWithoutDial = cleaned.replace(intMatch[1], ' ').replace(/\s+/g, ' ').trim();
      }
    }
  }

  return {
    raw,
    dialToken,
    dialNum,
    textQuery: normalizeMatchKey(textWithoutDial),
  };
}

function curatedStationMatchesTag(st: CuratedSpanishStation, tag: string): boolean {
  if (!tag || tag === 'all') return true;
  const t = tag.toLowerCase();
  return st.searchTags.some((stTag) => stTag === t || stTag.includes(t));
}

function scoreCuratedStation(
  st: CuratedSpanishStation,
  parsed: ParsedRadioQuery,
): { score: number; matchedDial: string | null; matchedCity: string | null } {
  if (!parsed.raw) return { score: 10, matchedDial: null, matchedCity: null };

  let score = 0;
  let matchedDial: string | null = null;
  let matchedCity: string | null = null;

  const fullNorm = normalizeMatchKey(parsed.raw);
  const fullCompact = fullNorm.replace(/\s+/g, '');
  const stNameNorm = normalizeMatchKey(st.name);
  const stNameCompact = stNameNorm.replace(/\s+/g, '');

  // Name & alias matching
  const nameCandidates = [stNameNorm, ...st.aliases.map(normalizeMatchKey)];
  if (fullCompact) {
    for (const cand of nameCandidates) {
      const candCompact = cand.replace(/\s+/g, '');
      if (cand === fullNorm || candCompact === fullCompact) {
        score = Math.max(score, 200);
      } else if (cand.startsWith(fullNorm) || candCompact.startsWith(fullCompact)) {
        score = Math.max(score, 150);
      } else if (cand.includes(fullNorm) || candCompact.includes(fullCompact)) {
        score = Math.max(score, 110);
      }
    }
  }

  // Dial / frequency matching
  if (parsed.dialToken && parsed.dialNum !== null && st.dials) {
    for (const d of st.dials) {
      const dNum = Number.parseFloat(d.freq);
      if (d.freq === parsed.dialToken || dNum === parsed.dialNum) {
        score = Math.max(score, 180);
        matchedDial = d.freq;
        matchedCity = normalizeMatchKey(d.city);
      } else if (parsed.dialToken.includes('.') && Math.abs(dNum - parsed.dialNum) <= 0.12) {
        // Adjacent 0.1 MHz tolerance (e.g., searching 101.8 in Madrid finds 101.7 Rock FM)
        if (score < 90) {
          score = Math.max(score, 85);
          matchedDial = d.freq;
        }
      } else if (!parsed.dialToken.includes('.') && Math.floor(dNum) === parsed.dialNum) {
        if (score < 80) {
          score = Math.max(score, 75);
          matchedDial = d.freq;
        }
      }
    }
  }

  // City / tag text matching (e.g. "valencia", "93.1 valencia", "rock valencia")
  if (parsed.textQuery && st.dials) {
    const cityWords = parsed.textQuery.split(' ').filter((w) => w.length >= 3);
    for (const word of cityWords) {
      const cityHit = st.dials.find((d) => normalizeMatchKey(d.city).includes(word));
      if (cityHit) {
        matchedCity = normalizeMatchKey(cityHit.city);
        score += score > 0 ? 45 : 65;
      } else if (
        stNameNorm.includes(word) ||
        stNameCompact.includes(word) ||
        st.tags.some((tg) => normalizeMatchKey(tg).includes(word)) ||
        st.searchTags.some((tg) => normalizeMatchKey(tg).includes(word))
      ) {
        score += 45;
      }
    }
  }

  return { score, matchedDial, matchedCity };
}

function findMatchingCuratedDials(stationName: string): RadioDialEntry[] | undefined {
  const norm = normalizeMatchKey(stationName);
  const compact = norm.replace(/\s+/g, '');
  for (const st of SPANISH_FM_STATIONS) {
    const stCompact = normalizeMatchKey(st.name).replace(/\s+/g, '');
    if (compact.includes(stCompact)) {
      return st.dials;
    }
    for (const alias of st.aliases) {
      const aliasCompact = normalizeMatchKey(alias).replace(/\s+/g, '');
      if (aliasCompact.length >= 4 && compact.includes(aliasCompact)) {
        return st.dials;
      }
    }
  }
  return undefined;
}

const radioStationsCache = new Map<string, { ts: number; stations: RadioStationItem[] }>();

function isPrivateOrDisallowedIp(ip: string): boolean {
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) {
    const v4 = ip.slice(7);
    if (net.isIPv4(v4)) return isPrivateOrDisallowedIp(v4);
  }
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === '::' || norm === '::1') return true;
    if (norm.startsWith('fe80:') || norm.startsWith('fc') || norm.startsWith('fd')) return true;
    return false;
  }
  return true;
}

async function assertSafePublicAudioUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocolo no permitido');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Credenciales no permitidas en URL');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    throw new Error('Host no permitido');
  }
  if (net.isIP(host)) {
    if (isPrivateOrDisallowedIp(host)) throw new Error('IP privada no permitida');
    return parsed;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records.length || records.some((r) => isPrivateOrDisallowedIp(r.address))) {
    throw new Error('Destino de red no permitido');
  }
  return parsed;
}

app.get('/api/radio/stations', async (req, res) => {
  const q = typeof req.query['q'] === 'string' ? req.query['q'].trim().slice(0, 100) : '';
  const tag = typeof req.query['tag'] === 'string' ? req.query['tag'].trim().slice(0, 40) : '';
  const country =
    typeof req.query['country'] === 'string'
      ? req.query['country'].trim().toUpperCase().slice(0, 4)
      : 'ES';

  const cacheKey = `v2::${country}::${tag.toLowerCase()}::${q.toLowerCase()}`;
  const cached = radioStationsCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 10 * 60 * 1000) {
    res.json({ stations: cached.stations });
    return;
  }

  const parsedQuery = parseRadioSearchQuery(q);

  // 1) Curated Spanish FM directory (supports station names, cities & dial frequencies)
  const curatedMatches: Array<{ station: RadioStationItem; score: number }> = [];
  if (country === 'ES' || (country === 'ALL' && parsedQuery.dialToken)) {
    for (const st of SPANISH_FM_STATIONS) {
      if (!curatedStationMatchesTag(st, tag)) continue;
      if (!q) {
        curatedMatches.push({
          score: 10,
          station: {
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
            dialLabel: formatRadioDialLabel(st.dials),
          },
        });
      } else {
        const { score, matchedDial, matchedCity } = scoreCuratedStation(st, parsedQuery);
        if (score > 0) {
          curatedMatches.push({
            score,
            station: {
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
              dialLabel: formatRadioDialLabel(st.dials, matchedDial, matchedCity),
            },
          });
        }
      }
    }
    curatedMatches.sort((a, b) => b.score - a.score);
  }

  const mirrors = [
    'https://de1.api.radio-browser.info',
    'https://at1.api.radio-browser.info',
    'https://fi1.api.radio-browser.info',
  ];

  type RbStation = {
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
    hls?: number;
  };

  async function queryRadioBrowser(searchName: string, useCountry: string | null): Promise<RbStation[]> {
    const params = new URLSearchParams({
      limit: '45',
      order: 'votes',
      reverse: 'true',
      hidebroken: 'true',
    });
    if (searchName) params.set('name', searchName);
    if (tag && tag !== 'all') params.set('tag', tag);
    if (useCountry && useCountry !== 'ALL') {
      params.set('countrycode', useCountry);
    }

    for (const host of mirrors) {
      try {
        const resp = await fetch(`${host}/json/stations/search?${params.toString()}`, {
          headers: { 'User-Agent': 'SonoraMusicPlayer/1.0' },
          signal: AbortSignal.timeout(3500),
        });
        if (!resp.ok) continue;
        const data = (await resp.json()) as RbStation[];
        if (Array.isArray(data) && data.length > 0) return data;
      } catch {
        // Try next mirror
      }
    }
    return [];
  }

  // 2) Query Radio Browser (preserve countrycode=ES when ES tab is active!)
  const rbSearchName = parsedQuery.dialToken || q;
  const rbPrimary = await queryRadioBrowser(rbSearchName, country === 'ES' ? 'ES' : null);

  let rawList = rbPrimary;
  if (rawList.length === 0 && q && !parsedQuery.dialToken) {
    const compactQ = q.replace(/\s+/g, '');
    if (compactQ !== q) {
      rawList = await queryRadioBrowser(compactQ, country === 'ES' ? 'ES' : null);
    }
  }
  // If user searched a non-dial station name in Spain tab with 0 ES matches, widen to global fallback
  if (rawList.length === 0 && curatedMatches.length === 0 && q && !parsedQuery.dialToken && country === 'ES') {
    rawList = await queryRadioBrowser(q, null);
  }

  const seenStreams = new Set<string>();
  const seenNames = new Set<string>();
  const stations: RadioStationItem[] = [];

  for (const item of curatedMatches) {
    const st = item.station;
    const compactName = normalizeMatchKey(st.name).replace(/\s+/g, '');
    if (!compactName || seenNames.has(compactName)) continue;
    seenStreams.add(st.streamUrl);
    seenNames.add(compactName);
    stations.push(st);
  }

  for (const s of rawList) {
    if (!s.name || s.hls === 1) continue;
    const rawStream = (s.url_resolved || s.url || '').trim();
    if (!/^https?:\/\//i.test(rawStream)) continue;
    if (/\.(m3u8|pls)(\?|$)/i.test(rawStream)) continue;
    const cleanName = s.name.replace(/\s+/g, ' ').trim();
    const compactName = normalizeMatchKey(cleanName).replace(/\s+/g, '');
    if (!compactName || seenStreams.has(rawStream) || seenNames.has(compactName)) continue;
    seenStreams.add(rawStream);
    seenNames.add(compactName);

    const parsedTags = (s.tags || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 3);

    const matchedDials =
      (s.countrycode || country) === 'ES' ? findMatchingCuratedDials(cleanName) : undefined;
    const dialMatchInName = cleanName.match(/(\d{2,3}[.,]\d{1,2})\s*(?:fm|mhz)?/i)?.[1]?.replace(',', '.');
    const dialLabel =
      formatRadioDialLabel(matchedDials, parsedQuery.dialToken, parsedQuery.textQuery) ||
      (dialMatchInName ? `${dialMatchInName} FM` : undefined);

    stations.push({
      id: `radio_${s.stationuuid || sanitizeSafeId(cleanName, 'st')}`,
      name: cleanName.slice(0, 120),
      streamUrl: rawStream,
      coverUrl:
        s.favicon && /^https?:\/\//i.test(s.favicon)
          ? s.favicon
          : '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
      country: s.country || 'España',
      countryCode: s.countrycode || 'ES',
      tags: parsedTags,
      bitrate: typeof s.bitrate === 'number' ? s.bitrate : 128,
      codec: s.codec || 'MP3',
      ...(s.homepage ? { homepage: s.homepage } : {}),
      ...(matchedDials ? { dials: matchedDials } : {}),
      ...(dialLabel ? { dialLabel } : {}),
    });
    if (stations.length >= 42) break;
  }

  if (stations.length > 0) {
    if (radioStationsCache.size > 60) {
      const oldest = radioStationsCache.keys().next().value;
      if (oldest) radioStationsCache.delete(oldest);
    }
    radioStationsCache.set(cacheKey, { ts: Date.now(), stations });
  }
  res.json({ stations });
});

app.get('/api/radio/stream', async (req, res) => {
  const rawUrl = typeof req.query['url'] === 'string' ? req.query['url'].trim() : '';
  if (!rawUrl || rawUrl.length > 1000) {
    res.status(400).json({ error: 'URL de emisora inválida' });
    return;
  }

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    let targetUrl = await assertSafePublicAudioUrl(rawUrl);
    let upstream: Response | null = null;

    for (let hop = 0; hop < 4; hop += 1) {
      upstream = await fetch(targetUrl.toString(), {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'SonoraRadio/1.0',
          Accept: '*/*',
        },
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        const loc = upstream.headers.get('location');
        await upstream.body?.cancel().catch(() => undefined);
        if (!loc) break;
        targetUrl = await assertSafePublicAudioUrl(new URL(loc, targetUrl).toString());
        continue;
      }
      break;
    }

    if (!upstream || !upstream.ok || !upstream.body) {
      res.status(502).json({ error: 'Emisora no disponible' });
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'audio/mpeg';
    if (contentType.includes('text/html')) {
      await upstream.body.cancel().catch(() => undefined);
      res.status(502).json({ error: 'Stream de audio inválido' });
      return;
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store');
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);

    const nodeStream = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
    nodeStream.on('error', () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    nodeStream.pipe(res);
  } catch (err) {
    if ((err as Error).name !== 'AbortError' && !res.headersSent) {
      res.status(400).json({ error: 'No se pudo conectar con la emisora' });
    }
  }
});

// =============================================================================
// PODCASTS (iTunes Podcasts Directory & Episodes + RSS Fallback)
// =============================================================================
interface PodcastShowItem {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  genre: string;
  episodeCount?: number;
}

interface PodcastEpisodeItem {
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

const podcastSearchCache = new Map<string, { ts: number; podcasts: PodcastShowItem[] }>();
const podcastDetailCache = new Map<
  string,
  { ts: number; podcast: PodcastShowItem; episodes: PodcastEpisodeItem[] }
>();

function parseRssDurationMs(raw?: string): number {
  if (!raw) return 1800000;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const parts = trimmed.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 1800000;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 1800000;
}

app.get('/api/podcasts/search', async (req, res) => {
  const q = typeof req.query['q'] === 'string' ? req.query['q'].trim().slice(0, 120) : '';
  const genre = typeof req.query['genre'] === 'string' ? req.query['genre'].trim().slice(0, 60) : '';
  const cacheKey = `${genre.toLowerCase()}::${q.toLowerCase()}`;
  const cached = podcastSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) {
    res.json({ podcasts: cached.podcasts });
    return;
  }

  try {
    const podcasts: PodcastShowItem[] = [];
    if (!q && (!genre || genre === 'all')) {
      const rss = await fetchItunesJson<{
        feed?: {
          entry?: Array<{
            id?: { attributes?: { ['im:id']?: string } };
            ['im:name']?: { label?: string };
            ['im:artist']?: { label?: string };
            ['im:image']?: Array<{ label?: string }>;
            category?: { attributes?: { label?: string } };
          }>;
        };
      }>('https://itunes.apple.com/es/rss/toppodcasts/limit=32/json', 4000);

      for (const e of rss?.feed?.entry ?? []) {
        const pid = e.id?.attributes?.['im:id'];
        const title = e['im:name']?.label?.trim();
        if (!pid || !title) continue;
        const imgs = e['im:image'] ?? [];
        const cover = (imgs[imgs.length - 1]?.label || imgs[0]?.label || '').replace(
          /\/\d+x\d+bb/,
          '/600x600bb',
        );
        podcasts.push({
          id: pid,
          title,
          author: e['im:artist']?.label?.trim() || 'Podcast',
          coverUrl: cover,
          genre: e.category?.attributes?.label || 'Podcast',
        });
      }
    } else {
      const term = q && genre && genre !== 'all' ? `${q} ${genre}` : q || genre;
      const searchJson = await fetchItunesJson<{
        results?: Array<{
          collectionId?: number;
          collectionName?: string;
          artistName?: string;
          artworkUrl600?: string;
          artworkUrl100?: string;
          primaryGenreName?: string;
          trackCount?: number;
        }>;
      }>(
        `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=podcast&entity=podcast&country=ES&limit=30`,
        4000,
      );
      for (const r of searchJson?.results ?? []) {
        if (!r.collectionId || !r.collectionName) continue;
        podcasts.push({
          id: String(r.collectionId),
          title: r.collectionName,
          author: r.artistName || 'Podcast',
          coverUrl: r.artworkUrl600 || (r.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
          genre: r.primaryGenreName || 'Podcast',
          episodeCount: r.trackCount,
        });
      }
    }

    if (podcasts.length > 0) {
      if (podcastSearchCache.size > 60) {
        const oldest = podcastSearchCache.keys().next().value;
        if (oldest) podcastSearchCache.delete(oldest);
      }
      podcastSearchCache.set(cacheKey, { ts: Date.now(), podcasts });
    }
    res.json({ podcasts });
  } catch {
    res.json({ podcasts: cached?.podcasts ?? [] });
  }
});

app.get('/api/podcasts/:id', async (req, res) => {
  const pid = (req.params['id'] || '').trim();
  if (!/^\d{3,20}$/.test(pid)) {
    res.status(400).json({ error: 'ID de podcast inválido' });
    return;
  }

  const cached = podcastDetailCache.get(pid);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) {
    res.json({ podcast: cached.podcast, episodes: cached.episodes });
    return;
  }

  try {
    const lookup = await fetchItunesJson<{
      results?: Array<{
        kind?: string;
        wrapperType?: string;
        collectionId?: number;
        trackId?: number;
        collectionName?: string;
        trackName?: string;
        artistName?: string;
        artworkUrl600?: string;
        artworkUrl160?: string;
        artworkUrl100?: string;
        primaryGenreName?: string;
        feedUrl?: string;
        episodeUrl?: string;
        description?: string;
        shortDescription?: string;
        trackTimeMillis?: number;
        releaseDate?: string;
        trackCount?: number;
      }>;
    }>(
      `https://itunes.apple.com/lookup?id=${encodeURIComponent(pid)}&entity=podcastEpisode&country=ES&limit=50`,
      4500,
    );

    const rows = lookup?.results ?? [];
    const showRow = rows.find((r) => r.kind === 'podcast' || r.wrapperType === 'collection') ?? rows[0];
    if (!showRow) {
      res.status(404).json({ error: 'Podcast no encontrado' });
      return;
    }

    const podcast: PodcastShowItem = {
      id: pid,
      title: showRow.collectionName || showRow.trackName || 'Podcast',
      author: showRow.artistName || 'Creador',
      coverUrl:
        showRow.artworkUrl600 ||
        (showRow.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
      genre: showRow.primaryGenreName || 'Podcast',
      episodeCount: showRow.trackCount,
    };

    const episodes: PodcastEpisodeItem[] = [];
    for (const r of rows) {
      if (r.kind !== 'podcast-episode' || !r.episodeUrl || !r.trackName) continue;
      episodes.push({
        id: `pod_ep_${r.trackId || sanitizeSafeId(r.trackName, 'ep')}`,
        podcastId: pid,
        podcastTitle: podcast.title,
        author: podcast.author,
        title: r.trackName,
        description: (r.shortDescription || r.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
        audioUrl: r.episodeUrl,
        coverUrl: r.artworkUrl600 || r.artworkUrl160 || podcast.coverUrl,
        durationMs: Math.max(30000, r.trackTimeMillis || 1800000),
        releaseDate: (r.releaseDate || '').slice(0, 10),
        genre: podcast.genre,
      });
    }

    // RSS XML fallback when iTunes lookup omits episodes
    if (episodes.length === 0 && showRow.feedUrl && /^https?:\/\//i.test(showRow.feedUrl)) {
      try {
        const rssResp = await fetch(showRow.feedUrl, {
          headers: { 'User-Agent': 'SonoraPodcastPlayer/1.0' },
          signal: AbortSignal.timeout(4000),
        });
        if (rssResp.ok) {
          const xml = await rssResp.text();
          let idx = 0;
          for (const itemMatch of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
            const block = itemMatch[1];
            const encUrl =
              block.match(/<enclosure[^>]*url="([^"]+)"/i)?.[1] ||
              block.match(/<media:content[^>]*url="([^"]+)"/i)?.[1];
            const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
            if (!encUrl || !rawTitle || !/^https?:\/\//i.test(encUrl)) continue;
            const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || '';
            const rawDur = block.match(/<itunes:duration>([^<]+)<\/itunes:duration>/i)?.[1];
            const rawPub = block.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1];
            const parsedDate = rawPub ? new Date(rawPub) : null;
            const releaseDate =
              parsedDate && !Number.isNaN(parsedDate.getTime())
                ? parsedDate.toISOString().slice(0, 10)
                : '';

            episodes.push({
              id: `pod_ep_${pid}_${idx}`,
              podcastId: pid,
              podcastTitle: podcast.title,
              author: podcast.author,
              title: decodeXmlEntities(rawTitle),
              description: decodeXmlEntities(rawDesc).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
              audioUrl: decodeXmlEntities(encUrl),
              coverUrl: podcast.coverUrl,
              durationMs: parseRssDurationMs(rawDur),
              releaseDate,
              genre: podcast.genre,
            });
            idx += 1;
            if (episodes.length >= 40) break;
          }
        }
      } catch {
        // Ignore unreachable RSS feed
      }
    }

    if (episodes.length > 0) {
      if (podcastDetailCache.size > 50) {
        const oldest = podcastDetailCache.keys().next().value;
        if (oldest) podcastDetailCache.delete(oldest);
      }
      podcastDetailCache.set(pid, { ts: Date.now(), podcast, episodes });
    }
    res.json({ podcast, episodes });
  } catch (err) {
    console.error('Podcast detail error:', err);
    res.status(500).json({ error: 'No se pudieron cargar los episodios del podcast.' });
  }
});

// =============================================================================
// GITHUB REPOSITORY ZIP EXPORT (Pure Node zlib PKZIP archive + LEEME.md)
// =============================================================================
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: Array<{ name: string; data: Buffer; mtime: Date }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = computeCrc32(entry.data);
    const compressed = zlib.deflateRawSync(entry.data, { level: 6 });
    const useStore = compressed.length >= entry.data.length;
    const payload = useStore ? entry.data : compressed;
    const method = useStore ? 0 : 8;

    const d = entry.mtime;
    const dosTime =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((d.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((Math.max(1980, d.getFullYear()) - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

const ZIP_IGNORED_DIRS = new Set(['node_modules', 'dist', 'dev-dist', 'android', 'build', '.git', '.aistudio', 'coverage']);

async function collectRepoEntries(
  rootDir: string,
  relDir = '',
): Promise<Array<{ name: string; data: Buffer; mtime: Date }>> {
  const fullDir = relDir ? path.join(rootDir, relDir) : rootDir;
  const dirents = await fs.readdir(fullDir, { withFileTypes: true });
  const results: Array<{ name: string; data: Buffer; mtime: Date }> = [];

  for (const dirent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
    const name = dirent.name;
    const relPath = relDir ? `${relDir}/${name}` : name;

    if (dirent.isDirectory()) {
      if (ZIP_IGNORED_DIRS.has(name)) continue;
      const sub = await collectRepoEntries(rootDir, relPath);
      results.push(...sub);
      continue;
    }

    if (!dirent.isFile()) continue;
    if (
      name === '.DS_Store' ||
      name === 'firebase-applet-config.json' ||
      name.endsWith('.zip') ||
      name.endsWith('.apk') ||
      name.endsWith('.log')
    ) {
      continue;
    }
    if (name.startsWith('.env') && name !== '.env.example') continue;

    const absFile = path.join(fullDir, name);
    const [data, stat] = await Promise.all([fs.readFile(absFile), fs.stat(absFile)]);
    results.push({ name: `auralis-github/${relPath}`, data, mtime: stat.mtime });
  }

  return results;
}

app.get('/api/export/github-zip', async (_req, res) => {
  try {
    const rootDir = path.resolve('.');
    const entries = await collectRepoEntries(rootDir);
    const zipBuffer = buildZipBuffer(entries);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="auralis-github.zip"');
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.setHeader('Cache-Control', 'no-store');
    res.send(zipBuffer);
  } catch (err) {
    console.error('GitHub ZIP export error:', err);
    res.status(500).json({ error: 'No se pudo generar el archivo ZIP del proyecto.' });
  }
});

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }
  app.listen(port, '0.0.0.0', () => {
    console.log(`Auralis server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
