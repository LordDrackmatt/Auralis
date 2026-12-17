import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type {
  ArtistBioMetadata,
  FollowedArtistRef,
  LyricLine,
  PodcastEpisode,
  PodcastShow,
  ReleaseType,
  Track,
} from '../types/music';

export interface SearchArtistResult {
  id: string;
  name: string;
  coverUrl: string;
  monthlyListeners: number;
  genre?: string;
}

export interface SearchAlbumResult {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  year?: number;
  reissueYear?: number;
  recordType?: ReleaseType;
  releaseDate?: string;
}

export interface SearchPlaylistResult {
  id: string;
  name: string;
  owner: string;
  coverUrl: string;
  trackCount: number;
}

export interface RecommendedStyleGroup {
  id: string;
  label: string;
  playlists: SearchPlaylistResult[];
}

export interface NewReleaseItem {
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

export interface ImportedPlaylistPayload {
  id: string;
  spotifyId: string;
  name: string;
  description: string;
  coverUrl: string;
  spotifyOwner: string;
  source: 'spotify';
  tracks: Track[];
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
const UA_HEADER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

async function httpRequestText(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<{ ok: boolean; status: number; text: string; url: string }> {
  const { method = 'GET', headers = {}, body, timeoutMs = 4500, signal } = options;

  if (isNative()) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const reqHeaders: Record<string, string> = { ...headers };
      let dataPayload: unknown = undefined;
      if (body !== undefined) {
        if (
          reqHeaders['Content-Type']?.includes('application/json') ||
          reqHeaders['content-type']?.includes('application/json')
        ) {
          try {
            dataPayload = JSON.parse(body);
          } catch {
            dataPayload = body;
          }
        } else {
          dataPayload = body;
        }
      }
      const resp = await CapacitorHttp.request({
        url,
        method,
        headers: reqHeaders,
        data: dataPayload,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        responseType: 'text',
      });
      const text =
        typeof resp.data === 'string'
          ? resp.data
          : resp.data !== null && resp.data !== undefined
            ? JSON.stringify(resp.data)
            : '';
      return {
        ok: resp.status >= 200 && resp.status < 300,
        status: resp.status,
        text,
        url: resp.url || url,
      };
    } catch {
      return { ok: false, status: 0, text: '', url };
    }
  }

  try {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const mergedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const resp = await fetch(url, {
      method,
      headers,
      body,
      signal: mergedSignal,
    });
    const text = await resp.text();
    return {
      ok: resp.ok,
      status: resp.status,
      text,
      url: resp.url || url,
    };
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' && signal?.aborted) {
      throw err;
    }
    return { ok: false, status: 0, text: '', url };
  }
}

