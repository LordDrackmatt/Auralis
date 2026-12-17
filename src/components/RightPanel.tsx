import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Play, Plus, Trash2, X } from 'lucide-react';
import { audioEngine, EQ_PRESETS, type EqBands } from '../audio/audioEngine';
import type { ArtistBioMetadata, EqualizerPreset, LyricLine, Track } from '../types/music';
import type { RightDrawerTab } from './PlayerBar';
import { CoverImage } from './CoverImage';

interface TrackLyricsState {
  loading?: boolean;
  synced?: boolean;
  lines?: LyricLine[];
  plainLines?: string[];
}

interface RightPanelProps {
  activeTab: Exclude<RightDrawerTab, null>;
  currentTrack: Track | null;
  artistInfo?: ArtistBioMetadata;
  lyricsData?: TrackLyricsState;
  isPlaying: boolean;
  positionSec: number;
  queue: Track[];
  upcomingContext: Track[];
  isFavorite: boolean;
  followedArtists: Set<string>;
  eqPreset: EqualizerPreset;
  eqBands: EqBands;
  onClose: () => void;
  onSelectTab: (tab: Exclude<RightDrawerTab, null>) => void;
  onPlayTrack: (track: Track) => void;
  onSeek: (sec: number) => void;
  onToggleFavorite: () => void;
  onToggleFollowArtist: (artistName: string) => void;
  onOpenArtist: (artistName: string) => void;
  onOpenAlbum: (albumName: string, artistName?: string, albumId?: string) => void;
  onMoveQueueItem: (fromIdx: number, toIdx: number) => void;
  onRemoveFromQueue: (index: number) => void;
  onClearQueue: () => void;
  onSelectEqPreset: (preset: EqualizerPreset) => void;
  onUpdateEqBand: (band: keyof EqBands, value: number) => void;
}

