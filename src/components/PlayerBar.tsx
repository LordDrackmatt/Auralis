import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ListMusic,
  Maximize2,
  Mic2,
  MonitorSpeaker,
  Pause,
  Play,
  PlaySquare,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AudioQuality, RepeatMode, Track } from '../types/music';
import { formatSeconds } from '../lib/formatters';
import { CoverImage } from './CoverImage';

export type RightDrawerTab = 'nowPlaying' | 'queue' | 'lyrics' | 'eq' | null;

interface PlayerBarProps {
  currentTrack: Track | null;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeatMode: RepeatMode;
  isFavorite: boolean;
  activeDrawer: RightDrawerTab;
  audioQuality: AudioQuality;
  sleepMinutesLeft: number | null;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (sec: number) => void;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleFavorite: () => void;
  onToggleDrawer: (tab: Exclude<RightDrawerTab, null>) => void;
  onOpenArtist: (artistName: string) => void;
  onOpenAlbum: (albumName: string, artistName?: string, albumId?: string) => void;
  onOpenRadio?: () => void;
  onOpenPodcast?: (podcastId: string, title?: string, author?: string, coverUrl?: string) => void;
  onChangeQuality: (q: AudioQuality) => void;
  onSetSleepTimer: (mins: number | null) => void;
  onOpenFullscreen: () => void;
}