async function fetchJsonSafe<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<T | null> {
  const res = await httpRequestText(url, options);
  if (!res.ok) return null;
  const trimmed = res.text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

async function fetchDeezerJson<T>(
  url: string,
  timeoutMs = 4000,
  signal?: AbortSignal,
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await httpRequestText(url, { timeoutMs, signal });
    if (!res.ok) return null;
    const trimmed = res.text.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
      const parsed = JSON.parse(trimmed) as T & { error?: { code?: number; type?: string } };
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

async function fetchItunesJson<T>(
  url: string,
  timeoutMs = 3500,
  signal?: AbortSignal,
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await httpRequestText(url, { timeoutMs, signal });
    const trimmed = res.text.trim();
    if (!res.ok || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
      if (
        attempt === 0 &&
        (res.status === 403 || res.status === 429 || res.text.includes('Rate limit'))
      ) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      return null;
    }
    try {
      return JSON.parse(trimmed) as T;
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

// =============================================================================
// Shared normalization & classification helpers
// =============================================================================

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
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${cleaned || rand}`;
}

function parseValidYear(dateStr?: string | null): number | undefined {
  if (!dateStr) return undefined;
  const m = dateStr.match(/^(\d{4})/);
  if (!m) return undefined;
  const y = Number(m[1]);
  return y >= 1930 && y <= CURRENT_MAX_YEAR ? y : undefined;
}

function extractCopyrightYear(copyright?: string | null): number | undefined {
  if (!copyright) return undefined;
  const m =
    copyright.match(/(?:℗|\(P\)|©|\(C\))\s*(?:[a-zA-Z\s,.]*?)?(19\d{2}|20\d{2})/i) ??
    copyright.match(/\b(19\d{2}|20\d{2})\b/);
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

function isReissueEditionTitle(title: string): boolean {
  const nt = normalizeClassificationText(title);
  return /\b(remaster(?:ed)?|deluxe|collector'?s|anniversary|expanded|special\s+edition|edicion\s+especial|\d{4}\s+mix|remix)\b/.test(
    nt,
  );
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
  if (
    hasLiveTrackTitles(trackTitles) ||
    mbSecondaryTypes.includes('Live') ||
    isLiveTitleOrMeta(t, artistName, itNames)
  ) {
    return 'live';
  }
  if (mbSecondaryTypes.includes('Compilation') || isCompilationTitle(t, dzRecordType)) {
    return 'compile';
  }
  if (
    /\b(remixes|remix\s+album|remixed|canciones\s+sin\s+voz)\b/.test(nt) ||
    /\((?:instrumental|karaoke)\)$/.test(nt) ||
    mbSecondaryTypes.includes('Remix')
  ) {
    return 'remix';
  }
  if (trackCount === 1 || (trackCount === 2 && dzRecordType !== 'album')) {
    return 'single';
  }
  return 'album';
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

  const exactKey = normalizeMatchKey(title);
  const baseKey = normalizeMatchKey(stripEditionTags(title));
  const exactRows = itRows.filter((r) => normalizeMatchKey(r.collectionName || '') === exactKey);
  const baseRows = itRows.filter(
    (r) => normalizeMatchKey(stripEditionTags(r.collectionName || '')) === baseKey,
  );
  const candidates = baseRows.length > 0 ? baseRows : exactRows;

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
    extractCopyrightYear(exactItRow?.copyright) ?? parseValidYear(exactItRow?.releaseDate) ?? dzYear;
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

  return {
    year: verifiedYear,
    releaseDate: verifiedDate,
    reissueYear,
    label: dzLabel?.trim() || undefined,
    genres: Array.from(genresSet).slice(0, 3),
    copyright: (exactItRow?.copyright || earliestItRow?.copyright)?.trim() || undefined,
  };
}

interface DeezerTrackPayload {
  id?: number;
  title?: string;
  duration?: number;
  preview?: string;
  explicit_lyrics?: boolean;
  rank?: number;
  artist?: { id?: number; name?: string; picture_big?: string; picture_medium?: string };
  album?: { id?: number; title?: string; cover_big?: string; cover_medium?: string };
}

function normalizeDeezerTrack(
  item: DeezerTrackPayload,
  fallbackAlbum?: { id?: string; title?: string; coverUrl?: string },
): Track | null {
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
  const track: Track = {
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

// =============================================================================
// Client caches
// =============================================================================

const itunesArtistCache = new Map<string, { ts: number; rows: ItunesAlbumRow[] }>();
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
const wdAliasCache = new Map<string, { ts: number; label: string | null }>();
const mbArtistRgCache = new Map<string, { ts: number; map: Map<string, string[]> }>();
const mbAlbumCache = new Map<string, number | null>();
const artistBioCache = new Map<string, { ts: number; data: Omit<ArtistBioMetadata, 'name'> }>();
const lyricsCache = new Map<
  string,
  { ts: number; data: { synced: boolean; lines: LyricLine[]; plainLines: string[] } }
>();
const fullTrackCache = new Map<string, { ts: number; videoIds: string[] }>();
const searchCache = new Map<
  string,
  {
    ts: number;
    data: {
      tracks: Track[];
      artists: SearchArtistResult[];
      albums: SearchAlbumResult[];
      playlists: SearchPlaylistResult[];
    };
  }
>();
const artistCatalogCache = new Map<
  string,
  {
    ts: number;
    data: {
      artist: (ArtistBioMetadata & { id?: string; coverUrl: string; monthlyListeners: number }) | null;
      tracks: Track[];
      albums: SearchAlbumResult[];
      playlists?: SearchPlaylistResult[];
    };
  }
>();
const recommendedStylesCache: { ts: number; styles: RecommendedStyleGroup[] } = { ts: 0, styles: [] };
const newReleasesCache = new Map<string, { ts: number; items: NewReleaseItem[] }>();
const podcastDetailCache = new Map<
  string,
  { ts: number; podcast: PodcastShow; episodes: PodcastEpisode[] }
>();

// =============================================================================
// Wikidata / Wikipedia / MusicBrainz / iTunes helpers
// =============================================================================

async function getWikidataEntityForArtist(artistName: string) {
  const key = normalizeArtistKey(artistName);
  const empty: {
    mbid?: string;
    spotifyArtistId?: string;
    esWikiTitle?: string;
    enWikiTitle?: string;
    descriptionEs?: string;
  } = {};
  if (!key) return empty;
  const cached = wdEntityCache.get(key);
  if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) return cached.data;

  const searchJson = await fetchJsonSafe<{ search?: Array<{ id?: string }> }>(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
      artistName,
    )}&language=es&format=json&limit=6&origin=*`,
    { timeoutMs: 2200 },
  );
  const ids = (searchJson?.search ?? []).map((x) => x.id).filter(Boolean) as string[];
  if (ids.length === 0) {
    wdEntityCache.set(key, { ts: Date.now(), data: empty });
    return empty;
  }

  const entJson = await fetchJsonSafe<{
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
  }>(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ids.join(
      '|',
    )}&props=claims|sitelinks|descriptions&languages=es|en&format=json&origin=*`,
    { timeoutMs: 2200 },
  );

  for (const id of ids) {
    const ent = entJson?.entities?.[id];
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
}

async function resolveWikidataArtistAlias(query: string): Promise<string | null> {
  const key = normalizeMatchKey(query);
  if (!key || key.length < 2) return null;
  const cached = wdAliasCache.get(key);
  if (cached && Date.now() - cached.ts < 60 * 60 * 1000) return cached.label;

  const json = await fetchJsonSafe<{
    search?: Array<{ label?: string; description?: string }>;
  }>(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
      query,
    )}&language=es&format=json&limit=5&origin=*`,
    { timeoutMs: 1800 },
  );
  const musicHit = (json?.search ?? []).find(
    (item) =>
      item.label &&
      /\b(band|musical\s+group|rock|singer|musician|rapper|duo|grupo\s+musical|banda|cantante|musico)\b/i.test(
        normalizeClassificationText(item.description || ''),
      ),
  );
  const resolved = musicHit?.label && normalizeMatchKey(musicHit.label) !== key ? musicHit.label : null;
  wdAliasCache.set(key, { ts: Date.now(), label: resolved });
  return resolved;
}

async function getArtistBioInfoNative(
  artistName: string,
  fallbackGenres: string[] = [],
): Promise<Omit<ArtistBioMetadata, 'name'>> {
  const key = normalizeArtistKey(artistName);
  if (!key) return { genres: fallbackGenres };
  const cached = artistBioCache.get(key);
  if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) {
    return {
      ...cached.data,
      genres: cached.data.genres?.length ? cached.data.genres : fallbackGenres,
    };
  }

  try {
    const wd = await getWikidataEntityForArtist(artistName);
    let wikiLang: 'es' | 'en' = wd.esWikiTitle ? 'es' : 'en';
    let wikiTitle = wd.esWikiTitle || wd.enWikiTitle;

    if (!wikiTitle) {
      const sj = await fetchJsonSafe<{
        query?: { search?: Array<{ title?: string; snippet?: string }> };
      }>(
        `https://es.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
          artistName,
        )}&format=json&srlimit=4&origin=*`,
        { timeoutMs: 1800 },
      );
      const normArt = normalizeMatchKey(artistName);
      const hit = (sj?.query?.search ?? []).find((x) => {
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

    if (wikiTitle) {
      const sum = await fetchJsonSafe<{
        extract?: string;
        description?: string;
        content_urls?: { desktop?: { page?: string } };
      }>(
        `https://${wikiLang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(wikiTitle)}`,
        { timeoutMs: 2000 },
      );
      if (sum?.extract) {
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

    const basic = { description: wd.descriptionEs, genres: fallbackGenres };
    artistBioCache.set(key, { ts: Date.now(), data: basic });
    return basic;
  } catch {
    return { genres: fallbackGenres };
  }
}

async function getArtistMbSecondaryTypes(artistName: string): Promise<Map<string, string[]>> {
  const cacheKey = normalizeArtistKey(artistName);
  const empty = new Map<string, string[]>();
  if (!cacheKey) return empty;
  const cached = mbArtistRgCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 60 * 60 * 1000) return cached.map;

  try {
    const wd = await getWikidataEntityForArtist(artistName);
    if (!wd.mbid) {
      mbArtistRgCache.set(cacheKey, { ts: Date.now(), map: empty });
      return empty;
    }
    const mbJson = await fetchJsonSafe<{
      'release-groups'?: Array<{ title?: string; 'secondary-types'?: string[] }>;
    }>(
      `https://musicbrainz.org/ws/2/release-group?artist=${encodeURIComponent(wd.mbid)}&limit=100&fmt=json`,
      { timeoutMs: 2200 },
    );
    const out = new Map<string, string[]>();
    for (const rg of mbJson?.['release-groups'] ?? []) {
      if (!rg.title || !rg['secondary-types']?.length) continue;
      const exactK = normalizeMatchKey(rg.title);
      const baseK = normalizeMatchKey(stripEditionTags(rg.title));
      if (exactK) out.set(exactK, rg['secondary-types']);
      if (baseK && !out.has(baseK)) out.set(baseK, rg['secondary-types']);
    }
    mbArtistRgCache.set(cacheKey, { ts: Date.now(), map: out });
    return out;
  } catch {
    return empty;
  }
}

async function queryMusicBrainzFirstYear(
  albumName: string,
  artistName: string,
): Promise<number | null> {
  const baseTitle = stripEditionTags(albumName) || albumName;
  const cacheKey = `${normalizeArtistKey(artistName)}::${normalizeMatchKey(baseTitle)}`;
  if (mbAlbumCache.has(cacheKey)) return mbAlbumCache.get(cacheKey) ?? null;

  const q = artistName
    ? `releasegroup:"${baseTitle.replace(/"/g, '')}" AND artist:"${artistName.replace(/"/g, '')}"`
    : `releasegroup:"${baseTitle.replace(/"/g, '')}"`;
  const json = await fetchJsonSafe<{
    'release-groups'?: Array<{
      title?: string;
      'first-release-date'?: string;
      'artist-credit'?: Array<{ name?: string }>;
    }>;
  }>(`https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(q)}&fmt=json&limit=5`, {
    timeoutMs: 2200,
  });
  const groups = json?.['release-groups'] ?? [];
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
}

async function findSpotifyArtistIdViaMusicBrainz(artistName: string): Promise<string | null> {
  const clean = artistName.replace(/"/g, '').trim();
  if (!clean) return null;
  let picked: { id?: string; name?: string } | undefined;
  for (const qExpr of [`artist:"${clean}"`, `artist:${clean}`]) {
    const sj = await fetchJsonSafe<{ artists?: Array<{ id?: string; name?: string }> }>(
      `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(qExpr)}&fmt=json&limit=5`,
      { headers: { 'User-Agent': 'AuralisMusic/1.0 (https://auralis.app)' }, timeoutMs: 2200 },
    );
    const list = sj?.artists ?? [];
    if (list.length > 0) {
      picked = list.find((a) => a.name && artistNamesMatch(a.name, artistName)) ?? list[0];
      break;
    }
  }
  if (!picked?.id) return null;
  const relJson = await fetchJsonSafe<{
    relations?: Array<{ url?: { resource?: string } }>;
  }>(`https://musicbrainz.org/ws/2/artist/${picked.id}?inc=url-rels&fmt=json`, {
    headers: { 'User-Agent': 'AuralisMusic/1.0 (https://auralis.app)' },
    timeoutMs: 2200,
  });
  for (const rel of relJson?.relations ?? []) {
    const m = rel.url?.resource?.match(/open\.spotify\.com\/artist\/([a-zA-Z0-9]{10,40})/);
    if (m?.[1]) return m[1];
  }
  return null;
}

async function getItunesArtistAlbums(artistName: string): Promise<ItunesAlbumRow[]> {
  const key = normalizeArtistKey(artistName);
  if (!key) return [];
  const cached = itunesArtistCache.get(key);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1000) return cached.rows;

  const searchJson = await fetchItunesJson<{
    results?: Array<{ artistId?: number; artistName?: string }>;
  }>(
    `https://itunes.apple.com/search?term=${encodeURIComponent(
      artistName,
    )}&media=music&entity=musicArtist&country=ES&limit=6`,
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
}

async function searchItunesAlbumCandidates(
  albumName: string,
  artistName: string,
): Promise<ItunesAlbumRow[]> {
  const baseTitle = stripEditionTags(albumName) || albumName;
  const query = artistName ? `${baseTitle} ${artistName}` : baseTitle;
  const json = await fetchItunesJson<{ results?: ItunesAlbumRow[] }>(
    `https://itunes.apple.com/search?term=${encodeURIComponent(
      query,
    )}&media=music&entity=album&country=ES&limit=12`,
    2500,
  );
  const rows = json?.results ?? [];
  if (!artistName) return rows;
  return rows.filter((r) => r.artistName && artistNamesMatch(r.artistName, artistName));
}

// =============================================================================
// Spotify Embed helpers (require native CapacitorHttp because open.spotify.com blocks browser CORS)
// =============================================================================

async function resolveShortSpotifyUrl(input: string): Promise<string> {
  const shortMatches = Array.from(
    input.matchAll(/https?:\/\/(?:spotify\.link|spoti\.fi|spotify\.app\.link)\/[a-zA-Z0-9_-]+/g),
  );
  if (shortMatches.length === 0) return input;
  let expanded = input;
  for (const m of shortMatches.slice(0, 5)) {
    const res = await httpRequestText(m[0], {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' },
      timeoutMs: 3500,
    });
    if (res.url && res.url.includes('open.spotify.com/')) {
      expanded += `\n${res.url}`;
    } else {
      const htmlMatch = res.text.match(/https:\/\/open\.spotify\.com\/[a-zA-Z0-9/_-]+/);
      if (htmlMatch?.[0]) expanded += `\n${htmlMatch[0]}`;
    }
  }
  return expanded;
}

async function fetchPublicEmbedPlaylist(
  playlistId: string,
): Promise<ImportedPlaylistPayload | null> {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(playlistId)) return null;
  const res = await httpRequestText(
    `https://open.spotify.com/embed/playlist/${encodeURIComponent(playlistId)}`,
    {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' },
      timeoutMs: 4500,
    },
  );
  if (!res.ok) return null;
  const match = res.text.match(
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
    if (!entity?.name) return null;
    const cover =
      entity.coverArt?.sources?.[0]?.url ||
      '/src/assets/images/cover_urban_pulse_1797270673507.jpg';

    const tracks: Track[] = [];
    for (const item of entity.trackList ?? []) {
      if (!item.title) continue;
      const uriPart = item.uri?.split(':').pop() || item.uid || `${tracks.length}`;
      const artist = item.subtitle || 'Artista de Spotify';
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${artist}`);
      const tr: Track = {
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
      if (item.audioPreview?.url) tr.previewUrl = item.audioPreview.url.slice(0, 500);
      if (item.uri) tr.spotifyUri = item.uri.slice(0, 200);
      tracks.push(tr);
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
  const res = await httpRequestText(`https://open.spotify.com/user/${encodeURIComponent(username)}`, {
    headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' },
    timeoutMs: 4000,
  });
  if (!res.ok) return [];
  const ids = new Set<string>();
  for (const m of res.text.matchAll(
    /open\.spotify\.com\/playlist\/([a-zA-Z0-9]{10,40})|spotify:playlist:([a-zA-Z0-9]{10,40})/g,
  )) {
    const id = m[1] || m[2];
    if (id) ids.add(id);
    if (ids.size >= 10) break;
  }
  return Array.from(ids);
}

async function fetchSpotifyEmbedArtist(spotifyArtistId: string) {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(spotifyArtistId)) return null;
  const res = await httpRequestText(
    `https://open.spotify.com/embed/artist/${encodeURIComponent(spotifyArtistId)}`,
    { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' }, timeoutMs: 3500 },
  );
  if (!res.ok) return null;
  const match = res.text.match(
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
    const tracks: Track[] = [];
    for (const item of entity.trackList ?? []) {
      if (!item.title) continue;
      const uriPart = item.uri?.split(':').pop() || item.uid || `${tracks.length}`;
      const trArtist = item.subtitle || entity.name;
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${trArtist}`);
      const track: Track = {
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
  const res = await httpRequestText(
    `https://open.spotify.com/embed/album/${encodeURIComponent(spotifyAlbumId)}`,
    { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' }, timeoutMs: 3500 },
  );
  if (!res.ok) return null;
  const match = res.text.match(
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
    const tracks: Track[] = [];
    for (const item of entity.trackList ?? []) {
      if (!item.title) continue;
      const uriPart = item.uri?.split(':').pop() || item.uid || `${tracks.length}`;
      const trArtist = item.subtitle || albumArtist;
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.title}:${trArtist}`);
      const track: Track = {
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

async function fetchSpotifyEmbedTrack(spotifyTrackId: string): Promise<Track | null> {
  if (!/^[a-zA-Z0-9]{10,40}$/.test(spotifyTrackId)) return null;
  const res = await httpRequestText(
    `https://open.spotify.com/embed/track/${encodeURIComponent(spotifyTrackId)}`,
    { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SonoraMusicPlayer/1.0)' }, timeoutMs: 3500 },
  );
  if (!res.ok) return null;
  const match = res.text.match(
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
    const tr: Track = {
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

// =============================================================================
// YouTube Music & YouTube helpers (full-length playback & indie discovery)
// =============================================================================

function cleanLyricsTrackTitle(title: string): string {
  return stripEditionTags(title)
    .replace(
      /\((?:[^)]*(?:live|directo|en\s+directo|en\s+vivo|ao\s+vivo|feat\.?|ft\.?|version|versi[oó]n|acoustic|ac[uú]stico|radio\s+edit)[^)]*)\)/gi,
      '',
    )
    .replace(/\[(?:[^\]]*(?:live|directo|en\s+vivo|feat\.?|ft\.?)[^\]]*)\]/gi, '')
    .replace(/\s*[-–]\s*(?:live|en\s+directo|directo|en\s+vivo|remaster(?:ed)?|single|acoustic).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDurationTextToSec(text?: string): number | undefined {
  if (!text) return undefined;
  const clean = text.trim();
  if (!/^\d+(?::\d{2}){1,2}$/.test(clean)) return undefined;
  const parts = clean.split(':').map((n) => Number(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return undefined;
}

function parseYtmDurationMs(raw?: string): number {
  const sec = parseDurationTextToSec(raw);
  return sec ? sec * 1000 : 200000;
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

async function postYtmJson(
  endpoint: 'search' | 'browse',
  payload: Record<string, unknown>,
  timeoutMs = 3800,
) {
  return fetchJsonSafe<Record<string, unknown>>(
    `https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': UA_HEADER,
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
        ...payload,
      }),
      timeoutMs,
    },
  );
}

async function isYouTubeEmbedPlayable(videoId: string): Promise<boolean> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return false;
  try {
    const res = await httpRequestText(`https://www.youtube.com/embed/${encodeURIComponent(videoId)}`, {
      headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' },
      timeoutMs: 2500,
    });
    if (!res.ok) return false;
    const html = res.text;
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
    const oe = await httpRequestText(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${videoId}`,
      )}&format=json`,
      { timeoutMs: 2000 },
    );
    return oe.ok;
  } catch {
    return false;
  }
}

export async function resolveFullTrackNative(
  rawTitle: string,
  rawArtist: string,
  durationSecRaw = 0,
): Promise<string[]> {
  if (!rawTitle.trim()) return [];
  const expectedDuration = Number.isFinite(durationSecRaw) && durationSecRaw > 35 ? durationSecRaw : 0;
  const primaryArtist =
    rawArtist.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || rawArtist;
  const cleanTitle = cleanLyricsTrackTitle(rawTitle) || rawTitle;
  const cacheKey = `${normalizeMatchKey(cleanTitle)}::${normalizeArtistKey(primaryArtist)}::${
    expectedDuration > 0 ? Math.round(expectedDuration / 10) : 0
  }`;

  const cached = fullTrackCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 6 * 60 * 60 * 1000) {
    return cached.videoIds;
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

    if (
      !wantAltAudio &&
      /\b(karaoke|instrumental|cover|tributo|tribute|reaction|reaccion|tutorial|8-bit|nightcore|slowed|sped up)\b/i.test(
        normCandFull,
      )
    ) {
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

    const ytmJson = (await postYtmJson(
      'search',
      { query: searchQuery, params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV' },
      3500,
    )) as {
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
    } | null;

    const sections =
      ytmJson?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content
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

    const bestYtmScore = Array.from(candidatesById.values()).reduce(
      (max, c) => Math.max(max, c.score),
      -999,
    );

    if (candidatesById.size === 0 || bestYtmScore < 55) {
      const ytRes = await httpRequestText(
        `https://www.youtube.com/results?search_query=${encodeURIComponent(`${searchQuery} audio`)}`,
        {
          headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' },
          timeoutMs: 3500,
        },
      );
      const dataMatch = ytRes.ok ? ytRes.text.match(/var ytInitialData = (\{.+?\});<\/script>/) : null;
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
            continue;
          }
          const base = { videoId: vid, title, channel, durationSec, isMusicShelf: false };
          candidatesById.set(vid, { ...base, score: scoreCandidate(base) });
        }
      }
    }

    const sorted = Array.from(candidatesById.values())
      .filter((c) => c.score >= 10)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);

    const playableFlags = await Promise.all(sorted.map((c) => isYouTubeEmbedPlayable(c.videoId)));
    const playable = sorted.filter((_, idx) => playableFlags[idx]);
    const finalList = (playable.length > 0 ? playable : sorted.slice(0, 2))
      .slice(0, 3)
      .map((c) => c.videoId);

    fullTrackCache.set(cacheKey, { ts: Date.now(), videoIds: finalList });
    return finalList;
  } catch {
    return [];
  }
}

const nativeAudioUrlCache = new Map<string, { ts: number; url: string }>();

export async function resolveDirectAudioUrlNative(
  videoId: string,
  forceRefresh = false,
): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
  if (!forceRefresh) {
    const cached = nativeAudioUrlCache.get(videoId);
    if (cached && Date.now() - cached.ts < 60 * 60 * 1000) {
      return cached.url;
    }
  }

  try {
    const res = await httpRequestText('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; Quest 3) gzip',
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
      timeoutMs: 4500,
    });
    if (!res.ok) return null;

    const json = JSON.parse(res.text) as {
      playabilityStatus?: { status?: string };
      streamingData?: {
        adaptiveFormats?: Array<{
          url?: string;
          mimeType?: string;
          bitrate?: number;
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

    nativeAudioUrlCache.set(videoId, { ts: Date.now(), url: picked.url });
    return picked.url;
  } catch {
    return null;
  }
}

const NON_MUSIC_CHANNEL_RE =
  /\b(national park|wildlife|alligator|airboat|swamp|tour guide|tours and rides|fishing|entropia|mmo|high school|marching band|drumline|gator band|real estate|weather forecast|news channel|football club|soccer)\b/i;

const MUSIC_CHANNEL_CUE_RE =
  /\b(m[uú]sica|music|banda|grupo|rock|pop|indie|punk|metal|hip\s?hop|rap|jazz|folk|electronic|dj|cantante|singer|song|canci[oó]n|canciones|disco|discograf[ií]a|[aá]lbum|album|single|spotify|bandcamp|sello|records|tema|topic|guitar|acoustic|directo)\b/i;

async function fetchYouTubeChannelRssCatalog(browseId: string) {
  if (!/^UC[A-Za-z0-9_-]{10,40}$/.test(browseId)) return null;
  try {
    const [rssRes, htmlRes] = await Promise.all([
      httpRequestText(
        `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(browseId)}`,
        { headers: { 'User-Agent': UA_HEADER }, timeoutMs: 3500 },
      ),
      httpRequestText(`https://www.youtube.com/channel/${encodeURIComponent(browseId)}`, {
        headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' },
        timeoutMs: 3500,
      }),
    ]);

    const xml = rssRes.ok ? rssRes.text : '';
    const html = htmlRes.ok ? htmlRes.text : '';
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

    const tracks: Track[] = [];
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
    const bioInfo = await getArtistBioInfoNative(artistName, []);
    return {
      artist: {
        id: `yt_ar_${browseId}`,
        name: artistName,
        coverUrl,
        monthlyListeners: 18500,
        bio: bioInfo.bio || channelDesc || bioInfo.description,
        description: channelDesc || bioInfo.description,
        genres: bioInfo.genres,
        wikiUrl: bioInfo.wikiUrl,
      },
      tracks,
      albums: [] as SearchAlbumResult[],
    };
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
  const artistUcId = header?.straplineTextOne?.runs?.find((r) =>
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
  const tracks: Track[] = [];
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

      const tracks: Track[] = [];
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
        const bioInfo = await getArtistBioInfoNative(artistName, []);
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
    const res = await httpRequestText(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(term)}&sp=EgIQAg%253D%253D`,
      { headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' }, timeoutMs: 3400 },
    );
    if (!res.ok) return [];
    const m = res.text.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
    if (!m?.[1]) return [];
    try {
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
          const desc = cr?.descriptionSnippet?.runs?.map((r) => r.text || '').join('').trim() || '';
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

  const fetchProvidedToYouTubeChannels = async () => {
    try {
      const res = await httpRequestText(
        `https://www.youtube.com/results?search_query=${encodeURIComponent(`"${cleanQ}" "Provided to YouTube"`)}`,
        { headers: { 'User-Agent': UA_HEADER, 'Accept-Language': 'es-ES,es;q=0.9' }, timeoutMs: 3400 },
      );
      if (!res.ok) return [];
      const m = res.text.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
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
  tracks: Track[];
  albums: SearchAlbumResult[];
}> {
  const [artistRes, songsRes, albumsRes, allRes] = await Promise.all([
    postYtmJson('search', { query, params: 'EgWKAQIgAWoKEAkQChADEAUQBA%3D%3D' }, 3200),
    postYtmJson('search', { query, params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV' }, 3200),
    postYtmJson('search', { query, params: 'EgWKAQIYAWoMEAMQBBAJEAoQBRAV' }, 3200),
    postYtmJson('search', { query }, 3200),
  ]);

  const foundArtists: SearchArtistResult[] = [];
  const foundTracks: Track[] = [];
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

      for (const r of [...subRuns, ...albumRuns]) {
        const rBid = r.navigationEndpoint?.browseEndpoint?.browseId;
        if (rBid?.startsWith('UC') && r.text?.trim()) {
          pushArtist(rBid, r.text.trim(), thumb, 20000);
        }
      }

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

// =============================================================================
// Public Native Catalog Methods (Full parity with server.ts)
// =============================================================================

function scoreArtistRelevance(artistName: string, query: string, fans: number): number {
  const na = normalizeMatchKey(artistName);
  const nq = normalizeMatchKey(query);
  if (!na || !nq) return 0;

  let tier = 0;
  if (na === nq) tier = 50000;
  else if (artistNamesMatch(artistName, query)) tier = 40000;
  else if (na.startsWith(`${nq} `) || na.startsWith(nq)) tier = 30000;
  else {
    const words = na.split(' ');
    const qWords = nq.split(' ');
    if (qWords.every((w) => words.includes(w))) tier = 22000;
    else if (na.includes(nq)) tier = 12000;
  }
  return tier + Math.round(Math.log10(Math.max(10, fans)) * 1000);
}

export async function searchCatalogNative(
  rawQuery: string,
  signal?: AbortSignal,
): Promise<{
  tracks: Track[];
  artists: SearchArtistResult[];
  albums: SearchAlbumResult[];
  playlists: SearchPlaylistResult[];
}> {
  const q = rawQuery.trim().slice(0, 180);
  if (!q) return { tracks: [], artists: [], albums: [], playlists: [] };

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
      return { tracks: spData.tracks, artists: [spData.artist], albums: [], playlists: [] };
    }
  }

  const spAlbumMatch = qForLink.match(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?album\/([a-zA-Z0-9]{10,40})|spotify:album:([a-zA-Z0-9]{10,40})/,
  );
  const explicitSpAlbumId = spAlbumMatch?.[1] || spAlbumMatch?.[2];
  if (explicitSpAlbumId) {
    const spAl = await fetchSpotifyEmbedAlbum(explicitSpAlbumId);
    if (spAl) {
      return { tracks: spAl.tracks, artists: [], albums: [spAl.album], playlists: [] };
    }
  }

  const spTrackMatch = qForLink.match(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/([a-zA-Z0-9]{10,40})|spotify:track:([a-zA-Z0-9]{10,40})/,
  );
  const explicitSpTrackId = spTrackMatch?.[1] || spTrackMatch?.[2];
  if (explicitSpTrackId) {
    const spTr = await fetchSpotifyEmbedTrack(explicitSpTrackId);
    if (spTr) {
      return { tracks: [spTr], artists: [], albums: [], playlists: [] };
    }
  }

  const cacheKey = normalizeMatchKey(q) || q.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) return cached.data;

  const encoded = encodeURIComponent(q);
  const qNoArticle = q.replace(/^(el|la|los|las|the)\s+/i, '').trim();
  const hasLeadingArticle = Boolean(qNoArticle && qNoArticle.toLowerCase() !== q.toLowerCase());

  const [trackJson, artistJson, albumJson, playlistJson, itArtistJson] = await Promise.all([
    fetchDeezerJson<{ data?: DeezerTrackPayload[] }>(
      `https://api.deezer.com/search/track?q=${encoded}&limit=20`,
      4000,
      signal,
    ),
    fetchDeezerJson<{
      data?: Array<{
        id?: number;
        name?: string;
        picture_big?: string;
        picture_medium?: string;
        nb_fan?: number;
      }>;
    }>(`https://api.deezer.com/search/artist?q=${encoded}&limit=25`, 4000, signal),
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
    }>(`https://api.deezer.com/search/album?q=${encoded}&limit=10`, 4000, signal),
    fetchDeezerJson<{
      data?: Array<{
        id?: number;
        title?: string;
        nb_tracks?: number;
        picture_big?: string;
        picture_medium?: string;
        user?: { name?: string };
      }>;
    }>(`https://api.deezer.com/search/playlist?q=${encoded}&limit=8`, 4000, signal),
    fetchItunesJson<{
      results?: Array<{ artistId?: number; artistName?: string; primaryGenreName?: string }>;
    }>(
      `https://itunes.apple.com/search?term=${encoded}&media=music&entity=musicArtist&country=ES&limit=12`,
      3500,
      signal,
    ),
  ]);

  const tracks: Track[] = [];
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
      }>(`https://api.deezer.com/search/artist?q=${encNoArt}&limit=15`, 2500, signal),
      fetchItunesJson<{
        results?: Array<{ artistId?: number; artistName?: string; primaryGenreName?: string }>;
      }>(
        `https://itunes.apple.com/search?term=${encNoArt}&media=music&entity=musicArtist&country=ES&limit=10`,
        2500,
        signal,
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
        }>(`https://itunes.apple.com/lookup?id=${ia.artistId}&entity=album&country=ES&limit=1`, 2000);
        const col = (lj?.results ?? []).find((r) => r.wrapperType === 'collection' && r.artworkUrl100);
        if (col?.artworkUrl100) cover = col.artworkUrl100.replace('100x100bb', '500x500bb');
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

  const discoveredYtBandIds: string[] = [];
  let ytmCatalog: {
    artists: SearchArtistResult[];
    tracks: Track[];
    albums: SearchAlbumResult[];
  } = { artists: [], tracks: [], albums: [] };

  if (q.length >= 3) {
    const needExpandedDiscovery = !hasStrongExactDz || rawArtistsById.size < 4;
    const [ytmRes, ytChannels, itUsArtists, wd] = await Promise.all([
      searchYouTubeMusicCatalog(q),
      needExpandedDiscovery ? searchYouTubeChannelsForMusic(q) : Promise.resolve([]),
      needExpandedDiscovery
        ? fetchItunesJson<{
            results?: Array<{ artistId?: number; artistName?: string; primaryGenreName?: string }>;
          }>(
            `https://itunes.apple.com/search?term=${encoded}&media=music&entity=musicArtist&country=US&limit=8`,
            2400,
            signal,
          )
        : Promise.resolve(null),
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

    if (needExpandedDiscovery) {
      const spId =
        wd.spotifyArtistId || (await findSpotifyArtistIdViaMusicBrainz(effectiveMatchQuery));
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
    pushSearchAlbum({
      id: alId,
      name: al.title,
      artist: alArtist,
      coverUrl:
        al.cover_big ||
        al.cover_medium ||
        '/src/assets/images/cover_solar_chill_1797270672355.jpg',
      recordType: classifyReleaseType({
        title: al.title,
        artistName: alArtist,
        dzRecordType: al.record_type,
        dzTrackCount: al.nb_tracks,
      }),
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

  const scoreSearchTrackRelevance = (tr: Track): number => {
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

  const relevantDzTrackCount = tracks.filter(
    (t) => artistNamesMatch(t.artist, q) || scoreSearchTrackRelevance(t) >= 40000,
  ).length;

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
      }>(
        `https://itunes.apple.com/search?term=${encoded}&media=music&entity=song&country=ES&limit=18`,
        3500,
        signal,
      ),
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
      }>(
        `https://itunes.apple.com/search?term=${encoded}&media=music&entity=song&country=US&limit=18`,
        3500,
        signal,
      ),
    ]);
    for (const item of [...(itEs?.results ?? []), ...(itUs?.results ?? [])]) {
      if (!item.trackId || !item.trackName) continue;
      const artist = item.artistName || 'Artista';
      const { bpm, keyIndex } = deterministicAudioSeed(`${item.trackName}:${artist}`);
      const cover = item.artworkUrl100
        ? item.artworkUrl100.replace('100x100bb', '500x500bb')
        : '/src/assets/images/cover_urban_pulse_1797270673507.jpg';
      const track: Track = {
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

  for (const ytTr of ytmCatalog.tracks) {
    if (scoreSearchTrackRelevance(ytTr) >= 15000 || tracks.length < 6) {
      tracks.push(ytTr);
    }
  }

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
      artists.find((a) => a.id.startsWith('yt_ar_') && artistNamesMatch(a.name, effectiveMatchQuery))
        ?.id;
    if (topYtBandId) {
      const chCat = await buildYouTubeMusicArtistCatalog(topYtBandId);
      if (chCat?.tracks.length) tracks.push(...chCat.tracks.slice(0, 8));
      if (chCat?.albums.length) {
        for (const chAl of chCat.albums.slice(0, 6)) pushSearchAlbum(chAl);
      }
    }
  }

  const dedupedTracks: Track[] = [];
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
    searchCache.set(cacheKey, { ts: Date.now(), data: payload });
  }
  return payload;
}

export async function fetchRecommendedStylesNative(): Promise<RecommendedStyleGroup[]> {
  if (
    recommendedStylesCache.styles.length > 0 &&
    Date.now() - recommendedStylesCache.ts < 6 * 60 * 60 * 1000
  ) {
    return recommendedStylesCache.styles;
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
          }>(`https://api.deezer.com/search/playlist?q=${encodeURIComponent(q)}&limit=30`, 3500),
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
      const playlists: SearchPlaylistResult[] = [];
      for (const p of combined) {
        if (!p.id || !p.title || seenIds.has(p.id)) continue;
        const cover = p.picture_big || p.picture_medium || '';
        const normTitle = normalizeMatchKey(p.title);
        if (!cover || !normTitle || seenNames.has(normTitle)) continue;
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
      return { id: cfg.id, label: cfg.label, playlists };
    }),
  );

  const nonEmpty = styles.filter((s) => s.playlists.length > 0);
  if (nonEmpty.length > 0) {
    recommendedStylesCache.ts = Date.now();
    recommendedStylesCache.styles = nonEmpty;
  }
  return nonEmpty;
}

export async function fetchNewReleasesNative(
  artistsInput: string[],
  stylesInput: string[],
  signal?: AbortSignal,
  artistRefsInput?: FollowedArtistRef[],
): Promise<NewReleaseItem[]> {
  const parsedRefs: FollowedArtistRef[] = [];
  const seenRefKeys = new Set<string>();
  for (const entry of artistRefsInput ?? []) {
    const name = (entry?.name || '').trim();
    if (name.length <= 1) continue;
    const key = normalizeMatchKey(name);
    if (!key || seenRefKeys.has(key)) continue;
    seenRefKeys.add(key);
    parsedRefs.push({
      name,
      id: entry.id?.trim() || undefined,
      genres: entry.genres?.filter((g) => g.trim().length > 0).slice(0, 5),
      knownTitles: entry.knownTitles?.filter((t) => t.trim().length > 1).slice(0, 12),
    });
    if (parsedRefs.length >= 10) break;
  }
  for (const raw of artistsInput) {
    const name = raw.trim();
    if (name.length <= 1) continue;
    const key = normalizeMatchKey(name);
    if (!key || seenRefKeys.has(key)) continue;
    seenRefKeys.add(key);
    parsedRefs.push({ name });
    if (parsedRefs.length >= 10) break;
  }

  const rawStyles = stylesInput.filter((s) => s.trim().length > 1).slice(0, 5);
  if (parsedRefs.length === 0 && rawStyles.length === 0) return [];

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
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) return cached.items;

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

  const resolveStyleMeta = (input: string) => {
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
  const inferredStyles = new Set<string>(rawStyles);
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

  const emitDeezerAlbums = (dzArtistName: string, rows: DzAlbumRow[]): number => {
    const sorted = rows
      .filter((a) => Boolean(a.id && a.title && a.release_date))
      .sort((a, b) => (b.release_date || '').localeCompare(a.release_date || ''));
    let picked = 0;
    for (const al of sorted) {
      if (al.genre_id && DEEZER_GENRE_STYLE[al.genre_id]) {
        inferredStyles.add(DEEZER_GENRE_STYLE[al.genre_id]);
      }
      const yr = al.release_date ? Number(al.release_date.slice(0, 4)) : undefined;
      pushUnique(followedItems, {
        id: String(al.id),
        title: al.title || '',
        artist: dzArtistName,
        coverUrl: al.cover_big || al.cover_medium || '',
        releaseDate: al.release_date || '',
        year: yr && !Number.isNaN(yr) ? yr : undefined,
        recordType: classifyReleaseType({ title: al.title || '', dzRecordType: al.record_type }),
        styleLabel: 'Sigues a este artista',
        sourceType: 'followed',
      });
      picked += 1;
      if (picked >= 2) break;
    }
    return picked;
  };

  await Promise.all(
    parsedRefs.map(async (ref) => {
      const artistName = ref.name;
      const explicitId = ref.id || '';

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
        }>(
          `https://itunes.apple.com/lookup?id=${encodeURIComponent(itId)}&entity=album&limit=25`,
          3500,
          signal,
        );
        const itRows = (itLookup?.results ?? [])
          .filter((r) => r.wrapperType === 'collection' && r.collectionId && r.collectionName)
          .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));
        let pickedItExplicit = 0;
        for (const al of itRows.slice(0, 2)) {
          if (al.primaryGenreName) inferredStyles.add(al.primaryGenreName);
          const rel = (al.releaseDate || '').slice(0, 10);
          const yr = rel ? Number(rel.slice(0, 4)) : undefined;
          pushUnique(followedItems, {
            id: `it_al_${al.collectionId}`,
            title: al.collectionName || '',
            artist: al.artistName || artistName,
            coverUrl: (al.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
            releaseDate: rel,
            year: yr && !Number.isNaN(yr) ? yr : undefined,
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
        const [dzMeta, dzAlbums] = await Promise.all([
          fetchDeezerJson<{ id?: number; name?: string }>(
            `https://api.deezer.com/artist/${explicitId}`,
            3000,
            signal,
          ),
          fetchDeezerJson<{ data?: DzAlbumRow[] }>(
            `https://api.deezer.com/artist/${explicitId}/albums?limit=25`,
            3500,
            signal,
          ),
        ]);
        const picked = emitDeezerAlbums(dzMeta?.name || artistName, dzAlbums?.data ?? []);
        if (picked > 0) return;
      }

      const hasKnownTitles = (ref.knownTitles?.length ?? 0) > 0;
      const dzSearch = await fetchDeezerJson<{
        data?: Array<{ id?: number; name?: string; nb_fan?: number }>;
      }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(artistName)}&limit=10`, 3200, signal);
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
                signal,
              ),
              hasKnownTitles || inspectPool.length > 1
                ? fetchDeezerJson<{ data?: Array<{ title?: string; album?: { title?: string } }> }>(
                    `https://api.deezer.com/artist/${cand.id}/top?limit=20`,
                    3000,
                    signal,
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
        const deezerHomonymRejected = hasKnownTitles && best.overlap === 0;
        if (!deezerHomonymRejected && best.alRows.length > 0) {
          const picked = emitDeezerAlbums(best.cand.name || artistName, best.alRows);
          if (picked > 0) return;
        }
      }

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
          signal,
        );
        const matchingRows = (it?.results ?? []).filter(
          (r) =>
            r.collectionId &&
            r.collectionName &&
            r.artistName &&
            artistNamesMatch(r.artistName, artistName),
        );
        if (matchingRows.length === 0) continue;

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
          return {
            rows,
            overlap: scoreKnownTitleOverlap(titles, ref.knownTitles),
            genreScore: scoreGenreOverlap(genres, ref.genres),
          };
        });
        scoredGroups.sort((a, b) => b.overlap - a.overlap || b.genreScore - a.genreScore);

        const chosenGroup = scoredGroups[0];
        if (!chosenGroup) continue;
        if (hasKnownTitles && chosenGroup.overlap === 0 && scoredGroups.length > 1) continue;
        if (hasKnownTitles && chosenGroup.overlap === 0 && (!ref.genres?.length || chosenGroup.genreScore === 0)) {
          break;
        }

        const itSorted = [...chosenGroup.rows].sort((a, b) =>
          (b.releaseDate || '').localeCompare(a.releaseDate || ''),
        );
        for (const al of itSorted.slice(0, 2)) {
          if (al.primaryGenreName) inferredStyles.add(al.primaryGenreName);
          const rel = (al.releaseDate || '').slice(0, 10);
          const yr = rel ? Number(rel.slice(0, 4)) : undefined;
          pushUnique(followedItems, {
            id: `it_al_${al.collectionId}`,
            title: al.collectionName || '',
            artist: al.artistName || artistName,
            coverUrl: (al.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
            releaseDate: rel,
            year: yr && !Number.isNaN(yr) ? yr : undefined,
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
            const titles = [...cat.albums.map((a) => a.name), ...cat.tracks.map((t) => t.title)];
            return { cat, overlap: scoreKnownTitleOverlap(titles, ref.knownTitles) };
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

  if (rawStyles.length > 0) {
    const activeStyleSeeds = Array.from(inferredStyles).slice(0, 4);
    const seenQueries = new Set<string>();
    const uniqueStyleQueries = activeStyleSeeds.map(resolveStyleMeta).filter((sq) => {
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
            trackCount?: number;
          }>;
        }>(
          `https://itunes.apple.com/search?term=${encodeURIComponent(
            sq.query,
          )}&entity=album&country=es&limit=18`,
          3500,
          signal,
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
      }>('https://itunes.apple.com/es/rss/topalbums/limit=25/json', 3500, signal).then((rss) => {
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
  if (items.length > 0) newReleasesCache.set(cacheKey, { ts: Date.now(), items });
  return items;
}

export async function fetchArtistInfoNative(rawName: string): Promise<ArtistBioMetadata> {
  const primaryName = rawName.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || rawName;
  const [bioInfo, dzSearch] = await Promise.all([
    getArtistBioInfoNative(primaryName),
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

  return {
    name: matchedDz?.name || primaryName,
    coverUrl: matchedDz?.picture_big || undefined,
    monthlyListeners: matchedDz?.nb_fan || undefined,
    bio: bioInfo.bio,
    description: bioInfo.description,
    genres: bioInfo.genres,
    wikiUrl: bioInfo.wikiUrl,
  };
}

function parseLrcText(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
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

export async function fetchLyricsNative(
  title: string,
  artist: string,
  album?: string,
  durationSec?: number,
): Promise<{ synced: boolean; lines: LyricLine[]; plainLines: string[] }> {
  const cleanTitle = cleanLyricsTrackTitle(title) || title;
  const primaryArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b/i)[0].trim() || artist;
  const cacheKey = `${normalizeMatchKey(primaryArtist)}::${normalizeMatchKey(cleanTitle)}`;
  const cached = lyricsCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) return cached.data;

  type LrcRecord = {
    trackName?: string;
    artistName?: string;
    syncedLyrics?: string;
    plainLyrics?: string;
  };

  const tryGet = async (t: string, a: string, al?: string, dur?: number) => {
    const p = new URLSearchParams({ artist_name: a, track_name: t });
    if (al) p.set('album_name', al);
    if (dur && dur > 35) p.set('duration', String(Math.round(dur)));
    return fetchJsonSafe<LrcRecord>(`https://lrclib.net/api/get?${p.toString()}`, { timeoutMs: 2600 });
  };

  const trySearch = async (t: string, a: string) => {
    const list = await fetchJsonSafe<LrcRecord[]>(
      `https://lrclib.net/api/search?q=${encodeURIComponent(`${t} ${a}`)}`,
      { timeoutMs: 2600 },
    );
    if (!Array.isArray(list)) return null;
    const targetT = normalizeMatchKey(t);
    const matched = list.filter((item) => {
      const itT = normalizeMatchKey(cleanLyricsTrackTitle(item.trackName || ''));
      const itA = item.artistName || '';
      return (
        (itT === targetT || itT.includes(targetT) || targetT.includes(itT)) &&
        (artistNamesMatch(itA, a) || normalizeArtistKey(itA).includes(normalizeArtistKey(a)))
      );
    });
    const pool = matched.length > 0 ? matched : list;
    return pool.find((x) => Boolean(x.syncedLyrics)) ?? pool.find((x) => Boolean(x.plainLyrics)) ?? null;
  };

  const [exactWithAlbum, searchHit] = await Promise.all([
    tryGet(cleanTitle, primaryArtist, album, durationSec),
    trySearch(cleanTitle, primaryArtist),
  ]);

  let record =
    (exactWithAlbum && (exactWithAlbum.syncedLyrics || exactWithAlbum.plainLyrics)
      ? exactWithAlbum
      : null) ??
    (searchHit && (searchHit.syncedLyrics || searchHit.plainLyrics) ? searchHit : null);
  if (!record) record = await tryGet(cleanTitle, primaryArtist);

  const lines = record?.syncedLyrics ? parseLrcText(record.syncedLyrics) : [];
  let plainLines = record?.plainLyrics
    ? record.plainLyrics.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    : [];

  if (lines.length === 0 && plainLines.length === 0) {
    const ovh = await fetchJsonSafe<{ lyrics?: string }>(
      `https://api.lyrics.ovh/v1/${encodeURIComponent(primaryArtist)}/${encodeURIComponent(cleanTitle)}`,
      { timeoutMs: 2500 },
    );
    if (ovh?.lyrics) {
      plainLines = ovh.lyrics.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    }
  }

  const result = { synced: lines.length > 0, lines, plainLines };
  lyricsCache.set(cacheKey, { ts: Date.now(), data: result });
  return result;
}

async function buildItunesArtistCatalog(artistQuery: string, explicitItArtistId?: string) {
  let itArtistId = explicitItArtistId;
  let resolvedArtistName = artistQuery;
  let resolvedCountry: 'ES' | 'US' = 'ES';

  if (!itArtistId) {
    const targetKey = normalizeMatchKey(artistQuery);
    for (const country of ['ES', 'US'] as const) {
      const sj = await fetchItunesJson<{ results?: Array<{ artistId?: number; artistName?: string }> }>(
        `https://itunes.apple.com/search?term=${encodeURIComponent(
          artistQuery,
        )}&media=music&entity=musicArtist&country=${country}&limit=8`,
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

  const tracks: Track[] = [];
  const genreCounts = new Map<string, number>();
  for (const item of sj?.results ?? []) {
    if (item.wrapperType === 'artist' && item.artistName) resolvedArtistName = item.artistName;
    if (item.wrapperType !== 'track' || !item.trackId || !item.trackName) continue;
    if (item.primaryGenreName && item.primaryGenreName !== 'Music') {
      genreCounts.set(item.primaryGenreName, (genreCounts.get(item.primaryGenreName) || 0) + 1);
    }
    const trArtist = item.artistName || resolvedArtistName;
    const { bpm, keyIndex } = deterministicAudioSeed(`${item.trackName}:${trArtist}`);
    const cover = item.artworkUrl100
      ? item.artworkUrl100.replace('100x100bb', '500x500bb')
      : '/src/assets/images/cover_urban_pulse_1797270673507.jpg';
    const track: Track = {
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
    const verified = pickVerifiedAlbumInfo({ title, recordType: rType, itRows: matchedIt });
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
  const bioInfo = await getArtistBioInfoNative(resolvedArtistName, topGenres);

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

async function fetchArtistAppearingPlaylistsNative(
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

function mergeArtistCompilationsNative(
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

export async function fetchArtistCatalogNative(rawName: string, rawId = '') {
  const artistCacheKey = `${rawId}::${normalizeMatchKey(rawName)}`;
  const cached = artistCatalogCache.get(artistCacheKey);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1000) return cached.data;

  const primaryName = rawName.split(/,|\bfeat\.?\b|\bft\.?\b|\s&\s|\sx\s/i)[0].trim() || rawName;

  async function findDeezerArtist(queryName: string, excludeId?: number) {
    const json = await fetchDeezerJson<{
      data?: Array<{ id?: number; name?: string; picture_big?: string; nb_fan?: number }>;
    }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(queryName)}&limit=20`, 4000);
    const candidates = (json?.data ?? []).filter((c) => c.id && c.id !== excludeId);
    if (candidates.length === 0) return null;
    const targetNorm = normalizeMatchKey(queryName);
    const exactMatches = candidates.filter((c) => normalizeMatchKey(c.name || '') === targetNorm);
    if (exactMatches.length > 0) return exactMatches.sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
    const fuzzyMatches = candidates.filter((c) => c.name && artistNamesMatch(c.name, queryName));
    if (fuzzyMatches.length > 0) return fuzzyMatches.sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
    return null;
  }

  if (rawId.startsWith('sp_ar_')) {
    const spCatalog = await fetchSpotifyEmbedArtist(rawId.replace(/^sp_ar_/, ''));
    if (spCatalog) {
      const [bioInfo, appearances] = await Promise.all([
        getArtistBioInfoNative(spCatalog.artist.name, ['Spotify']),
        fetchArtistAppearingPlaylistsNative(spCatalog.artist.name),
      ]);
      const payload = {
        artist: { ...spCatalog.artist, ...bioInfo },
        tracks: spCatalog.tracks,
        albums: mergeArtistCompilationsNative(spCatalog.albums, appearances.compilations),
        playlists: appearances.playlists,
      };
      artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
      return payload;
    }
  }
  if (rawId.startsWith('yt_ar_')) {
    const ytCatalog = await buildYouTubeMusicArtistCatalog(rawId);
    if (ytCatalog) {
      const appearances = await fetchArtistAppearingPlaylistsNative(
        ytCatalog.artist.name || rawName || primaryName,
      );
      const payload = {
        ...ytCatalog,
        albums: mergeArtistCompilationsNative(ytCatalog.albums, appearances.compilations),
        playlists: appearances.playlists,
      };
      artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
      return payload;
    }
  }
  if (rawId.startsWith('it_ar_')) {
    const itCatalog = await buildItunesArtistCatalog(rawName || 'Artista', rawId.replace(/^it_ar_/, ''));
    if (itCatalog) {
      const appearances = await fetchArtistAppearingPlaylistsNative(itCatalog.artist.name);
      const payload = {
        ...itCatalog,
        albums: mergeArtistCompilationsNative(itCatalog.albums, appearances.compilations),
        playlists: appearances.playlists,
      };
      artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
      return payload;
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
      fetchDeezerJson<{ data?: DeezerTrackPayload[] }>(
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
    const tracks: Track[] = [];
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

    if (albumsMap.size === 0 && itunesArtistRows.length > 0) {
      for (const r of itunesArtistRows) {
        if (!r.collectionId || !r.collectionName) continue;
        const idStr = `it_al_${r.collectionId}`;
        if (albumsMap.has(idStr)) continue;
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
        getArtistBioInfoNative(hydrated.resolvedArtistName, hydrated.topGenres),
        fetchArtistAppearingPlaylistsNative(hydrated.resolvedArtistName, hydrated.dzArtist.id),
      ]);
      const albums = mergeArtistCompilationsNative(sortedAlbums, appearances.compilations);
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
      return payload;
    }
  }

  const itCatalog = await buildItunesArtistCatalog(rawName || primaryName);
  if (itCatalog) {
    const appearances = await fetchArtistAppearingPlaylistsNative(itCatalog.artist.name);
    const payload = {
      ...itCatalog,
      albums: mergeArtistCompilationsNative(itCatalog.albums, appearances.compilations),
      playlists: appearances.playlists,
    };
    artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
    return payload;
  }

  if (rawName) {
    const wd = await getWikidataEntityForArtist(rawName);
    const spId = wd.spotifyArtistId || (await findSpotifyArtistIdViaMusicBrainz(rawName));
    if (spId) {
      const spCatalog = await fetchSpotifyEmbedArtist(spId);
      if (spCatalog) {
        const [bioInfo, appearances] = await Promise.all([
          getArtistBioInfoNative(spCatalog.artist.name, ['Spotify']),
          fetchArtistAppearingPlaylistsNative(spCatalog.artist.name),
        ]);
        const payload = {
          artist: { ...spCatalog.artist, ...bioInfo },
          tracks: spCatalog.tracks,
          albums: mergeArtistCompilationsNative(spCatalog.albums, appearances.compilations),
          playlists: appearances.playlists,
        };
        artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
        return payload;
      }
    }
    const [ytMatches, ytChannels] = await Promise.all([
      searchYouTubeMusicArtists(rawName),
      searchYouTubeChannelsForMusic(rawName),
    ]);
    const combinedYt = [...ytMatches, ...ytChannels];
    const bestYt =
      combinedYt.find((a) => normalizeMatchKey(a.name) === normalizeMatchKey(rawName)) ??
      combinedYt.find((a) => artistNamesMatch(a.name, rawName)) ??
      combinedYt[0];
    if (bestYt) {
      const ytCatalog = await buildYouTubeMusicArtistCatalog(bestYt.id);
      if (ytCatalog) {
        const appearances = await fetchArtistAppearingPlaylistsNative(
          ytCatalog.artist.name || rawName,
        );
        const payload = {
          ...ytCatalog,
          albums: mergeArtistCompilationsNative(ytCatalog.albums, appearances.compilations),
          playlists: appearances.playlists,
        };
        artistCatalogCache.set(artistCacheKey, { ts: Date.now(), data: payload });
        return payload;
      }
    }
  }

  return { artist: null, tracks: [], albums: [], playlists: [] };
}

export async function fetchAlbumCatalogNative(id: string, name: string, artist: string) {
  if (id.startsWith('yt_al_')) {
    const ytAlbum = await buildYouTubeMusicAlbum(id);
    if (ytAlbum && ytAlbum.tracks.length > 0) {
      return { album: ytAlbum.album, tracks: ytAlbum.tracks };
    }
  }
  if (id.startsWith('sp_al_')) {
    const spAlbum = await fetchSpotifyEmbedAlbum(id.replace(/^sp_al_/, ''));
    if (spAlbum && spAlbum.tracks.length > 0) {
      return { album: spAlbum.album, tracks: spAlbum.tracks };
    }
  }

  const itExplicitId = /^it_al_(\d+)$/.exec(id)?.[1];
  let albumId = /^\d+$/.test(id) ? id : '';
  if (!albumId && !itExplicitId && name) {
    const cleanArtist = artist.split(/,|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
    const q = cleanArtist ? `${name} ${cleanArtist}` : name;
    const sj = await fetchDeezerJson<{
      data?: Array<{ id?: number; title?: string; nb_tracks?: number; artist?: { name?: string } }>;
    }>(`https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&limit=10`);
    const candidates = sj?.data ?? [];
    const artistFiltered = cleanArtist
      ? candidates.filter((c) => c.artist?.name && artistNamesMatch(c.artist.name, cleanArtist))
      : candidates;
    const pool = artistFiltered.length > 0 ? artistFiltered : candidates;
    const targetKey = normalizeMatchKey(name);
    const exact = pool.find((c) => normalizeMatchKey(c.title || '') === targetKey && (c.nb_tracks || 0) > 1);
    const multiTrack = pool.find((c) => (c.nb_tracks || 0) > 1);
    const picked = exact ?? multiTrack ?? pool[0];
    if (picked?.id) albumId = String(picked.id);
  }

  let albumMeta: (SearchAlbumResult & {
    label?: string;
    genres?: string[];
    copyright?: string;
  }) | null = null;
  const tracks: Track[] = [];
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
    tracks?: { data?: DeezerTrackPayload[] };
  };
  let al: DeezerAlbumMeta | null = null;

  if (albumId) {
    const [metaJson, tracksP1Json, tracksP2Json] = await Promise.all([
      fetchDeezerJson<DeezerAlbumMeta>(`https://api.deezer.com/album/${albumId}`),
      fetchDeezerJson<{ data?: DeezerTrackPayload[] }>(
        `https://api.deezer.com/album/${albumId}/tracks?limit=100&index=0`,
      ),
      fetchDeezerJson<{ data?: DeezerTrackPayload[] }>(
        `https://api.deezer.com/album/${albumId}/tracks?limit=100&index=100`,
      ),
    ]);
    al = metaJson;
    const resolvedTitle = al?.title || name;
    const resolvedArtist = al?.artist?.name || artist || 'Artista';
    const resolvedCover = al?.cover_big || al?.cover_medium || '';

    const [itSearchRows, itArtistRows] = await Promise.all([
      resolvedTitle ? searchItunesAlbumCandidates(resolvedTitle, resolvedArtist) : Promise.resolve([]),
      resolvedArtist && resolvedArtist !== 'Artista'
        ? getItunesArtistAlbums(resolvedArtist)
        : Promise.resolve([]),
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

    for (const trJson of [tracksP1Json, tracksP2Json]) {
      for (const t of trJson?.data ?? []) {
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

  if ((itExplicitId || tracks.length === 0) && (itExplicitId || name || albumMeta?.name)) {
    const targetName = albumMeta?.name || name;
    const targetArtist = albumMeta?.artist || artist;
    let collectionId = itExplicitId;
    let candidates: ItunesAlbumRow[] = [];
    let chosen: ItunesAlbumRow | undefined;

    if (!collectionId) {
      candidates = await searchItunesAlbumCandidates(targetName, targetArtist);
      const targetKey = normalizeMatchKey(targetName);
      chosen =
        candidates.find(
          (c) => normalizeMatchKey(c.collectionName || '') === targetKey && (c.trackCount || 0) > 1,
        ) ??
        candidates.find((c) => (c.trackCount || 0) > 1) ??
        candidates[0];
      if (chosen?.collectionId) collectionId = String(chosen.collectionId);
    }

    if (collectionId) {
      const lookupJson = await fetchItunesJson<{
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
      }>(`https://itunes.apple.com/lookup?id=${collectionId}&entity=song&limit=200`);
      if (lookupJson) {
        const colRow = (lookupJson.results ?? []).find((r) => r.wrapperType === 'collection') ?? chosen;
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
          const track: Track = {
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
  }

  if (
    albumMeta &&
    albumMeta.recordType !== 'single' &&
    albumMeta.recordType !== 'ep' &&
    hasLiveTrackTitles(tracks.map((t) => t.title))
  ) {
    albumMeta.recordType = 'live';
  }

  return { album: albumMeta, tracks };
}

export async function fetchPlaylistCatalogNative(rawId: string) {
  const cleanId = rawId.replace(/^dz_pl_/, '');
  if (!/^\d{1,20}$/.test(cleanId)) return null;

  const [pl, tracksPage] = await Promise.all([
    fetchDeezerJson<{
      id?: number;
      title?: string;
      description?: string;
      picture_big?: string;
      creator?: { name?: string };
      tracks?: { data?: DeezerTrackPayload[] };
    }>(`https://api.deezer.com/playlist/${cleanId}`, 4000),
    fetchDeezerJson<{ data?: DeezerTrackPayload[] }>(
      `https://api.deezer.com/playlist/${cleanId}/tracks?limit=100`,
      4000,
    ),
  ]);

  if (!pl) return null;
  const rawTracks =
    (tracksPage?.data?.length ?? 0) >= (pl.tracks?.data?.length ?? 0)
      ? tracksPage?.data ?? []
      : pl.tracks?.data ?? [];

  const tracks: Track[] = [];
  for (const t of rawTracks) {
    const norm = normalizeDeezerTrack(t, { title: pl.title, coverUrl: pl.picture_big });
    if (norm) tracks.push(norm);
  }

  return {
    id: `dz_pl_${cleanId}`,
    name: pl.title || 'Playlist',
    description: pl.description || 'Playlist pública',
    coverUrl: pl.picture_big || tracks[0]?.coverUrl || '',
    spotifyOwner: pl.creator?.name || 'Comunidad',
    source: 'spotify' as const,
    tracks,
  };
}

function parseRssDurationMs(raw?: string): number {
  if (!raw) return 1800000;
  const clean = raw.trim();
  if (/^\d+$/.test(clean)) return Math.max(30000, Number(clean) * 1000);
  const parts = clean.split(':').map((n) => Number(n));
  if (parts.some((n) => Number.isNaN(n))) return 1800000;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 1800000;
}

export async function fetchPodcastDetailNative(rawPodcastId: string): Promise<{
  podcast: PodcastShow | null;
  episodes: PodcastEpisode[];
}> {
  const pid = rawPodcastId.replace(/^pod_/, '').trim();
  if (!/^\d{3,20}$/.test(pid)) return { podcast: null, episodes: [] };

  const cached = podcastDetailCache.get(pid);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) {
    return { podcast: cached.podcast, episodes: cached.episodes };
  }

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
  }>(`https://itunes.apple.com/lookup?id=${encodeURIComponent(pid)}&entity=podcastEpisode&country=ES&limit=50`, 4500);

  const rows = lookup?.results ?? [];
  const showRow = rows.find((r) => r.kind === 'podcast' || r.wrapperType === 'collection') ?? rows[0];
  if (!showRow) return { podcast: null, episodes: [] };

  const podcast: PodcastShow = {
    id: pid,
    title: showRow.collectionName || showRow.trackName || 'Podcast',
    author: showRow.artistName || 'Creador',
    coverUrl:
      showRow.artworkUrl600 ||
      (showRow.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
    genre: showRow.primaryGenreName || 'Podcast',
    episodeCount: showRow.trackCount,
  };

  const episodes: PodcastEpisode[] = [];
  for (const r of rows) {
    if (r.kind !== 'podcast-episode' || !r.episodeUrl || !r.trackName) continue;
    episodes.push({
      id: `pod_ep_${r.trackId || sanitizeSafeId(r.trackName, 'ep')}`,
      podcastId: pid,
      podcastTitle: podcast.title,
      author: podcast.author,
      title: r.trackName,
      description: (r.shortDescription || r.description || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
      audioUrl: r.episodeUrl,
      coverUrl: r.artworkUrl600 || r.artworkUrl160 || podcast.coverUrl,
      durationMs: Math.max(30000, r.trackTimeMillis || 1800000),
      releaseDate: (r.releaseDate || '').slice(0, 10),
      genre: podcast.genre,
    });
  }

  if (episodes.length === 0 && showRow.feedUrl && /^https?:\/\//i.test(showRow.feedUrl)) {
    const rssRes = await httpRequestText(showRow.feedUrl, {
      headers: { 'User-Agent': 'SonoraPodcastPlayer/1.0' },
      timeoutMs: 4500,
    });
    if (rssRes.ok && rssRes.text) {
      let idx = 0;
      for (const itemMatch of rssRes.text.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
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
          description: decodeXmlEntities(rawDesc)
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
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
  }

  if (episodes.length > 0) {
    podcastDetailCache.set(pid, { ts: Date.now(), podcast, episodes });
  }
  return { podcast, episodes };
}

export async function importSpotifyNative(
  rawInput: string,
): Promise<{ playlists?: ImportedPlaylistPayload[]; error?: string }> {
  const input = rawInput.trim();
  if (!input || input.length > 4000) {
    return { error: 'Pega un enlace de playlist o un usuario público de Spotify.' };
  }

  const expandedInput = await resolveShortSpotifyUrl(input);
  const playlistIds = new Set<string>();
  for (const match of expandedInput.matchAll(
    /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?playlist\/([a-zA-Z0-9]{10,40})|spotify:playlist:([a-zA-Z0-9]{10,40})/g,
  )) {
    const id = match[1] || match[2];
    if (id) playlistIds.add(id);
  }

  let username: string | null = null;
  if (playlistIds.size === 0) {
    const userUrlMatch = expandedInput.match(
      /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?user\/([a-zA-Z0-9._-]{1,120})/,
    );
    const userUriMatch = expandedInput.match(/^spotify:user:([a-zA-Z0-9._-]{1,120})$/);
    if (userUrlMatch?.[1]) username = userUrlMatch[1];
    else if (userUriMatch?.[1]) username = userUriMatch[1];
    else if (/^[a-zA-Z0-9._-]{1,120}$/.test(input)) username = input;
  }

  if (playlistIds.size === 0 && username) {
    const discovered = await fetchPublicProfilePlaylists(username);
    for (const id of discovered) playlistIds.add(id);
  }

  if (playlistIds.size === 0) {
    return {
      error: username
        ? `No se encontraron listas públicas visibles en el perfil "${username}". Abre la lista en Spotify, pulsa Compartir → Copiar enlace de la lista y pégalo aquí.`
        : 'No se detectó un enlace de playlist válido de Spotify (por ejemplo: https://open.spotify.com/playlist/...).',
    };
  }

  const imported: ImportedPlaylistPayload[] = [];
  for (const id of Array.from(playlistIds).slice(0, 10)) {
    const pl = await fetchPublicEmbedPlaylist(id);
    if (pl) imported.push(pl);
  }

  if (imported.length === 0) {
    return { error: 'No se pudo leer esa lista. Comprueba que la lista de Spotify sea pública.' };
  }

  return { playlists: imported };
}
