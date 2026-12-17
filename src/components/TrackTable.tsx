import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Disc3,
  Heart,
  ListPlus,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Trash2,
  User,
} from 'lucide-react';
import type { Playlist, Track } from '../types/music';
import { formatDurationMs } from '../lib/formatters';
import { CoverImage } from './CoverImage';

interface TrackTableProps {
  tracks: Track[];
  currentTrackId: string | null;
  isPlaying: boolean;
  favoriteIds: Set<string>;
  playlists: Playlist[];
  onPlayTrack: (track: Track, list: Track[]) => void;
  onTogglePlay: () => void;
  onToggleFavorite: (track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onAddToPlaylist: (playlistId: string, track: Track) => void;
  onRemoveFromPlaylist?: (trackId: string) => void;
  onOpenArtist?: (artistName: string) => void;
  onOpenAlbum?: (albumName: string, artistName?: string, albumId?: string) => void;
  inlineEntityLinks?: boolean;
  showAlbumColumn?: boolean;
  emptyMessage?: string;
}

export function TrackTable({
  tracks,
  currentTrackId,
  isPlaying,
  favoriteIds,
  playlists,
  onPlayTrack,
  onTogglePlay,
  onToggleFavorite,
  onAddToQueue,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onOpenArtist,
  onOpenAlbum,
  inlineEntityLinks = true,
  showAlbumColumn = true,
  emptyMessage = 'No hay canciones en esta lista todavía.',
}: TrackTableProps) {
  const [openMenuIdx, setOpenMenuIdx] = useState<number | null>(null);
  const [showPlaylistSub, setShowPlaylistSub] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openMenuIdx === null) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpenMenuIdx(null);
        setShowPlaylistSub(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenuIdx(null);
        setShowPlaylistSub(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuIdx]);

