import { useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileText,
  Heart,
  Link2,
  Upload,
} from 'lucide-react';
import { importSpotifyPlaylists } from '../lib/apkFallback';
import type { Playlist, Track } from '../types/music';

interface SpotifyImporterProps {
  onImportComplete: (payload: {
    playlists: Playlist[];
    likedTracks: Track[];
    allTracks: Track[];
  }) => Promise<void>;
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

function parseCsvRow(line: string, delimiter = ','): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function detectCsvDelimiter(headerLine: string): ',' | ';' | '\t' {
  const counts: Array<[',' | ';' | '\t', number]> = [
    [',', (headerLine.match(/,/g) || []).length],
    [';', (headerLine.match(/;/g) || []).length],
    ['\t', (headerLine.match(/\t/g) || []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

function parseManualOrCsvTracks(rawText: string): Track[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const firstLower = lines[0].toLowerCase();
  const delimiter = detectCsvDelimiter(lines[0]);
  const looksLikeCsv =
    firstLower.includes('track name') ||
    firstLower.includes('artist name') ||
    firstLower.includes('canción') ||
    firstLower.includes('pista') ||
    (lines[0].includes(delimiter) && lines.length > 1 && lines[1].includes(delimiter));

  const covers = [
    '/src/assets/images/cover_midnight_synth_1797270672135.jpg',
    '/src/assets/images/cover_latin_groove_1797270671409.jpg',
    '/src/assets/images/cover_solar_chill_1797270672355.jpg',
    '/src/assets/images/cover_urban_pulse_1797270673507.jpg',
  ];

  const tracks: Track[] = [];

  if (looksLikeCsv) {
    const headers = parseCsvRow(lines[0], delimiter).map((h) => h.toLowerCase());
    const titleIdx = headers.findIndex(
      (h) =>
        h.includes('track name') ||
        h.includes('song') ||
        h.includes('canción') ||
        h.includes('cancion') ||
        h.includes('pista') ||
        h.includes('title') ||
        h.includes('título') ||
        h.includes('titulo') ||
        h === 'nombre',
    );
    const artistIdx = headers.findIndex((h) => h.includes('artist') || h.includes('artista'));
    const albumIdx = headers.findIndex((h) => h.includes('album') || h.includes('álbum'));
    const durIdx = headers.findIndex((h) => h.includes('duration') || h.includes('duración'));

    const startRow = titleIdx !== -1 || artistIdx !== -1 ? 1 : 0;
    for (let i = startRow; i < lines.length && tracks.length < 200; i += 1) {
      const cols = parseCsvRow(lines[i], delimiter);
      const fallbackCol = cols.find((c) => c && !c.startsWith('spotify:')) || '';
      const title = ((titleIdx >= 0 ? cols[titleIdx] : cols[0]) || fallbackCol).trim();
      const artist = ((artistIdx >= 0 ? cols[artistIdx] : cols[1]) || 'Artista importado').trim();
      const album = ((albumIdx >= 0 ? cols[albumIdx] : cols[2]) || 'Biblioteca importada').trim();
      const rawDur = durIdx >= 0 ? Number(cols[durIdx]) : 195000;
      if (!title) continue;

      const { bpm, keyIndex } = deterministicAudioSeed(`${title}:${artist}`);
      tracks.push({
        id: `imp_tr_${Date.now()}_${i}`,
        title: title.slice(0, 200),
        artist: artist.slice(0, 200),
        album: album.slice(0, 200),
        durationMs: Number.isFinite(rawDur) && rawDur > 1000 ? Math.min(3600000, rawDur) : 195000,
        coverUrl: covers[i % covers.length],
        genre: 'Música',
        source: 'spotify',
        bpm,
        keyIndex,
      });
    }
    return tracks;
  }

  // Plain text lines: "Título - Artista" or "Título · Artista" or "Título"
  lines.slice(0, 200).forEach((line, i) => {
    const clean = line.replace(/^\d+[\.\)\-]\s*/, '').trim();
    if (!clean) return;
    const parts = clean.split(/\s+[-–·]\s+/);
    const title = parts[0]?.trim() || clean;
    const artist = parts[1]?.trim() || 'Artista guardado';
    const { bpm, keyIndex } = deterministicAudioSeed(`${title}:${artist}`);
    tracks.push({
      id: `imp_tr_${Date.now()}_${i}`,
      title: title.slice(0, 200),
      artist: artist.slice(0, 200),
      album: 'Mis Favoritos',
      durationMs: 195000,
      coverUrl: covers[i % covers.length],
      genre: 'Importada',
      source: 'spotify',
      bpm,
      keyIndex,
    });
  });

  return tracks;
}

export function SpotifyImporter({ onImportComplete }: SpotifyImporterProps) {
  const [linkInput, setLinkInput] = useState('');
  const [markImportedAsFavorites, setMarkImportedAsFavorites] = useState(false);
  const [importingLinks, setImportingLinks] = useState(false);

  const [manualText, setManualText] = useState('');
  const [manualDestination, setManualDestination] = useState<'favorites' | 'playlist'>('favorites');
  const [manualPlaylistName, setManualPlaylistName] = useState('Mi Playlist Importada');
  const [importingManual, setImportingManual] = useState(false);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleImportLinks = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkInput.trim()) return;
    setErrorMessage(null);
    setStatusMessage(null);
    setImportingLinks(true);

    try {
      const data = await importSpotifyPlaylists(linkInput.trim());
      if (data.error || !data.playlists?.length) {
        throw new Error(data.error || 'No se pudieron importar las listas.');
      }

      const rawPlaylists = data.playlists;
      const allTracks = rawPlaylists.flatMap((p) => p.tracks);
      const playlists: Playlist[] = rawPlaylists.map((pl) => ({
        id: pl.id,
        spotifyId: pl.spotifyId,
        name: pl.name,
        description: pl.description,
        coverUrl: pl.coverUrl,
        spotifyOwner: pl.spotifyOwner,
        source: 'spotify',
        trackIds: pl.tracks.map((t) => t.id),
        createdAtMs: Date.now(),
      }));

      await onImportComplete({
        playlists,
        likedTracks: markImportedAsFavorites ? allTracks : [],
        allTracks,
      });

      setStatusMessage(
        `Importadas ${playlists.length} listas con ${allTracks.length} canciones${
          markImportedAsFavorites ? ' (añadidas también a Tus Me Gusta)' : ''
        }.`,
      );
      setLinkInput('');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Error al importar desde el enlace.');
    } finally {
      setImportingLinks(false);
    }
  };

  const handleImportManual = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseManualOrCsvTracks(manualText);
    if (parsed.length === 0) {
      setErrorMessage('Escribe o pega al menos una canción (por ejemplo: Título - Artista).');
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);
    setImportingManual(true);

    try {
      const playlists: Playlist[] = [];
      if (manualDestination === 'playlist') {
        playlists.push({
          id: `pl_imp_${Date.now()}`,
          name: manualPlaylistName.trim() || 'Lista importada',
          description: `${parsed.length} canciones añadidas a tu biblioteca.`,
          coverUrl: parsed[0].coverUrl,
          source: 'spotify',
          trackIds: parsed.map((t) => t.id),
          createdAtMs: Date.now(),
        });
      }

      await onImportComplete({
        playlists,
        likedTracks: manualDestination === 'favorites' ? parsed : [],
        allTracks: parsed,
      });

      setStatusMessage(
        manualDestination === 'favorites'
          ? `Se añadieron ${parsed.length} canciones a Tus Me Gusta.`
          : `Se creó la playlist "${playlists[0].name}" con ${parsed.length} canciones.`,
      );
      setManualText('');
    } finally {
      setImportingManual(false);
    }
  };

  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setManualText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="max-w-4xl space-y-8 pb-10">
      <div className="space-y-2">
        <h1 className="text-2xl md:text-3xl font-bold text-white tracking-tight">
          Importar playlists y canciones
        </h1>
        <p className="text-sm text-zinc-400 max-w-2xl leading-relaxed">
          Añade playlists mediante su enlace o importa tus canciones desde texto o CSV. Se integrarán directamente en tu biblioteca y lista de artistas de Auralis.
        </p>
      </div>

      {statusMessage && (
        <div className="flex items-center gap-3 p-4 rounded-xl bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 text-sm">
          <CheckCircle2 className="w-5 h-5 text-[#1db954] shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-rose-950/40 border border-rose-800/70 text-rose-200 text-sm leading-relaxed"
        >
          {errorMessage}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Card 1: Direct Spotify Playlist Links */}
        <section className="bg-[#141419] border border-zinc-800/90 rounded-xl p-6 flex flex-col justify-between gap-5">
          <form onSubmit={handleImportLinks} className="space-y-4">
            <div className="flex items-center gap-2.5">
              <Link2 className="w-5 h-5 text-[#1db954]" />
              <h2 className="text-base font-semibold text-white">
                Desde enlaces de tus playlists
              </h2>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed">
              En tu app de Spotify abre cualquier playlist → <strong className="text-zinc-200">Compartir → Copiar enlace</strong> y pégalo abajo. Puedes pegar varios enlaces (uno por línea).
            </p>

            <div>
              <label htmlFor="spotify-links" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Enlaces de playlists o usuario público
              </label>
              <textarea
                id="spotify-links"
                rows={4}
                value={linkInput}
                onChange={(e) => setLinkInput(e.target.value)}
                placeholder={'https://open.spotify.com/playlist/...\nhttps://open.spotify.com/playlist/...'}
                className="w-full px-3.5 py-2.5 text-sm bg-zinc-900 border border-zinc-700 rounded-lg text-white placeholder-zinc-500 focus:outline-none focus:border-[#1db954] resize-none"
              />
            </div>

            <label className="flex items-center gap-2.5 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={markImportedAsFavorites}
                onChange={(e) => setMarkImportedAsFavorites(e.target.checked)}
                className="rounded accent-[#1db954] w-4 h-4"
              />
              <span>Guardar también estas canciones en Tus Me Gusta (Favoritos)</span>
            </label>

            <button
              type="submit"
              disabled={importingLinks || !linkInput.trim()}
              className="w-full py-2.5 px-4 bg-[#1db954] hover:bg-[#1ed760] disabled:opacity-50 text-black font-semibold text-sm rounded-lg flex items-center justify-center gap-2 transition-colors"
            >
              <Download className="w-4 h-4" />
              {importingLinks ? 'Importando playlists...' : 'Importar playlists'}
            </button>
          </form>
        </section>

        {/* Card 2: Favorites & CSV / Text Importer */}
        <section className="bg-[#141419] border border-zinc-800/90 rounded-xl p-6 flex flex-col justify-between gap-5">
          <form onSubmit={handleImportManual} className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <Heart className="w-5 h-5 text-[#1db954]" />
                <h2 className="text-base font-semibold text-white">
                  Favoritos o archivo CSV
                </h2>
              </div>

              <label className="px-2.5 py-1 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-md cursor-pointer flex items-center gap-1.5 transition-colors">
                <Upload className="w-3.5 h-3.5" />
                <span>Subir CSV</span>
                <input
                  type="file"
                  accept=".csv,.txt"
                  onChange={handleCsvFileUpload}
                  className="hidden"
                />
              </label>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed">
              Pega tus canciones favoritas (una por línea como <code className="text-zinc-200">Canción - Artista</code>) o carga un archivo CSV exportado.
            </p>

            <div className="flex items-center gap-1 bg-zinc-900 p-1 rounded-lg">
              <button
                type="button"
                onClick={() => setManualDestination('favorites')}
                className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  manualDestination === 'favorites'
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Añadir a Tus Me Gusta
              </button>
              <button
                type="button"
                onClick={() => setManualDestination('playlist')}
                className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  manualDestination === 'playlist'
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Crear como Playlist
              </button>
            </div>

            {manualDestination === 'playlist' && (
              <input
                type="text"
                value={manualPlaylistName}
                onChange={(e) => setManualPlaylistName(e.target.value)}
                placeholder="Nombre de la playlist"
                className="w-full px-3 py-2 text-xs bg-zinc-900 border border-zinc-700 rounded-lg text-white placeholder-zinc-500 focus:outline-none focus:border-[#1db954]"
              />
            )}

            <textarea
              rows={4}
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              placeholder={'Noches de Bohemia - Navajita Plateá\nLa Flaca - Jarabe de Palo\nEntre Dos Aguas - Paco de Lucía'}
              className="w-full px-3.5 py-2.5 text-sm bg-zinc-900 border border-zinc-700 rounded-lg text-white placeholder-zinc-500 focus:outline-none focus:border-[#1db954] resize-none"
            />

            <button
              type="submit"
              disabled={importingManual || !manualText.trim()}
              className="w-full py-2.5 px-4 bg-zinc-100 hover:bg-white disabled:opacity-50 text-black font-semibold text-sm rounded-lg flex items-center justify-center gap-2 transition-colors"
            >
              <FileText className="w-4 h-4" />
              {importingManual ? 'Guardando canciones...' : 'Importar canciones'}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