export function RightPanel({
  activeTab,
  currentTrack,
  artistInfo,
  lyricsData,
  isPlaying,
  positionSec,
  queue,
  upcomingContext,
  isFavorite,
  followedArtists,
  eqPreset,
  eqBands,
  onClose,
  onSelectTab,
  onPlayTrack,
  onSeek,
  onToggleFavorite,
  onToggleFollowArtist,
  onOpenArtist,
  onOpenAlbum,
  onMoveQueueItem,
  onRemoveFromQueue,
  onClearQueue,
  onSelectEqPreset,
  onUpdateEqBand,
}: RightPanelProps) {
  const [spectrum, setSpectrum] = useState<number[]>(() => Array.from({ length: 20 }, () => 0.1));
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (activeTab !== 'eq') return;
    const id = window.setInterval(() => {
      setSpectrum(audioEngine.getSpectrumBars(20));
    }, 65);
    return () => window.clearInterval(id);
  }, [activeTab, isPlaying]);

  const isMusicTrack =
    currentTrack && currentTrack.source !== 'radio' && currentTrack.source !== 'podcast';
  const primaryArtistName = currentTrack?.artist.split(/,|&|\bfeat\.?\b/i)[0]?.trim() || currentTrack?.artist || '';
  const isArtistFollowed = Boolean(
    primaryArtistName &&
      (followedArtists.has(primaryArtistName) ||
        (currentTrack ? followedArtists.has(currentTrack.artist) : false)),
  );

  const syncedLines =
    currentTrack?.lyrics && currentTrack.lyrics.length > 0
      ? currentTrack.lyrics
      : lyricsData?.lines ?? [];
  const plainLines =
    currentTrack?.plainLyrics && currentTrack.plainLyrics.length > 0
      ? currentTrack.plainLyrics
      : lyricsData?.plainLines ?? [];

  const activeLyricIndex = syncedLines.findIndex((line, i) => {
    const nextLine = syncedLines[i + 1];
    return positionSec >= line.timeSec && (!nextLine || positionSec < nextLine.timeSec);
  });

  useEffect(() => {
    if (activeTab !== 'lyrics' || activeLyricIndex < 0) return;
    activeLyricRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeTab, activeLyricIndex]);

  const nextUp = queue[0] ?? upcomingContext[0] ?? null;

  return (
    <aside className="fixed right-2 top-14 bottom-20 w-[min(340px,calc(100vw-16px))] z-40 shadow-2xl border border-white/10 xl:static xl:h-full xl:w-80 2xl:w-[340px] xl:shadow-none xl:border-0 bg-[#121212] rounded-lg flex flex-col shrink-0 overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
        <div className="flex items-center gap-1 overflow-x-auto">
          {(
            [
              { id: 'nowPlaying', label: 'Sonando' },
              { id: 'queue', label: 'Cola' },
              { id: 'lyrics', label: 'Letras' },
              { id: 'eq', label: 'Audio' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={`px-2.5 py-1 text-xs font-semibold rounded-full transition-colors whitespace-nowrap shrink-0 ${
                activeTab === tab.id
                  ? 'bg-white text-black'
                  : 'text-zinc-400 hover:text-white hover:bg-white/10'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar panel"
          className="p-1.5 text-zinc-400 hover:text-white rounded-full hover:bg-white/10 transition-colors shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {/* NOW PLAYING VIEW (Spotify signature right panel) */}
        {activeTab === 'nowPlaying' && (
          <div className="space-y-5">
            {currentTrack ? (
              <>
                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (currentTrack.source === 'radio' || currentTrack.source === 'podcast') {
                        onOpenAlbum(currentTrack.album, currentTrack.artist, currentTrack.albumId);
                      } else {
                        onOpenAlbum(currentTrack.album, currentTrack.artist, currentTrack.albumId);
                      }
                    }}
                    className="w-full aspect-square rounded-lg overflow-hidden block group"
                  >
                    <CoverImage
                      src={currentTrack.coverUrl}
                      alt={currentTrack.title}
                      sizeClass="w-full h-full"
                      className="group-hover:scale-[1.02] transition-transform duration-300"
                    />
                  </button>

                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenAlbum(currentTrack.album, currentTrack.artist, currentTrack.albumId)
                        }
                        className="text-lg font-bold text-white hover:underline truncate block text-left w-full"
                      >
                        {currentTrack.title}
                      </button>
                      {isMusicTrack ? (
                        <button
                          type="button"
                          onClick={() => onOpenArtist(primaryArtistName)}
                          className="text-sm text-zinc-400 hover:text-white hover:underline truncate block text-left w-full"
                        >
                          {currentTrack.artist}
                        </button>
                      ) : (
                        <p className="text-sm text-zinc-400 truncate">
                          {currentTrack.artist}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={onToggleFavorite}
                      aria-label={isFavorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
                      className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-1 transition-colors ${
                        isFavorite
                          ? 'bg-[#1db954] text-black'
                          : 'border border-zinc-500 text-zinc-300 hover:border-white hover:text-white'
                      }`}
                    >
                      {isFavorite ? <Check className="w-4 h-4 stroke-[3]" /> : <Plus className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {(currentTrack.source === 'radio' || currentTrack.source === 'podcast') && (
                  <div className="bg-[#1f1f1f] rounded-lg p-4 space-y-2">
                    <p className="text-xs font-bold text-[#1db954] uppercase tracking-wide">
                      {currentTrack.source === 'radio' ? 'Emisora en directo' : 'Episodio de podcast'}
                    </p>
                    <p className="text-sm font-bold text-white">{currentTrack.album}</p>
                    <p className="text-xs text-zinc-300 leading-relaxed">
                      {currentTrack.subtitle || `${currentTrack.genre} · ${currentTrack.artist}`}
                    </p>
                  </div>
                )}

                {isMusicTrack && (
                  <div className="bg-[#1f1f1f] rounded-lg overflow-hidden">
                    <button
                      type="button"
                      onClick={() => onOpenArtist(primaryArtistName)}
                      className="relative w-full h-36 block text-left group overflow-hidden"
                    >
                      <CoverImage
                        src={artistInfo?.coverUrl || currentTrack.coverUrl}
                        alt={primaryArtistName}
                        sizeClass="w-full h-full"
                        className="group-hover:scale-105 transition-transform duration-300"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-black/20 p-3.5 flex flex-col justify-between">
                        <span className="text-xs font-bold text-white drop-shadow">
                          Acerca del artista
                        </span>
                        <span className="text-base font-extrabold text-white truncate drop-shadow">
                          {primaryArtistName}
                        </span>
                      </div>
                    </button>
                    <div className="p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenArtist(primaryArtistName)}
                          className="text-xs font-semibold text-zinc-300 hover:text-white hover:underline truncate text-left"
                        >
                          {artistInfo?.genres?.length
                            ? artistInfo.genres.slice(0, 2).join(' · ')
                            : currentTrack.genre || 'Artista'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleFollowArtist(primaryArtistName)}
                          className={`px-3 py-1 rounded-full text-xs font-bold border transition-colors shrink-0 ${
                            isArtistFollowed
                              ? 'border-[#1db954] text-[#1db954] bg-[#1db954]/10'
                              : 'border-zinc-500 text-white hover:border-white'
                          }`}
                        >
                          {isArtistFollowed ? 'Siguiendo' : 'Seguir'}
                        </button>
                      </div>
                      {(artistInfo?.bio || artistInfo?.description) && (
                        <p className="text-xs text-zinc-400 line-clamp-3 leading-relaxed">
                          {artistInfo.bio || artistInfo.description}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {/* Next in queue card */}
                {nextUp && (
                  <div className="bg-[#1f1f1f] rounded-lg p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-white">Siguiente en la cola</span>
                      <button
                        type="button"
                        onClick={() => onSelectTab('queue')}
                        className="text-xs font-semibold text-zinc-400 hover:text-white"
                      >
                        Abrir cola
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => onPlayTrack(nextUp)}
                      className="w-full flex items-center gap-3 p-1.5 -mx-1.5 rounded hover:bg-white/10 transition-colors text-left group"
                    >
                      <div className="relative">
                        <CoverImage
                          src={nextUp.coverUrl}
                          alt={nextUp.title}
                          sizeClass="w-10 h-10"
                          className="rounded"
                        />
                        <Play className="w-4 h-4 text-white fill-white absolute inset-0 m-auto opacity-0 group-hover:opacity-100" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-white truncate">{nextUp.title}</p>
                        <p className="text-[11px] text-zinc-400 truncate">{nextUp.artist}</p>
                      </div>
                    </button>
                  </div>
                )}
              </>
            ) : (
              <p className="text-xs text-zinc-500 py-8 text-center">
                Reproduce una canción para ver los detalles.
              </p>
            )}
          </div>
        )}

        {/* QUEUE TAB */}
        {activeTab === 'queue' && (
          <div className="space-y-5">
            {currentTrack && (
              <div>
                <h3 className="text-xs font-bold text-zinc-400 mb-2">Sonando ahora</h3>
                <div className="flex items-center gap-3 p-2 rounded-md bg-white/[0.06]">
                  <CoverImage
                    src={currentTrack.coverUrl}
                    alt={currentTrack.title}
                    sizeClass="w-10 h-10"
                    className="rounded"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#1db954] truncate">{currentTrack.title}</p>
                    <p className="text-xs text-zinc-400 truncate">{currentTrack.artist}</p>
                  </div>
                </div>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-bold text-zinc-400">
                  Siguiente en la cola ({queue.length})
                </h3>
                {queue.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearQueue}
                    className="text-xs font-semibold text-zinc-400 hover:text-white transition-colors"
                  >
                    Vaciar
                  </button>
                )}
              </div>

              {queue.length === 0 ? (
                <p className="text-xs text-zinc-500 py-4 text-center border border-white/10 rounded-lg">
                  No hay canciones añadidas manualmente a la cola.
                </p>
              ) : (
                <div className="space-y-1">
                  {queue.map((track, idx) => (
                    <div
                      key={`${track.id}-${idx}`}
                      className="group flex items-center justify-between gap-2 p-2 rounded-md hover:bg-white/[0.06] transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => onPlayTrack(track)}
                        className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                      >
                        <CoverImage
                          src={track.coverUrl}
                          alt={track.title}
                          sizeClass="w-9 h-9"
                          className="rounded"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-white truncate">{track.title}</p>
                          <p className="text-[11px] text-zinc-400 truncate">{track.artist}</p>
                        </div>
                      </button>
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => onMoveQueueItem(idx, idx - 1)}
                          aria-label="Subir en la cola"
                          className="p-1 text-zinc-400 hover:text-white disabled:opacity-30"
                        >
                          <ChevronUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === queue.length - 1}
                          onClick={() => onMoveQueueItem(idx, idx + 1)}
                          aria-label="Bajar en la cola"
                          className="p-1 text-zinc-400 hover:text-white disabled:opacity-30"
                        >
                          <ChevronDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveFromQueue(idx)}
                          aria-label={`Quitar ${track.title} de la cola`}
                          className="p-1 text-zinc-400 hover:text-rose-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {upcomingContext.length > 0 && (
              <div>
                <h3 className="text-xs font-bold text-zinc-400 mb-2">A continuación</h3>
                <div className="space-y-1">
                  {upcomingContext.slice(0, 8).map((track, idx) => (
                    <button
                      key={`${track.id}-up-${idx}`}
                      type="button"
                      onClick={() => onPlayTrack(track)}
                      className="w-full flex items-center gap-2.5 p-2 rounded-md hover:bg-white/[0.06] text-left transition-colors"
                    >
                      <CoverImage
                        src={track.coverUrl}
                        alt={track.title}
                        sizeClass="w-9 h-9"
                        className="rounded"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-zinc-200 truncate">{track.title}</p>
                        <p className="text-[11px] text-zinc-400 truncate">{track.artist}</p>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* LYRICS TAB */}
        {activeTab === 'lyrics' && (
          <div className="space-y-4">
            {currentTrack ? (
              <>
                <div className="pb-3 border-b border-white/10">
                  <p className="text-sm font-bold text-white">{currentTrack.title}</p>
                  <p className="text-xs text-zinc-400">{currentTrack.artist}</p>
                </div>

                {syncedLines.length > 0 ? (
                  <div className="space-y-3 py-2">
                    {syncedLines.map((line, i) => {
                      const active = i === activeLyricIndex;
                      return (
                        <button
                          key={`${line.timeSec}-${i}`}
                          ref={active ? activeLyricRef : undefined}
                          type="button"
                          onClick={() => onSeek(line.timeSec)}
                          className={`block text-left text-base leading-relaxed transition-colors duration-150 hover:text-white ${
                            active ? 'text-white font-bold' : 'text-zinc-500 font-medium'
                          }`}
                        >
                          {line.text}
                        </button>
                      );
                    })}
                  </div>
                ) : plainLines.length > 0 ? (
                  <div className="space-y-2.5 py-2">
                    <p className="text-[11px] text-zinc-500 uppercase tracking-wide font-semibold">
                      Letra sin sincronización
                    </p>
                    {plainLines.map((line, i) => (
                      <p
                        key={i}
                        className="text-sm text-zinc-200 leading-relaxed font-medium"
                      >
                        {line}
                      </p>
                    ))}
                  </div>
                ) : lyricsData?.loading ? (
                  <div className="py-10 text-center space-y-2">
                    <p className="text-sm text-zinc-300">Buscando letra de la canción...</p>
                  </div>
                ) : (
                  <div className="py-10 text-center space-y-2">
                    <p className="text-sm text-zinc-300">Letra no disponible para esta pista</p>
                    <p className="text-xs text-zinc-500">
                      Álbum: {currentTrack.album}
                    </p>
                  </div>
                )}
              </>
            ) : (
              <p className="text-xs text-zinc-500 py-8 text-center">
                Reproduce una canción para ver su letra.
              </p>
            )}
          </div>
        )}

        {/* EQUALIZER TAB */}
        {activeTab === 'eq' && (
          <div className="space-y-6">
            <div>
              <h3 className="text-xs font-semibold text-zinc-400 mb-3">Espectro en tiempo real</h3>
              <div className="h-24 bg-black border border-white/10 rounded-lg p-3 flex items-end justify-between gap-1">
                {spectrum.map((val, idx) => (
                  <div
                    key={idx}
                    className="flex-1 bg-[#1db954] rounded-t-sm transition-all duration-75"
                    style={{ height: `${Math.round(val * 100)}%`, opacity: isPlaying ? 0.9 : 0.25 }}
                  />
                ))}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold text-zinc-400 mb-2.5">Perfiles de ecualización</h3>
              <div className="grid grid-cols-2 gap-1.5">
                {(Object.keys(EQ_PRESETS) as EqualizerPreset[])
                  .filter((p) => p !== 'custom')
                  .map((presetKey) => (
                    <button
                      key={presetKey}
                      type="button"
                      onClick={() => onSelectEqPreset(presetKey)}
                      className={`px-3 py-2 text-xs font-medium rounded-lg border text-left transition-colors ${
                        eqPreset === presetKey
                          ? 'bg-[#1db954]/15 border-[#1db954] text-white'
                          : 'bg-[#1f1f1f] border-transparent text-zinc-300 hover:bg-white/10'
                      }`}
                    >
                      {EQ_PRESETS[presetKey].label}
                    </button>
                  ))}
              </div>
            </div>

            <div className="space-y-4 pt-2 border-t border-white/10">
              {(
                [
                  { key: 'low', label: 'Graves (140 Hz)' },
                  { key: 'mid', label: 'Medios (1 kHz)' },
                  { key: 'high', label: 'Agudos (5.2 kHz)' },
                ] as const
              ).map((band) => (
                <div key={band.key} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-300">{band.label}</span>
                    <span className="font-mono-tabular text-zinc-400">
                      {eqBands[band.key] > 0 ? `+${eqBands[band.key]}` : eqBands[band.key]} dB
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={1}
                    value={eqBands[band.key]}
                    onChange={(e) => onUpdateEqBand(band.key, Number(e.target.value))}
                    className="w-full accent-[#1db954]"
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
