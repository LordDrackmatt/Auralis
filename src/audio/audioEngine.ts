import { fetchFullTrackVideoIds, resolveAudioStreamUrl } from '../lib/apkFallback';
import type { EqualizerPreset, Track } from '../types/music';

export interface EqBands {
  low: number; // -12 to +12 dB
  mid: number;
  high: number;
}

export const EQ_PRESETS: Record<EqualizerPreset, { label: string; bands: EqBands }> = {
  flat: { label: 'Plano (Estudio)', bands: { low: 0, mid: 0, high: 0 } },
  bass: { label: 'Graves profundos', bands: { low: 7, mid: -1, high: 2 } },
  vocal: { label: 'Voces claras', bands: { low: -2, mid: 6, high: 3 } },
  electronic: { label: 'Electrónica', bands: { low: 6, mid: -2, high: 5 } },
  acoustic: { label: 'Acústico', bands: { low: 2, mid: 3, high: 4 } },
  custom: { label: 'Personalizado', bands: { low: 0, mid: 0, high: 0 } },
};

// Musical scales (Hz root notes in octave 3)
const SCALE_ROOTS = [130.81, 146.83, 164.81, 174.61, 196.0, 220.0, 246.94];
const PENTATONIC_RATIOS = [1, 1.122, 1.26, 1.498, 1.682, 2, 2.245, 2.52];
const CHORD_PROGRESSIONS = [
  [0, 2, 4], // I
  [3, 5, 7], // IV
  [4, 6, 8], // V
  [5, 7, 9], // vi
];

interface YTPlayerInstance {
  loadVideoById: (opts: { videoId: string; startSeconds?: number }) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
}

interface YTGlobal {
  Player: new (
    elementId: string | HTMLElement,
    options: {
      height?: string | number;
      width?: string | number;
      videoId?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
        onError?: (event: { data: number; target: YTPlayerInstance }) => void;
      };
    },
  ) => YTPlayerInstance;
}

interface NativeAudioBridge {
  setPlaybackState?: (playing: boolean, title: string, artist: string) => void;
}

declare global {
  interface Window {
    YT?: YTGlobal;
    onYouTubeIframeAPIReady?: () => void;
    SonoraNativeAudio?: NativeAudioBridge;
  }
}

type HtmlStreamKind = 'none' | 'unlock' | 'direct' | 'preview';

class SonoraAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private lowFilter: BiquadFilterNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private highFilter: BiquadFilterNode | null = null;
  private analyser: AnalyserNode | null = null;

  private htmlAudio: HTMLAudioElement | null = null;
  private htmlAudioUnlocked = false;
  private htmlStreamKind: HtmlStreamKind = 'none';
  private htmlStreamGen = 0;
  private htmlPendingStartSec = 0;
  private htmlPauseRecoverCount = 0;
  private htmlAutoResumeTimer: number | null = null;
  private onHtmlStreamFailCb: (() => void) | null = null;

  private usingHtmlStream = false;

  private ytPlayer: YTPlayerInstance | null = null;
  private ytReadyPromise: Promise<YTPlayerInstance | null> | null = null;
  private usingYouTubeStream = false;
  private ytCandidates: string[] = [];
  private ytCandidateIndex = 0;
  private ytHasStartedPlaying = false;
  private ytPollTimer: number | null = null;
  private ytWatchdogTimer: number | null = null;
  private ytBgFallbackTimer: number | null = null;
  private ytAutoResumeAttempts = 0;

  private fullTrackCache = new Map<string, string[]>();
  private inflightFullTrack = new Map<string, Promise<string[]>>();
  private playGeneration = 0;

  private currentTrack: Track | null = null;
  private isPlaying = false;
  private userPaused = false;
  private volume = 0.78;
  private muted = false;
  private eqBands: EqBands = { low: 0, mid: 0, high: 0 };

  private positionSec = 0;
  private durationSec = 180;
  private stepIndex = 0;
  private tickTimer: number | null = null;
  private synthTimer: number | null = null;
  private lastTickTime = 0;
  private nextSynthNoteTime = 0;
  private keepAliveAudio: HTMLAudioElement | null = null;
  private keepAliveUrl: string | null = null;
  private visibilityHooked = false;
  private htmlMidStreamRecoverCount = 0;

  private onTimeUpdateCb?: (posSec: number, durSec: number) => void;
  private onEndedCb?: () => void;
  private onErrorCb?: (message: string) => void;

  private syncNativeService(playing: boolean): void {
    try {
      const title = this.currentTrack?.title || 'Auralis';
      const artist = this.currentTrack?.artist || '';
      window.SonoraNativeAudio?.setPlaybackState?.(playing, title, artist);
    } catch {
      // Ignore native bridge absence on web
    }
  }

  private ensureVisibilityHooks(): void {
    if (this.visibilityHooked || typeof document === 'undefined') return;
    this.visibilityHooked = true;
    const recoverBackgroundPlayback = () => {
      if (!this.isPlaying || this.userPaused) return;
      if (this.ctx && this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => {});
      }
      if (this.usingHtmlStream && this.htmlAudio) {
        if (this.htmlAudio.paused && !this.htmlAudio.ended) {
          void this.htmlAudio.play().catch(() => {});
        }
      } else {
        this.startKeepAlive();
        if (this.usingYouTubeStream && this.ytPlayer) {
          try {
            const st = this.ytPlayer.getPlayerState?.();
            if (st === 2 || st === -1 || st === 5) {
              this.ytPlayer.playVideo();
            }
          } catch {
            // Ignore YT state errors
          }
        }
      }
    };
    document.addEventListener('visibilitychange', recoverBackgroundPlayback);
    window.addEventListener('pageshow', recoverBackgroundPlayback);
    window.addEventListener('online', recoverBackgroundPlayback);
  }

  private getSilentWavUrl(): string {
    if (this.keepAliveUrl) return this.keepAliveUrl;
    const sampleRate = 8000;
    const numSamples = sampleRate;
    const buffer = new ArrayBuffer(44 + numSamples);
    const view = new DataView(buffer);
    const writeStr = (offset: number, s: string) => {
      for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples, true);
    new Uint8Array(buffer, 44).fill(128);
    const blob = new Blob([buffer], { type: 'audio/wav' });
    this.keepAliveUrl = URL.createObjectURL(blob);
    return this.keepAliveUrl;
  }

  private ensureHtmlAudio(): HTMLAudioElement {
    if (this.htmlAudio) return this.htmlAudio;
    let audio = document.getElementById('sonora-primary-audio') as HTMLAudioElement | null;
    if (!audio) {
      audio = document.createElement('audio');
      audio.id = 'sonora-primary-audio';
      audio.style.display = 'none';
      audio.preload = 'auto';
      audio.setAttribute('playsinline', 'true');
      audio.setAttribute('webkit-playsinline', 'true');
      audio.setAttribute('x-webkit-airplay', 'allow');
      document.body.appendChild(audio);
    }

    audio.addEventListener('playing', () => {
      if (this.htmlStreamKind === 'unlock') return;
      this.htmlAudioUnlocked = true;
      this.htmlPauseRecoverCount = 0;
      this.htmlMidStreamRecoverCount = 0;
      this.stopKeepAlive();
    });

    audio.addEventListener('loadedmetadata', () => {
      if (this.htmlStreamKind === 'unlock' || this.htmlStreamKind === 'none') return;
      if (this.playGeneration !== this.htmlStreamGen) return;
      const track = this.currentTrack;
      if (!track) return;
      if (!track.isLive && audio!.duration && Number.isFinite(audio!.duration) && audio!.duration > 0) {
        this.durationSec = Math.max(1, Math.round(audio!.duration));
        if (this.htmlPendingStartSec > 0 && this.htmlPendingStartSec < this.durationSec) {
          try {
            audio!.currentTime = this.htmlPendingStartSec;
          } catch {
            // Ignore seek before ready
          }
          this.htmlPendingStartSec = 0;
        }
        this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
      }
    });

    audio.addEventListener('timeupdate', () => {
      if (this.htmlStreamKind === 'unlock' || this.htmlStreamKind === 'none') return;
      if (this.playGeneration !== this.htmlStreamGen || !this.usingHtmlStream) return;
      const track = this.currentTrack;
      if (!track) return;
      this.positionSec = track.isLive ? 0 : audio!.currentTime;
      this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
    });

    audio.addEventListener('pause', () => {
      if (this.htmlStreamKind === 'unlock' || this.htmlStreamKind === 'none') return;
      if (this.playGeneration !== this.htmlStreamGen || !this.usingHtmlStream) return;
      if (!this.isPlaying || this.userPaused || audio!.ended) return;
      if (this.htmlPauseRecoverCount < 6) {
        this.htmlPauseRecoverCount += 1;
        if (this.htmlAutoResumeTimer !== null) window.clearTimeout(this.htmlAutoResumeTimer);
        this.htmlAutoResumeTimer = window.setTimeout(() => {
          this.htmlAutoResumeTimer = null;
          if (
            this.htmlAudio === audio &&
            this.isPlaying &&
            !this.userPaused &&
            audio!.paused &&
            !audio!.ended
          ) {
            void audio!.play().catch(() => {});
          }
        }, 160);
      }
    });

    audio.addEventListener('ended', () => {
      if (this.htmlStreamKind === 'unlock' || this.htmlStreamKind === 'none') return;
      if (this.playGeneration !== this.htmlStreamGen || !this.usingHtmlStream) return;
      if (this.currentTrack?.isLive) return;
      this.startKeepAlive(true);
      this.isPlaying = false;
      this.onEndedCb?.();
    });

    audio.addEventListener('error', () => {
      if (this.htmlStreamKind === 'unlock' || this.htmlStreamKind === 'none') return;
      if (this.playGeneration !== this.htmlStreamGen) return;
      const failCb = this.onHtmlStreamFailCb;
      this.onHtmlStreamFailCb = null;
      if (failCb) {
        failCb();
        return;
      }
      if (this.currentTrack?.source === 'radio' || this.currentTrack?.source === 'podcast') {
        this.isPlaying = false;
        this.usingHtmlStream = false;
        this.stopKeepAlive();
        this.syncNativeService(false);
        this.onErrorCb?.(
          this.currentTrack.source === 'radio'
            ? 'No se pudo conectar con esta emisora en directo.'
            : 'No se pudo reproducir este episodio de podcast.',
        );
        return;
      }
      if (
        this.currentTrack &&
        this.isPlaying &&
        !this.userPaused &&
        this.htmlMidStreamRecoverCount < 2
      ) {
        this.htmlMidStreamRecoverCount += 1;
        const resumeAt = Math.max(0, Math.floor(this.positionSec));
        this.startKeepAlive(true);
        void this.playTrack(this.currentTrack, resumeAt);
      }
    });

    this.htmlAudio = audio;
    return audio;
  }

  private unlockHtmlAudioInGesture(): void {
    if (this.htmlAudioUnlocked || typeof document === 'undefined') return;
    const audio = this.ensureHtmlAudio();
    this.htmlStreamKind = 'unlock';
    audio.volume = 0.01;
    audio.src = this.getSilentWavUrl();
    void audio
      .play()
      .then(() => {
        this.htmlAudioUnlocked = true;
      })
      .catch(() => {});
  }

  private startKeepAlive(force = false): void {
    if (typeof document === 'undefined' || !this.isPlaying) return;
    if (!force && this.usingHtmlStream) return;
    if (!this.keepAliveAudio) {
      let ka = document.getElementById('sonora-keepalive-audio') as HTMLAudioElement | null;
      if (!ka) {
        ka = document.createElement('audio');
        ka.id = 'sonora-keepalive-audio';
        ka.style.display = 'none';
        ka.loop = true;
        ka.preload = 'auto';
        ka.volume = 0.01;
        ka.setAttribute('playsinline', 'true');
        ka.setAttribute('webkit-playsinline', 'true');
        document.body.appendChild(ka);
      }
      if (!ka.src) ka.src = this.getSilentWavUrl();
      this.keepAliveAudio = ka;
    }
    if (this.keepAliveAudio.paused) {
      void this.keepAliveAudio.play().catch(() => {});
    }
  }

  private stopKeepAlive(): void {
    if (this.keepAliveAudio && !this.keepAliveAudio.paused) {
      this.keepAliveAudio.pause();
    }
  }

  private ensureContext(): AudioContext {
    this.ensureVisibilityHooks();
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.ctx.addEventListener('statechange', () => {
        if (
          this.isPlaying &&
          !this.usingHtmlStream &&
          !this.usingYouTubeStream &&
          this.ctx &&
          this.ctx.state !== 'running'
        ) {
          void this.ctx.resume().catch(() => {});
        }
      });

      this.lowFilter = this.ctx.createBiquadFilter();
      this.lowFilter.type = 'lowshelf';
      this.lowFilter.frequency.value = 140;
      this.lowFilter.gain.value = this.eqBands.low;

      this.midFilter = this.ctx.createBiquadFilter();
      this.midFilter.type = 'peaking';
      this.midFilter.frequency.value = 1000;
      this.midFilter.Q.value = 1.1;
      this.midFilter.gain.value = this.eqBands.mid;

      this.highFilter = this.ctx.createBiquadFilter();
      this.highFilter.type = 'highshelf';
      this.highFilter.frequency.value = 5200;
      this.highFilter.gain.value = this.eqBands.high;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 64;
      this.analyser.smoothingTimeConstant = 0.82;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume * 0.45;

      this.lowFilter.connect(this.midFilter);
      this.midFilter.connect(this.highFilter);
      this.highFilter.connect(this.analyser);
      this.analyser.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private getFullTrackCacheKey(track: Track): string {
    return `${track.id}::${track.title.toLowerCase()}::${track.artist.toLowerCase()}`;
  }

  private resolveFullTrackIds(track: Track): Promise<string[]> {
    if (track.source === 'catalog' || track.source === 'radio' || track.source === 'podcast') {
      return Promise.resolve([]);
    }
    if (track.id.startsWith('yt_')) {
      const rawVid = track.id.slice(3);
      if (/^[A-Za-z0-9_-]{11}$/.test(rawVid)) {
        return Promise.resolve([rawVid]);
      }
    }
    const key = this.getFullTrackCacheKey(track);
    const cached = this.fullTrackCache.get(key);
    if (cached) return Promise.resolve(cached);

    const inflight = this.inflightFullTrack.get(key);
    if (inflight) return inflight;

    const expectedDur = track.durationMs > 35000 ? Math.round(track.durationMs / 1000) : undefined;
    const req = fetchFullTrackVideoIds(track.title, track.artist, expectedDur)
      .then((ids) => {
        if (ids.length > 0) {
          this.fullTrackCache.set(key, ids);
        }
        return ids;
      })
      .catch(() => [] as string[])
      .finally(() => {
        this.inflightFullTrack.delete(key);
      });

    this.inflightFullTrack.set(key, req);
    return req;
  }

  private tryPlayHtmlStreamUrl(
    url: string,
    kind: 'direct' | 'preview',
    startSec: number,
    gen: number,
  ): Promise<boolean> {
    if (this.playGeneration !== gen || !this.isPlaying) return Promise.resolve(false);
    const audio = this.ensureHtmlAudio();

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const cleanup = () => {
        window.clearTimeout(timeoutId);
        audio.removeEventListener('playing', onPlaying);
        audio.removeEventListener('canplay', onCanPlay);
      };
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (!ok && this.playGeneration === gen && this.htmlStreamGen === gen) {
          this.onHtmlStreamFailCb = null;
        }
        resolve(ok);
      };

      const onPlaying = () => finish(true);
      const onCanPlay = () => {
        if (!audio.paused) finish(true);
      };

      const timeoutId = window.setTimeout(() => finish(false), 7000);
      audio.addEventListener('playing', onPlaying);
      audio.addEventListener('canplay', onCanPlay);

      this.htmlStreamGen = gen;
      this.htmlStreamKind = kind;
      this.htmlPendingStartSec = startSec;
      this.htmlPauseRecoverCount = 0;
      this.usingHtmlStream = true;
      this.onHtmlStreamFailCb = () => finish(false);

      audio.volume = this.muted ? 0 : this.volume;
      audio.src = url;
      audio.load();
      void audio
        .play()
        .then(() => {
          this.htmlAudioUnlocked = true;
          this.stopKeepAlive();
          finish(true);
        })
        .catch(() => finish(false));
    });
  }

  private ensureYouTubePlayer(): Promise<YTPlayerInstance | null> {
    if (this.ytPlayer) return Promise.resolve(this.ytPlayer);
    if (this.ytReadyPromise) return this.ytReadyPromise;

    this.ytReadyPromise = new Promise<YTPlayerInstance | null>((resolve) => {
      let settled = false;
      const finish = (player: YTPlayerInstance | null) => {
        if (settled) return;
        settled = true;
        resolve(player);
      };

      const timeout = window.setTimeout(() => finish(null), 5000);

      const mountPlayer = () => {
        if (!window.YT?.Player) {
          window.clearTimeout(timeout);
          finish(null);
          return;
        }
        let host = document.getElementById('sonora-yt-host');
        if (!host) {
          host = document.createElement('div');
          host.id = 'sonora-yt-host';
          host.style.position = 'fixed';
          host.style.left = '0';
          host.style.bottom = '0';
          host.style.width = '2px';
          host.style.height = '2px';
          host.style.opacity = '0.01';
          host.style.pointerEvents = 'none';
          host.style.zIndex = '-1';
          document.body.appendChild(host);
        }

        const player = new window.YT.Player(host, {
          width: 240,
          height: 135,
          playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            enablejsapi: 1,
            fs: 0,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: (ev) => {
              window.clearTimeout(timeout);
              this.ytPlayer = ev.target;
              const iframe = document.querySelector<HTMLIFrameElement>(
                '#sonora-yt-host iframe, iframe#sonora-yt-host',
              );
              if (iframe) {
                iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
                iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
              }
              finish(ev.target);
            },
            onStateChange: (ev) => {
              this.handleYtStateChange(ev.data, ev.target);
            },
            onError: () => {
              this.handleYtError();
            },
          },
        });
        const createdIframe = document.querySelector<HTMLIFrameElement>(
          '#sonora-yt-host iframe, iframe#sonora-yt-host',
        );
        if (createdIframe) {
          createdIframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
          createdIframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
        }
        this.ytPlayer = player;
      };

      if (window.YT?.Player) {
        mountPlayer();
        return;
      }

      const prevReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prevReady?.();
        mountPlayer();
      };

      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
        script.onerror = () => {
          window.clearTimeout(timeout);
          finish(null);
        };
        document.head.appendChild(script);
      }
    }).then((player) => {
      if (!player) this.ytReadyPromise = null;
      return player;
    });

    return this.ytReadyPromise;
  }

  private handleYtStateChange(state: number, player: YTPlayerInstance): void {
    if (!this.usingYouTubeStream) return;
    if (state === 1) {
      this.ytHasStartedPlaying = true;
      this.ytAutoResumeAttempts = 0;
      this.clearYtWatchdog();
      this.clearYtBgFallbackTimer();
      this.startKeepAlive();
      if (this.muted) player.mute();
      else {
        player.unMute();
        player.setVolume(Math.round(this.volume * 100));
      }
      const dur = player.getDuration();
      if (Number.isFinite(dur) && dur > 10) {
        this.durationSec = Math.round(dur);
      }
      const cur = player.getCurrentTime();
      if (Number.isFinite(cur) && cur >= 0) {
        this.positionSec = cur;
      }
      this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
      this.startYtPollTimer();
    } else if (state === 2) {
      if (this.isPlaying && !this.userPaused && this.currentTrack) {
        if (this.ytAutoResumeAttempts < 2) {
          this.ytAutoResumeAttempts += 1;
          window.setTimeout(() => {
            if (this.isPlaying && !this.userPaused && this.usingYouTubeStream && this.ytPlayer === player) {
              try {
                player.playVideo();
              } catch {
                // Ignore
              }
            }
          }, 120);
        }
        if (document.hidden && this.ytBgFallbackTimer === null) {
          const gen = this.playGeneration;
          const track = this.currentTrack;
          const resumeSec = Math.max(0, Math.floor(this.positionSec));
          this.ytBgFallbackTimer = window.setTimeout(() => {
            this.ytBgFallbackTimer = null;
            if (!this.isPlaying || !this.usingYouTubeStream || this.playGeneration !== gen) return;
            const st = this.ytPlayer?.getPlayerState?.();
            if (st === 1 || st === 3) return;
            this.stopYtOnly();
            void this.playPreviewOrSynth(track, resumeSec, gen);
          }, 1100);
        }
      }
    } else if (state === 3) {
      this.clearYtWatchdog();
      this.clearYtBgFallbackTimer();
    } else if (state === 0) {
      const cur = player.getCurrentTime();
      if (this.ytHasStartedPlaying && (cur > 3 || this.durationSec <= 15)) {
        this.isPlaying = false;
        this.clearYtTimers();
        this.stopKeepAlive();
        this.onEndedCb?.();
      }
    }
  }

  private handleYtError(): void {
    if (!this.usingYouTubeStream || !this.currentTrack) return;
    this.clearYtWatchdog();
    const nextIdx = this.ytCandidateIndex + 1;
    if (nextIdx < this.ytCandidates.length && this.ytPlayer) {
      this.ytCandidateIndex = nextIdx;
      this.ytHasStartedPlaying = false;
      this.ytPlayer.loadVideoById({ videoId: this.ytCandidates[nextIdx], startSeconds: 0 });
      this.ytPlayer.playVideo();
      this.armYtWatchdog(this.playGeneration);
      return;
    }

    const gen = this.playGeneration;
    const track = this.currentTrack;
    this.stopYtOnly();
    void this.playPreviewOrSynth(track, 0, gen);
  }

  private startYtPollTimer(): void {
    this.clearYtPollTimer();
    this.ytPollTimer = window.setInterval(() => {
      if (!this.usingYouTubeStream || !this.isPlaying || !this.ytPlayer) return;
      const dur = this.ytPlayer.getDuration();
      if (Number.isFinite(dur) && dur > 10) {
        this.durationSec = Math.round(dur);
      }
      const cur = this.ytPlayer.getCurrentTime();
      if (Number.isFinite(cur) && cur >= 0) {
        this.positionSec = cur;
      }
      this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
    }, 250);
  }

  private armYtWatchdog(gen: number): void {
    this.clearYtWatchdog();
    this.ytWatchdogTimer = window.setTimeout(() => {
      if (this.playGeneration !== gen || !this.usingYouTubeStream || !this.isPlaying) return;
      const state = this.ytPlayer?.getPlayerState?.();
      if (this.ytHasStartedPlaying || state === 1 || state === 3) return;
      this.handleYtError();
    }, 5500);
  }

  private clearYtPollTimer(): void {
    if (this.ytPollTimer !== null) {
      window.clearInterval(this.ytPollTimer);
      this.ytPollTimer = null;
    }
  }

  private clearYtWatchdog(): void {
    if (this.ytWatchdogTimer !== null) {
      window.clearTimeout(this.ytWatchdogTimer);
      this.ytWatchdogTimer = null;
    }
  }

  private clearYtBgFallbackTimer(): void {
    if (this.ytBgFallbackTimer !== null) {
      window.clearTimeout(this.ytBgFallbackTimer);
      this.ytBgFallbackTimer = null;
    }
  }

  private clearYtTimers(): void {
    this.clearYtPollTimer();
    this.clearYtWatchdog();
    this.clearYtBgFallbackTimer();
  }

  private stopYtOnly(): void {
    this.clearYtTimers();
    this.usingYouTubeStream = false;
    this.ytHasStartedPlaying = false;
    this.ytAutoResumeAttempts = 0;
    this.ytCandidates = [];
    this.ytCandidateIndex = 0;
    try {
      this.ytPlayer?.pauseVideo();
    } catch {
      // Ignore if YT player isn't mounted yet
    }
  }

  public setCallbacks(
    onTimeUpdate: (posSec: number, durSec: number) => void,
    onEnded: () => void,
    onError?: (message: string) => void,
  ) {
    this.onTimeUpdateCb = onTimeUpdate;
    this.onEndedCb = onEnded;
    this.onErrorCb = onError;
  }

  public hasLoadedTrack(trackId: string): boolean {
    return this.currentTrack?.id === trackId;
  }

  public prefetchTrack(track: Track | null | undefined): void {
    if (!track || track.source === 'catalog' || track.source === 'radio' || track.source === 'podcast') {
      return;
    }
    void this.resolveFullTrackIds(track).then((ids) => {
      if (ids[0]) void resolveAudioStreamUrl(ids[0]);
    });
  }

  public async playTrack(track: Track, startSec = 0): Promise<void> {
    this.ensureVisibilityHooks();
    const gen = ++this.playGeneration;
    this.isPlaying = true;
    this.userPaused = false;
    this.htmlMidStreamRecoverCount = 0;
    // Keep background audio focus alive synchronously before pausing previous stream
    this.startKeepAlive(true);
    this.stopInternal(true);
    this.currentTrack = track;
    this.positionSec = track.isLive ? 0 : Math.max(0, startSec);
    this.durationSec = track.isLive ? 0 : Math.max(10, Math.round(track.durationMs / 1000));
    this.stepIndex = 0;
    this.syncNativeService(true);
    this.onTimeUpdateCb?.(this.positionSec, this.durationSec);

    // Unlock persistent <audio> synchronously inside user gesture on first playback
    this.unlockHtmlAudioInGesture();

    if (track.source !== 'catalog' && track.source !== 'radio' && track.source !== 'podcast') {
      this.startKeepAlive(true);
      const videoIds = await this.resolveFullTrackIds(track);
      if (this.playGeneration !== gen || !this.isPlaying) return;

      // 1. Primary: Direct HTML5 audio stream (keeps playing when screen locks or switching apps)
      for (const videoId of videoIds.slice(0, 3)) {
        if (this.playGeneration !== gen || !this.isPlaying) return;
        const streamUrl = await resolveAudioStreamUrl(videoId);
        if (this.playGeneration !== gen || !this.isPlaying) return;
        if (streamUrl) {
          const played = await this.tryPlayHtmlStreamUrl(streamUrl, 'direct', startSec, gen);
          if (played) {
            // Re-wire failure callback after successful start to catch mid-stream errors gracefully
            this.onHtmlStreamFailCb = null;
            return;
          }
          // Try once with force-refreshed URL in case cached signed URL expired
          const refreshedUrl = await resolveAudioStreamUrl(videoId, true);
          if (this.playGeneration !== gen || !this.isPlaying) return;
          if (refreshedUrl && refreshedUrl !== streamUrl) {
            const retried = await this.tryPlayHtmlStreamUrl(refreshedUrl, 'direct', startSec, gen);
            if (retried) {
              this.onHtmlStreamFailCb = null;
              return;
            }
          }
        }
      }

      if (this.playGeneration !== gen || !this.isPlaying) return;

      // 2. Secondary fallback: YouTube IFrame player if direct stream wasn't available
      const player = await this.ensureYouTubePlayer();
      if (this.playGeneration !== gen || !this.isPlaying) return;

      if (videoIds.length > 0 && player) {
        this.usingHtmlStream = false;
        this.htmlStreamKind = 'none';
        this.usingYouTubeStream = true;
        this.ytCandidates = videoIds;
        this.ytCandidateIndex = 0;
        this.ytHasStartedPlaying = false;
        this.ytAutoResumeAttempts = 0;

        try {
          if (this.muted) player.mute();
          else {
            player.unMute();
            player.setVolume(Math.round(this.volume * 100));
          }
          player.loadVideoById({ videoId: videoIds[0], startSeconds: startSec });
          player.playVideo();
          this.startYtPollTimer();
          this.armYtWatchdog(gen);
          return;
        } catch {
          this.stopYtOnly();
        }
      }
    }

    if (this.playGeneration !== gen || !this.isPlaying) return;
    await this.playPreviewOrSynth(track, startSec, gen);
  }

  private async playPreviewOrSynth(track: Track, startSec: number, gen: number): Promise<void> {
    if (this.playGeneration !== gen || !this.isPlaying) return;

    if (track.previewUrl) {
      const ok = await this.tryPlayHtmlStreamUrl(track.previewUrl, 'preview', startSec, gen);
      if (ok) {
        this.onHtmlStreamFailCb = null;
        return;
      }
      this.usingHtmlStream = false;
      this.htmlStreamKind = 'none';
      if (track.source === 'radio' || track.source === 'podcast') {
        this.isPlaying = false;
        this.syncNativeService(false);
        this.onErrorCb?.(
          track.source === 'radio'
            ? 'No se pudo conectar con esta emisora en directo.'
            : 'No se pudo reproducir este episodio de podcast.',
        );
        return;
      }
    }

    if (this.playGeneration !== gen || !this.isPlaying) return;
    if (track.source === 'radio' || track.source === 'podcast') {
      this.isPlaying = false;
      this.syncNativeService(false);
      this.onErrorCb?.('Audio no disponible para esta emisión.');
      return;
    }
    this.usingHtmlStream = false;
    this.htmlStreamKind = 'none';
    this.ensureContext();
    this.startKeepAlive();
    this.startSynthLoop();
    this.startClockLoop();
    this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
  }

  public pause(): void {
    this.userPaused = true;
    this.isPlaying = false;
    this.syncNativeService(false);
    if (this.htmlAutoResumeTimer !== null) {
      window.clearTimeout(this.htmlAutoResumeTimer);
      this.htmlAutoResumeTimer = null;
    }
    this.stopKeepAlive();
    if (this.usingYouTubeStream && this.ytPlayer) {
      this.clearYtTimers();
      try {
        this.ytPlayer.pauseVideo();
      } catch {
        // Ignore
      }
    } else if (this.usingHtmlStream && this.htmlAudio) {
      this.htmlAudio.pause();
    } else {
      this.clearTimers();
    }
  }

  public resume(fallbackTrack?: Track, startSec = 0): void {
    this.ensureVisibilityHooks();
    if (!this.currentTrack || (fallbackTrack && this.currentTrack.id !== fallbackTrack.id)) {
      if (fallbackTrack) {
        void this.playTrack(fallbackTrack, startSec);
      }
      return;
    }
    this.userPaused = false;
    this.isPlaying = true;
    this.syncNativeService(true);
    if (this.usingYouTubeStream && this.ytPlayer) {
      this.startKeepAlive();
      try {
        this.ytPlayer.playVideo();
        this.startYtPollTimer();
      } catch {
        if (fallbackTrack) void this.playTrack(fallbackTrack, startSec);
      }
    } else if (this.usingHtmlStream && this.htmlAudio) {
      this.stopKeepAlive();
      void this.htmlAudio.play().catch(() => {
        if (
          this.currentTrack?.source === 'radio' ||
          this.currentTrack?.source === 'podcast'
        ) {
          this.isPlaying = false;
          this.syncNativeService(false);
          this.onErrorCb?.('No se pudo reanudar la emisión.');
          return;
        }
        if (fallbackTrack) {
          void this.playTrack(fallbackTrack, startSec);
        }
      });
    } else {
      this.ensureContext();
      this.startKeepAlive();
      this.startSynthLoop();
      this.startClockLoop();
    }
  }

  public seek(seconds: number): void {
    if (this.currentTrack?.isLive) return;
    const clamped = Math.max(0, Math.min(this.durationSec, seconds));
    this.positionSec = clamped;
    if (this.usingYouTubeStream && this.ytPlayer) {
      try {
        this.ytPlayer.seekTo(clamped, true);
      } catch {
        // Ignore
      }
    } else if (this.usingHtmlStream && this.htmlAudio) {
      try {
        this.htmlAudio.currentTime = clamped;
      } catch {
        // Ignore
      }
    }
    this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.ytPlayer) {
      try {
        if (this.muted) this.ytPlayer.mute();
        else {
          this.ytPlayer.unMute();
          this.ytPlayer.setVolume(Math.round(this.volume * 100));
        }
      } catch {
        // Ignore
      }
    }
    if (this.htmlAudio && this.htmlStreamKind !== 'unlock') {
      this.htmlAudio.volume = this.muted ? 0 : this.volume;
    }
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.muted ? 0 : this.volume * 0.45,
        this.ctx.currentTime,
        0.04,
      );
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.setVolume(this.volume);
  }

  public setEqBands(bands: EqBands): void {
    this.eqBands = { ...bands };
    if (this.ctx && this.lowFilter && this.midFilter && this.highFilter) {
      const now = this.ctx.currentTime;
      this.lowFilter.gain.setTargetAtTime(bands.low, now, 0.05);
      this.midFilter.gain.setTargetAtTime(bands.mid, now, 0.05);
      this.highFilter.gain.setTargetAtTime(bands.high, now, 0.05);
    }
  }

  public getSpectrumBars(barCount = 24): number[] {
    if (!this.isPlaying) {
      return Array.from({ length: barCount }, () => 0.08);
    }
    if (!this.usingHtmlStream && !this.usingYouTubeStream && this.analyser) {
      const data = new Uint8Array(this.analyser.frequencyBinCount);
      this.analyser.getByteFrequencyData(data);
      const bars: number[] = [];
      for (let i = 0; i < barCount; i += 1) {
        const idx = Math.floor((i / barCount) * Math.min(data.length, 28));
        bars.push(Math.max(0.1, (data[idx] || 0) / 255));
      }
      return bars;
    }
    const t = performance.now() * 0.006;
    return Array.from({ length: barCount }, (_, i) => {
      const wave = Math.sin(t + i * 0.45) * 0.35 + Math.cos(t * 1.4 - i * 0.25) * 0.25 + 0.45;
      return Math.max(0.12, Math.min(0.95, wave));
    });
  }

  private startClockLoop(): void {
    this.clearClockTimer();
    this.lastTickTime = performance.now();
    this.tickTimer = window.setInterval(() => {
      if (!this.isPlaying) return;
      const now = performance.now();
      const delta = (now - this.lastTickTime) / 1000;
      this.lastTickTime = now;
      this.positionSec += delta;
      if (this.positionSec >= this.durationSec) {
        this.positionSec = this.durationSec;
        this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
        this.isPlaying = false;
        this.clearTimers();
        this.onEndedCb?.();
        return;
      }
      this.onTimeUpdateCb?.(this.positionSec, this.durationSec);
    }, 250);
  }

  private startSynthLoop(): void {
    this.clearSynthTimer();
    if (!this.currentTrack || !this.ctx) return;
    const bpm = this.currentTrack.bpm || 105;
    const eighthSec = 60 / bpm / 2;
    this.nextSynthNoteTime = Math.max(this.ctx.currentTime + 0.04, this.nextSynthNoteTime || 0);
    if (this.nextSynthNoteTime > this.ctx.currentTime + 2) {
      this.nextSynthNoteTime = this.ctx.currentTime + 0.04;
    }

    const scheduleStepAt = (noteTime: number) => {
      if (!this.currentTrack || !this.ctx || !this.lowFilter) return;
      const rootFreq = SCALE_ROOTS[this.currentTrack.keyIndex % SCALE_ROOTS.length];
      const barStep = this.stepIndex % 8;
      const chordIndex = Math.floor(this.stepIndex / 8) % CHORD_PROGRESSIONS.length;
      const chord = CHORD_PROGRESSIONS[chordIndex];

      if (barStep === 0) {
        for (const degree of chord) {
          const ratio = PENTATONIC_RATIOS[degree % PENTATONIC_RATIOS.length];
          const oct = degree >= PENTATONIC_RATIOS.length ? 2 : 1;
          this.triggerTone(rootFreq * ratio * oct, 'triangle', 1.6, 0.09, noteTime);
        }
      }

      if (barStep === 0 || barStep === 3 || barStep === 4) {
        const bassDegree = chord[0];
        const bassRatio = PENTATONIC_RATIOS[bassDegree % PENTATONIC_RATIOS.length];
        this.triggerTone((rootFreq * bassRatio) / 2, 'sine', 0.35, 0.22, noteTime);
      }

      if (barStep % 2 === 0 || barStep === 5) {
        const noteDeg = chord[(this.stepIndex + chordIndex) % chord.length];
        const ratio = PENTATONIC_RATIOS[noteDeg % PENTATONIC_RATIOS.length];
        const melodyFreq = rootFreq * ratio * (barStep === 6 ? 4 : 2);
        this.triggerTone(melodyFreq, 'sine', 0.38, 0.08, noteTime);
      }

      if (barStep === 0 || barStep === 4) {
        this.triggerKick(noteTime);
      }
      if (barStep % 2 === 1) {
        this.triggerHat(noteTime);
      }

      this.stepIndex += 1;
    };

    const scheduleAhead = () => {
      if (!this.isPlaying || !this.currentTrack || !this.ctx || !this.lowFilter) return;
      if (this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => {});
      }
      const horizon = this.ctx.currentTime + 1.35;
      if (this.nextSynthNoteTime < this.ctx.currentTime) {
        this.nextSynthNoteTime = this.ctx.currentTime + 0.03;
      }
      while (this.nextSynthNoteTime < horizon) {
        scheduleStepAt(this.nextSynthNoteTime);
        this.nextSynthNoteTime += eighthSec;
      }
    };

    scheduleAhead();
    this.synthTimer = window.setInterval(scheduleAhead, 220);
  }

  private triggerTone(
    freq: number,
    type: OscillatorType,
    durationSec: number,
    peakGain: number,
    startTime: number,
  ): void {
    if (!this.ctx || !this.lowFilter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

    osc.connect(gain);
    gain.connect(this.lowFilter);
    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.05);
  }

  private triggerKick(startTime: number): void {
    if (!this.ctx || !this.lowFilter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, startTime);
    osc.frequency.exponentialRampToValueAtTime(42, startTime + 0.14);

    gain.gain.setValueAtTime(0.24, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.18);

    osc.connect(gain);
    gain.connect(this.lowFilter);
    osc.start(startTime);
    osc.stop(startTime + 0.2);
  }

  private triggerHat(startTime: number): void {
    if (!this.ctx || !this.lowFilter) return;
    const bufferSize = Math.floor(this.ctx.sampleRate * 0.035);
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i += 1) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.3));
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 6800;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.045, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.035);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.lowFilter);
    noise.start(startTime);
  }

  private clearClockTimer(): void {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private clearSynthTimer(): void {
    if (this.synthTimer !== null) {
      window.clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearClockTimer();
    this.clearSynthTimer();
  }

  private stopInternal(preserveKeepAlive = false): void {
    this.clearTimers();
    this.stopYtOnly();
    if (!preserveKeepAlive) {
      this.stopKeepAlive();
    }
    this.nextSynthNoteTime = 0;
    this.onHtmlStreamFailCb = null;
    if (this.htmlAutoResumeTimer !== null) {
      window.clearTimeout(this.htmlAutoResumeTimer);
      this.htmlAutoResumeTimer = null;
    }
    if (this.htmlAudio) {
      this.htmlStreamKind = 'none';
      this.htmlAudio.pause();
    }
    this.usingHtmlStream = false;
  }
}

export const audioEngine = new SonoraAudioEngine();