  if (tracks.length === 0) {
    return (
      <div className="py-12 px-4 text-center border border-zinc-800/80 rounded-xl bg-zinc-900/40">
        <p className="text-sm text-zinc-400">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="w-full">
      <div
        className={`grid items-center gap-2 sm:gap-3 px-2 sm:px-3 py-2 text-xs font-medium text-zinc-400 border-b border-white/10 ${
          showAlbumColumn
            ? 'grid-cols-[28px_minmax(0,1fr)_auto] sm:grid-cols-[40px_minmax(0,1.5fr)_minmax(0,1fr)_120px]'
            : 'grid-cols-[28px_minmax(0,1fr)_auto] sm:grid-cols-[36px_minmax(0,1fr)_110px]'
        }`}
      >
        <span className="text-center">#</span>
        <span>Título</span>
        {showAlbumColumn && <span className="hidden sm:block">Álbum</span>}
        <span className="text-right pr-2">Duración</span>
      </div>

      <div className="mt-1 space-y-0.5">
        {tracks.map((track, idx) => {
          const isCurrent = track.id === currentTrackId;
          const isLiked = favoriteIds.has(track.id);
          const menuOpen = openMenuIdx === idx;

          return (
            <div
              key={`${track.id}-${idx}`}
              onClick={() => {
                if (isCurrent) onTogglePlay();
                else onPlayTrack(track, tracks);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setShowPlaylistSub(false);
                setOpenMenuIdx(menuOpen ? null : idx);
              }}
              className={`group relative grid items-center gap-2 sm:gap-3 px-2 sm:px-3 py-2 rounded-md cursor-pointer transition-colors duration-100 ${
                showAlbumColumn
                  ? 'grid-cols-[28px_minmax(0,1fr)_auto] sm:grid-cols-[40px_minmax(0,1.5fr)_minmax(0,1fr)_120px]'
                  : 'grid-cols-[28px_minmax(0,1fr)_auto] sm:grid-cols-[36px_minmax(0,1fr)_110px]'
              } ${isCurrent ? 'bg-white/10' : 'hover:bg-white/[0.07]'}`}
            >
              {/* Index / Play toggle */}
              <div className="flex items-center justify-center">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isCurrent) onTogglePlay();
                    else onPlayTrack(track, tracks);
                  }}
                  aria-label={isCurrent && isPlaying ? `Pausar ${track.title}` : `Reproducir ${track.title}`}
                  className="w-8 h-8 flex items-center justify-center rounded text-zinc-400 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1db954]"
                >
                  {isCurrent && isPlaying ? (
                    <>
                      <span className="group-hover:hidden flex items-end gap-[2px] h-3.5" aria-hidden="true">
                        <span className="w-[3px] bg-[#1db954] h-3" />
                        <span className="w-[3px] bg-[#1db954] h-1.5" />
                        <span className="w-[3px] bg-[#1db954] h-3.5" />
                      </span>
                      <Pause className="w-4 h-4 hidden group-hover:block text-[#1db954] fill-[#1db954]" />
                    </>
                  ) : (
                    <>
                      <span className={`group-hover:hidden text-xs font-mono-tabular ${isCurrent ? 'text-[#1db954] font-semibold' : 'text-zinc-400'}`}>
                        {idx + 1}
                      </span>
                      <Play className="w-4 h-4 hidden group-hover:block text-white fill-white" />
                    </>
                  )}
                </button>
              </div>

              {/* Cover + Title + Artist */}
              <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                <CoverImage
                  src={track.coverUrl}
                  alt={`Portada de ${track.album || track.title}`}
                  sizeClass="w-10 h-10"
                  className="rounded"
                />
                <div className="flex-1 min-w-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isCurrent) onTogglePlay();
                      else onPlayTrack(track, tracks);
                    }}
                    className={`text-sm font-medium truncate block text-left w-full hover:underline ${
                      isCurrent ? 'text-[#1db954]' : 'text-white'
                    }`}
                  >
                    {track.title || 'Pista sin título'}
                  </button>
                  <div className="flex items-center gap-1.5 text-xs text-zinc-400 truncate">
                    {track.explicit && (
                      <span
                        title="Contenido explícito"
                        className="inline-flex items-center justify-center w-3.5 h-3.5 text-[9px] font-bold bg-zinc-400 text-black rounded-[2px] shrink-0"
                      >
                        E
                      </span>
                    )}
                    {inlineEntityLinks && onOpenArtist && track.source !== 'radio' && track.source !== 'podcast' ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenArtist(track.artist);
                        }}
                        className="truncate hover:text-white hover:underline text-left"
                      >
                        {track.artist || 'Desconocido'}
                      </button>
                    ) : (
                      <span className="truncate">{track.artist || 'Desconocido'}</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Album */}
              {showAlbumColumn && (
                <div className="hidden sm:block min-w-0">
                  {inlineEntityLinks && onOpenAlbum ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenAlbum(track.album, track.artist, track.albumId);
                      }}
                      className="text-xs text-zinc-400 hover:text-white hover:underline truncate block max-w-full text-left"
                    >
                      {track.album}
                    </button>
                  ) : (
                    <p className="text-xs text-zinc-400 truncate">{track.album}</p>
                  )}
                </div>
              )}

              {/* Actions + Duration */}
              <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => onToggleFavorite(track)}
                  aria-label={isLiked ? `Quitar ${track.title} de favoritos` : `Guardar ${track.title} en favoritos`}
                  className={`w-6 h-6 rounded-full flex items-center justify-center transition-all ${
                    isLiked
                      ? 'bg-[#1db954] text-black opacity-100'
                      : 'text-zinc-400 opacity-70 sm:opacity-0 group-hover:opacity-100 hover:text-white'
                  }`}
                >
                  {isLiked ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : <Plus className="w-4 h-4" />}
                </button>

                <span className="w-11 text-right text-xs font-mono-tabular text-zinc-400">
                  {formatDurationMs(track.durationMs)}
                </span>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setShowPlaylistSub(false);
                      setOpenMenuIdx(menuOpen ? null : idx);
                    }}
                    aria-label={`Opciones de ${track.title}`}
                    className={`p-1 rounded text-zinc-400 hover:text-white transition-opacity ${
                      menuOpen ? 'opacity-100 text-white' : 'opacity-70 sm:opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>

                  {menuOpen && (
                    <div className="absolute right-0 top-7 z-40 w-56 bg-[#282828] border border-white/10 rounded-md shadow-2xl py-1 text-xs text-zinc-200">
                      <button
                        type="button"
                        onClick={() => {
                          onAddToQueue(track);
                          setOpenMenuIdx(null);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-white/10 text-left"
                      >
                        <ListPlus className="w-4 h-4 text-zinc-400" />
                        <span>Añadir a la cola</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          onToggleFavorite(track);
                          setOpenMenuIdx(null);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-white/10 text-left"
                      >
                        <Heart className={`w-4 h-4 ${isLiked ? 'text-[#1db954] fill-[#1db954]' : 'text-zinc-400'}`} />
                        <span>{isLiked ? 'Quitar de Canciones que te gustan' : 'Guardar en Canciones que te gustan'}</span>
                      </button>

                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setShowPlaylistSub((s) => !s)}
                          className="w-full flex items-center justify-between px-3 py-2 hover:bg-white/10 text-left"
                        >
                          <span className="flex items-center gap-2.5">
                            <Plus className="w-4 h-4 text-zinc-400" />
                            <span>Añadir a playlist</span>
                          </span>
                          <span className="text-zinc-400">›</span>
                        </button>

                        {showPlaylistSub && (
                          <div className="border-t border-white/10 bg-[#222222] max-h-40 overflow-y-auto">
                            {playlists.map((pl) => (
                              <button
                                key={pl.id}
                                type="button"
                                onClick={() => {
                                  onAddToPlaylist(pl.id, track);
                                  setOpenMenuIdx(null);
                                  setShowPlaylistSub(false);
                                }}
                                className="w-full text-left pl-9 pr-3 py-1.5 hover:bg-white/10 truncate text-zinc-200"
                              >
                                {pl.name}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {onOpenArtist && track.source !== 'radio' && track.source !== 'podcast' && (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenArtist(track.artist);
                            setOpenMenuIdx(null);
                          }}
                          className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-white/10 text-left"
                        >
                          <User className="w-4 h-4 text-zinc-400" />
                          <span>Ir al artista</span>
                        </button>
                      )}

                      {onOpenAlbum && (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenAlbum(track.album, track.artist, track.albumId);
                            setOpenMenuIdx(null);
                          }}
                          className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-white/10 text-left"
                        >
                          <Disc3 className="w-4 h-4 text-zinc-400" />
                          <span>Ir al álbum</span>
                        </button>
                      )}

                      {onRemoveFromPlaylist && (
                        <button
                          type="button"
                          onClick={() => {
                            onRemoveFromPlaylist(track.id);
                            setOpenMenuIdx(null);
                          }}
                          className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-white/10 text-rose-300 text-left border-t border-white/10"
                        >
                          <Trash2 className="w-4 h-4" />
                          <span>Quitar de esta playlist</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