export function PlayerBar({
  currentTrack,
  isPlaying,
  positionSec,
  durationSec,
  volume,
  muted,
  shuffle,
  repeatMode,
  isFavorite,
  activeDrawer,
  audioQuality,
  sleepMinutesLeft,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onVolumeChange,
  onToggleMute,
  onToggleShuffle,
  onCycleRepeat,
  onToggleFavorite,
  onToggleDrawer,
  onOpenArtist,
  onOpenAlbum,
  onOpenRadio,
  onOpenPodcast,
  onChangeQuality,
  onSetSleepTimer,
  onOpenFullscreen,
}: PlayerBarProps) {
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false);
  const deviceMenuRef = useRef<HTMLDivElement>(null);
  const progressPct = durationSec > 0 ? Math.min(100, (positionSec / durationSec) * 100) : 0;
  const volPct = (muted ? 0 : volume) * 100;

  useEffect(() => {
    if (!deviceMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (deviceMenuRef.current && !deviceMenuRef.current.contains(e.target as Node)) {
        setDeviceMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDeviceMenuOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [deviceMenuOpen]);

  return (
    <footer className="min-h-[80px] bg-black px-3 md:px-4 pb-1 flex items-center justify-between gap-2 md:gap-4 shrink-0 z-30">
      {/* Left: Track Info */}
      <div className="flex items-center gap-2.5 md:gap-3 flex-1 min-w-0 sm:flex-none sm:w-[220px] md:w-[250px] lg:w-[300px]">
        {currentTrack ? (
          <>
            <button
              type="button"
              onClick={() => onToggleDrawer('nowPlaying')}
              className="shrink-0 rounded overflow-hidden hover:opacity-90 transition-opacity"
            >
              <CoverImage
                src={currentTrack.coverUrl}
                alt={currentTrack.title}
                sizeClass="w-14 h-14"
                className="rounded"
              />
            </button>
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => {
                  if (currentTrack.source === 'radio') {
                    onOpenRadio?.();
                  } else if (currentTrack.source === 'podcast' && currentTrack.albumId) {
                    onOpenPodcast?.(
                      currentTrack.albumId,
                      currentTrack.album,
                      currentTrack.artist,
                      currentTrack.coverUrl,
                    );
                  } else {
                    onOpenAlbum(currentTrack.album, currentTrack.artist, currentTrack.albumId);
                  }
                }}
                className="text-sm font-medium text-white hover:underline truncate block text-left w-full"
              >
                {currentTrack.title}
              </button>
              {currentTrack.source === 'radio' || currentTrack.source === 'podcast' ? (
                <p className="text-xs text-zinc-400 truncate">
                  {currentTrack.artist}
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenArtist(currentTrack.artist)}
                  className="text-xs text-zinc-400 hover:text-white hover:underline truncate block text-left w-full"
                >
                  {currentTrack.artist}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onToggleFavorite}
              aria-label={isFavorite ? 'Quitar de Canciones que te gustan' : 'Guardar en Canciones que te gustan'}
              className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                isFavorite
                  ? 'bg-[#1db954] text-black'
                  : 'border border-zinc-400 text-zinc-400 hover:border-white hover:text-white'
              }`}
            >
              {isFavorite ? <Check className="w-3 h-3 stroke-[3]" /> : <Plus className="w-3.5 h-3.5" />}
            </button>
          </>
        ) : (
          <div className="text-xs text-zinc-500">Elige una canción para empezar</div>
        )}
      </div>

      {/* Center: Playback Controls & Scrubber */}
      <div className="flex-1 max-w-[620px] flex flex-col items-center gap-1.5 min-w-0">
        <div className="flex items-center gap-2 sm:gap-4">
          <button
            type="button"
            onClick={onToggleShuffle}
            aria-label="Modo aleatorio"
            aria-pressed={shuffle}
            className={`hidden sm:inline-flex p-1.5 rounded transition-colors ${
              shuffle ? 'text-[#1db954]' : 'text-zinc-400 hover:text-white'
            }`}
          >
            <Shuffle className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onPrev}
            disabled={!currentTrack}
            aria-label="Canción anterior"
            className="p-1.5 text-zinc-300 hover:text-white disabled:opacity-40 transition-colors"
          >
            <SkipBack className="w-4 h-4 fill-current" />
          </button>

          <button
            type="button"
            onClick={onTogglePlay}
            disabled={!currentTrack}
            aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
            className="w-8 h-8 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-95 disabled:opacity-40 transition-transform"
          >
            {isPlaying ? (
              <Pause className="w-4 h-4 fill-black" />
            ) : (
              <Play className="w-4 h-4 fill-black ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onNext}
            disabled={!currentTrack}
            aria-label="Siguiente canción"
            className="p-1.5 text-zinc-300 hover:text-white disabled:opacity-40 transition-colors"
          >
            <SkipForward className="w-4 h-4 fill-current" />
          </button>

          <button
            type="button"
            onClick={onCycleRepeat}
            aria-label="Modo repetir"
            className={`hidden sm:inline-flex p-1.5 rounded transition-colors ${
              repeatMode !== 'off' ? 'text-[#1db954]' : 'text-zinc-400 hover:text-white'
            }`}
          >
            {repeatMode === 'one' ? (
              <Repeat1 className="w-4 h-4" />
            ) : (
              <Repeat className="w-4 h-4" />
            )}
          </button>
        </div>

        {currentTrack?.isLive ? (
          <div className="hidden sm:flex w-full items-center gap-2.5 justify-center">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-[#1db954]">
              <span className="w-2 h-2 rounded-full bg-[#1db954] animate-pulse" />
              EN DIRECTO
            </span>
            <div className="flex-1 max-w-[360px] h-1 bg-[#1db954]/70 rounded-full" />
            <span className="text-[11px] text-zinc-400 truncate max-w-[140px]">
              {currentTrack.genre}
            </span>
          </div>
        ) : (
          <div className="hidden sm:flex w-full items-center gap-2">
            <span className="text-[11px] font-mono-tabular text-zinc-400 w-9 text-right">
              {formatSeconds(positionSec)}
            </span>
            <div className="relative flex-1 h-4 flex items-center group">
              <div className="w-full h-1 bg-zinc-700 rounded-full overflow-hidden">
                <div
                  className="h-full bg-white group-hover:bg-[#1db954] transition-colors"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(1, durationSec)}
                value={Math.min(positionSec, durationSec)}
                onChange={(e) => onSeek(Number(e.target.value))}
                aria-label="Progreso de reproducción"
                className="sonora-range absolute inset-0 w-full opacity-0 group-hover:opacity-100"
              />
            </div>
            <span className="text-[11px] font-mono-tabular text-zinc-400 w-9">
              {formatSeconds(durationSec)}
            </span>
          </div>
        )}
      </div>

      {/* Right: Now Playing, Lyrics, Queue, EQ, Device/Quality, Volume, Fullscreen */}
      <div className="flex items-center justify-end gap-0.5 md:gap-1 md:w-[260px] lg:w-[320px] relative shrink-0">
        <button
          type="button"
          onClick={() => onToggleDrawer('nowPlaying')}
          title="Vista de reproducción actual"
          aria-label="Vista de reproducción actual"
          className={`hidden sm:inline-flex p-2 rounded transition-colors ${
            activeDrawer === 'nowPlaying' ? 'text-[#1db954]' : 'text-zinc-400 hover:text-white'
          }`}
        >
          <PlaySquare className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => onToggleDrawer('lyrics')}
          title="Letras"
          aria-label="Letras"
          className={`p-1.5 md:p-2 rounded transition-colors ${
            activeDrawer === 'lyrics' ? 'text-[#1db954]' : 'text-zinc-400 hover:text-white'
          }`}
        >
          <Mic2 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => onToggleDrawer('queue')}
          title="Cola"
          aria-label="Cola"
          className={`p-1.5 md:p-2 rounded transition-colors ${
            activeDrawer === 'queue' ? 'text-[#1db954]' : 'text-zinc-400 hover:text-white'
          }`}
        >
          <ListMusic className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => onToggleDrawer('eq')}
          title="Ecualizador"
          aria-label="Ecualizador"
          className={`hidden md:inline-flex p-2 rounded transition-colors ${
            activeDrawer === 'eq' ? 'text-[#1db954]' : 'text-zinc-400 hover:text-white'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4" />
        </button>

        {/* Connect / Quality / Sleep Timer */}
        <div ref={deviceMenuRef} className="relative hidden sm:block">
          <button
            type="button"
            onClick={() => setDeviceMenuOpen((o) => !o)}
            title="Calidad de audio y temporizador"
            aria-label="Calidad de audio y temporizador"
            className={`p-2 rounded transition-colors ${
              deviceMenuOpen || sleepMinutesLeft !== null
                ? 'text-[#1db954]'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            <MonitorSpeaker className="w-4 h-4" />
          </button>

          {deviceMenuOpen && (
            <div className="absolute right-0 bottom-11 w-64 bg-[#282828] border border-white/10 rounded-lg shadow-2xl p-3.5 space-y-3 text-xs z-50">
              <div className="space-y-1.5">
                <p className="font-bold text-white">Reproduciendo en este navegador</p>
                <p className="text-zinc-400">Calidad de audio</p>
                <div className="grid grid-cols-3 gap-1 bg-black/40 p-1 rounded">
                  {(
                    [
                      { id: 'normal', label: 'Normal' },
                      { id: 'high', label: 'Alta' },
                      { id: 'lossless', label: 'Estudio' },
                    ] as const
                  ).map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => onChangeQuality(q.id)}
                      className={`py-1 rounded font-medium ${
                        audioQuality === q.id
                          ? 'bg-[#1db954] text-black'
                          : 'text-zinc-300 hover:text-white'
                      }`}
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-2 border-t border-white/10 space-y-1.5">
                <p className="text-zinc-300 font-medium">
                  Temporizador{sleepMinutesLeft !== null ? ` (${sleepMinutesLeft} min)` : ''}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {[15, 30, 60].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        onSetSleepTimer(m);
                        setDeviceMenuOpen(false);
                      }}
                      className="px-2.5 py-1 bg-white/10 hover:bg-white/20 rounded text-zinc-200"
                    >
                      {m} min
                    </button>
                  ))}
                  {sleepMinutesLeft !== null && (
                    <button
                      type="button"
                      onClick={() => {
                        onSetSleepTimer(null);
                        setDeviceMenuOpen(false);
                      }}
                      className="px-2.5 py-1 bg-rose-500/20 text-rose-300 rounded"
                    >
                      Desactivar
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Volume */}
        <div className="hidden md:flex items-center gap-1.5 pl-1">
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Activar sonido' : 'Silenciar'}
            className="p-1.5 text-zinc-400 hover:text-white transition-colors"
          >
            {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <div className="relative w-20 h-4 flex items-center group">
            <div className="w-full h-1 bg-zinc-700 rounded-full overflow-hidden">
              <div
                className="h-full bg-white group-hover:bg-[#1db954] transition-colors"
                style={{ width: `${volPct}%` }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              aria-label="Volumen"
              className="sonora-range absolute inset-0 w-full opacity-0 group-hover:opacity-100"
            />
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenFullscreen}
          disabled={!currentTrack}
          title="Pantalla completa"
          aria-label="Abrir pantalla completa"
          className="p-2 text-zinc-400 hover:text-white disabled:opacity-40 transition-colors"
        >
          <Maximize2 className="w-4 h-4" />
        </button>
      </div>
    </footer>
  );
}
