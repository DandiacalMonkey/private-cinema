import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Captions,
  FastForward,
  Film,
  Gauge,
  ListVideo,
  Loader2,
  Lock,
  Maximize,
  Minimize,
  Pause,
  Play,
  RectangleHorizontal,
  Rewind,
  RotateCw,
  SkipForward,
  SlidersHorizontal,
  Sun,
  Unlock,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  PLAYBACK_RATES,
  QUALITY_OPTIONS,
  computeExpectedTimeSec,
  getSeriesKey,
  type MediaTrackInfo,
  type QualityPreset,
  type RoomMediaInfo,
  type RoomState,
  type WatchProgressRecord,
} from '../../../shared/protocol';
import { api, type MediaCard } from '../api/client';
import {
  HlsPlayerController,
  detectDeviceCapabilities,
  formatTime,
  mapTouchToVisual,
  parseWebVtt,
  requestWakeLock,
  type SubtitleCue,
} from '../player/PlayerEngine';
import {
  evaluateDriftAction,
  type RoomSyncClient,
  type TransportMode,
} from '../sync/SyncController';
import { SyncHud } from './SyncHud';

type ActivePanel = 'none' | 'quality' | 'tracks' | 'speed' | 'episodes';
type FitMode = 'contain' | 'cover' | 'fill';
type SubtitleSize = 'sm' | 'md' | 'lg';

type GestureHudState =
  | null
  | { kind: 'seek'; targetSec: number; deltaSec: number }
  | { kind: 'brightness'; value: number }
  | { kind: 'volume'; value: number; iosHint?: boolean };

const FIT_MODE_META: Record<FitMode, { label: string; className: string }> = {
  contain: { label: '适应', className: 'object-contain' },
  cover: { label: '铺满', className: 'object-cover' },
  fill: { label: '拉伸', className: 'object-fill' },
};

const FIT_MODE_ORDER: FitMode[] = ['contain', 'cover', 'fill'];

const SUB_SIZE_CLASS: Record<SubtitleSize, string> = {
  sm: 'text-sm sm:text-base md:text-lg',
  md: 'text-base sm:text-xl md:text-2xl',
  lg: 'text-lg sm:text-2xl md:text-3xl',
};

const safeGetStorage = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const safeSetStorage = (key: string, val: string): void => {
  try {
    localStorage.setItem(key, val);
  } catch {}
};

interface CinemaPlayerProps {
  roomState: RoomState;
  syncClient: RoomSyncClient;
  transport: TransportMode;
  myClientId: string;
  quality: QualityPreset;
  playlist?: MediaCard[];
  onQualityChange: (q: QualityPreset) => void;
  onLoadMedia?: (media: RoomMediaInfo, startTimeSec?: number) => void;
  onBackToLibrary: () => void;
}

export function CinemaPlayer({
  roomState,
  syncClient,
  transport,
  myClientId,
  quality,
  playlist = [],
  onQualityChange,
  onLoadMedia,
  onBackToLibrary,
}: CinemaPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playerCtrlRef = useRef<HlsPlayerController>(new HlsPlayerController());
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const hideControlsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lockHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef<{ timeMs: number; fracX: number }>({ timeMs: 0, fracX: 0.5 });
  const startTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentSessionRef = useRef<{ deviceId: string; playSessionId: string } | null>(null);
  const reportedReadyRevRef = useRef<number>(-1);
  const lastHandledRevRef = useRef<number>(-1);
  const isQualityReloadRef = useRef<boolean>(false);
  const waitingDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHardSeekMsRef = useRef<number>(0);
  const lastStateTransitionMsRef = useRef<number>(0);
  const isScrubbingRef = useRef<boolean>(false);
  const isGestureActiveRef = useRef<boolean>(false);
  const lastTouchEndMsRef = useRef<number>(0);
  const lastTimeUiUpdateMsRef = useRef<number>(0);

  // Touch gesture tracking ref (supports horizontal seek, left brightness, right volume)
  const touchGestureRef = useRef<{
    active: boolean;
    mode: 'pending' | 'seek' | 'brightness' | 'volume';
    startX: number;
    startY: number;
    startTimeSec: number;
    startBrightness: number;
    startVolume: number;
    targetSeekSec: number;
    moved: boolean;
  }>({
    active: false,
    mode: 'pending',
    startX: 0,
    startY: 0,
    startTimeSec: 0,
    startBrightness: 1,
    startVolume: 1,
    targetSeekSec: 0,
    moved: false,
  });

  const media = roomState.media!;
  const seriesKey = getSeriesKey(media);
  const seriesDisplayName = media.seriesName || media.title;

  const pickDefaultAudio = (tracks: MediaTrackInfo[]) => {
    const def = tracks.find((a) => a.isDefault) || tracks[0];
    return def ? def.index : -1;
  };

  const pickDefaultSubtitle = (tracks: MediaTrackInfo[]) => {
    const zh = tracks.find(
      (s) =>
        /chi|zho|zh|chs|cht|中文|简体|繁体/i.test(`${s.language || ''} ${s.displayTitle}`) &&
        s.isTextSubtitle,
    );
    const defText = tracks.find((s) => s.isDefault && s.isTextSubtitle);
    return zh?.index ?? defText?.index ?? null;
  };

  const matchTrack = (
    tracks: MediaTrackInfo[],
    savedTitle?: string,
    savedLang?: string,
  ): MediaTrackInfo | undefined => {
    if (savedTitle) {
      const exact = tracks.find(
        (t) => t.displayTitle.toLowerCase() === savedTitle.toLowerCase(),
      );
      if (exact) return exact;
    }
    if (savedLang) {
      const byLang = tracks.find(
        (t) => (t.language || '').toLowerCase() === savedLang.toLowerCase(),
      );
      if (byLang) return byLang;
    }
    return undefined;
  };

  const [preferHevc, setPreferHevc] = useState<boolean>(() => {
    const saved = safeGetStorage('pc_prefer_hevc');
    if (saved === 'true') return true;
    if (saved === 'false') return false;
    return detectDeviceCapabilities().supportsHevc;
  });

  const caps = useMemo(() => detectDeviceCapabilities(preferHevc), [preferHevc]);

  // Default audio & subtitle selection (overridden automatically by remembered per-series preference)
  const [audioIndex, setAudioIndex] = useState<number>(() => pickDefaultAudio(media.audioTracks));
  const [subtitleIndex, setSubtitleIndex] = useState<number | null>(() =>
    pickDefaultSubtitle(media.subtitleTracks),
  );

  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [activeCueText, setActiveCueText] = useState<string>('');
  const [currentTimeSec, setCurrentTimeSec] = useState<number>(0);
  const [bufferedSec, setBufferedSec] = useState<number>(0);
  const [isSeeking, setIsSeeking] = useState<boolean>(false);
  const [scrubTimeSec, setScrubTimeSec] = useState<number>(0);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(() => {
    const raw = safeGetStorage('pc_volume');
    if (raw === null || raw === '') return 1;
    const saved = Number(raw);
    return Number.isFinite(saved) && saved >= 0 && saved <= 1 ? saved : 1;
  });
  const [brightness, setBrightness] = useState<number>(() => {
    const raw = safeGetStorage('pc_brightness');
    if (raw === null || raw === '') return 1;
    const saved = Number(raw);
    return Number.isFinite(saved) && saved >= 0.25 && saved <= 1 ? saved : 1;
  });
  const [fitMode, setFitMode] = useState<FitMode>(() => {
    const saved = safeGetStorage('pc_fit_mode') as FitMode | null;
    return saved && saved in FIT_MODE_META ? saved : 'contain';
  });
  const [subSize, setSubSize] = useState<SubtitleSize>(() => {
    const saved = safeGetStorage('pc_sub_size') as SubtitleSize | null;
    return saved && saved in SUB_SIZE_CLASS ? saved : 'md';
  });
  const [subOffsetSec, setSubOffsetSec] = useState<number>(0);
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [showUnlockBtn, setShowUnlockBtn] = useState<boolean>(false);
  const [gestureHud, setGestureHud] = useState<GestureHudState>(null);
  const [toastMsg, setToastMsg] = useState<string>('');
  const [driftSec, setDriftSec] = useState<number>(0);
  const [showControls, setShowControls] = useState<boolean>(true);
  const showControlsRef = useRef<boolean>(true);
  const [activePanel, setActivePanel] = useState<ActivePanel>('none');
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState<boolean>(false);
  const [rotatedLandscape, setRotatedLandscape] = useState<boolean>(false);
  const [needsGestureUnlock, setNeedsGestureUnlock] = useState<boolean>(false);
  const [streamLoading, setStreamLoading] = useState<boolean>(true);
  const [streamError, setStreamError] = useState<string>('');
  const [streamReloadNonce, setStreamReloadNonce] = useState<number>(0);
  const [isDirectRemux, setIsDirectRemux] = useState<boolean>(false);
  const [historyMap, setHistoryMap] = useState<Record<string, WatchProgressRecord>>({});
  const [switchingEpId, setSwitchingEpId] = useState<string | null>(null);

  showControlsRef.current = showControls;

  const showToast = useCallback((msg: string, ms = 1600) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(''), ms);
  }, []);

  const clearHideControlsTimer = useCallback(() => {
    if (hideControlsTimer.current) {
      clearTimeout(hideControlsTimer.current);
      hideControlsTimer.current = null;
    }
  }, []);

  const scheduleAutoHide = useCallback(() => {
    clearHideControlsTimer();
    if (
      !isLocked &&
      roomState.status === 'PLAYING' &&
      activePanel === 'none' &&
      !isScrubbingRef.current &&
      !isGestureActiveRef.current
    ) {
      hideControlsTimer.current = setTimeout(() => {
        if (!isScrubbingRef.current && !isGestureActiveRef.current) {
          setShowControls(false);
        }
      }, 4500);
    }
  }, [roomState.status, activePanel, isLocked, clearHideControlsTimer]);

  const bumpControlsTimer = useCallback(() => {
    if (isLocked) return;
    setShowControls(true);
    scheduleAutoHide();
  }, [isLocked, scheduleAutoHide]);

  // Keep controls pinned open while scrubbing, opening a panel, or paused; restart auto-hide when resuming playback
  useEffect(() => {
    if (isLocked) {
      clearHideControlsTimer();
      setShowControls(false);
      return;
    }
    if (isSeeking || activePanel !== 'none' || roomState.status !== 'PLAYING') {
      clearHideControlsTimer();
      setShowControls(true);
    } else if (showControlsRef.current) {
      scheduleAutoHide();
    }
  }, [isSeeking, activePanel, roomState.status, isLocked, clearHideControlsTimer, scheduleAutoHide]);

  // Apply persisted initial volume to <video>
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    try {
      video.volume = volume;
    } catch {
      // Ignored on iOS Safari where volume is hardware-controlled
    }
  }, [volume]);

  // Refresh watch history when opening the in-player episode drawer
  useEffect(() => {
    if (activePanel !== 'episodes') return;
    let cancelled = false;
    void api
      .getHistory()
      .then((res) => {
        if (!cancelled) setHistoryMap(res.map || {});
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activePanel, media.itemId]);

  // Reset track selection when movie/episode changes, then apply remembered per-series audio/subtitle preferences
  useEffect(() => {
    let cancelled = false;
    setAudioIndex(pickDefaultAudio(media.audioTracks));
    setSubtitleIndex(pickDefaultSubtitle(media.subtitleTracks));
    setSubOffsetSec(0);
    reportedReadyRevRef.current = -1;
    lastHandledRevRef.current = -1;

    void api
      .getSeriesPref(seriesKey)
      .then(({ pref }) => {
        if (cancelled || !pref) return;
        if (pref.audioTitle || pref.audioLang) {
          const matchedAudio = matchTrack(media.audioTracks, pref.audioTitle, pref.audioLang);
          if (matchedAudio) setAudioIndex(matchedAudio.index);
        }
        if (pref.subtitleMode === 'off') {
          setSubtitleIndex(null);
        } else if (pref.subtitleMode === 'track') {
          const matchedSub = matchTrack(media.subtitleTracks, pref.subtitleTitle, pref.subtitleLang);
          if (matchedSub) setSubtitleIndex(matchedSub.index);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.itemId, seriesKey]);

  // Acquire Wake Lock during active playback
  useEffect(() => {
    if (roomState.status === 'PLAYING') {
      void requestWakeLock().then((wl) => {
        wakeLockRef.current = wl;
      });
    } else if (wakeLockRef.current) {
      void wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
    return () => {
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [roomState.status]);

  // Load Jellyfin HLS stream whenever media / quality / audio / burn-in subtitle / HEVC changes
  const selectedSub = media.subtitleTracks.find((s) => s.index === subtitleIndex) || null;
  const subKeyForStream = selectedSub && !selectedSub.isTextSubtitle ? selectedSub.index : null;

  useEffect(() => {
    let cancelled = false;
    const video = videoRef.current;
    if (!video) return;

    setStreamLoading(true);
    setStreamError('');

    const startPos = computeExpectedTimeSec(roomState, syncClient.clock.serverNowMs());

    const activeAudioTrack =
      media.audioTracks.find((a) => a.index === audioIndex) || media.audioTracks[0];

    void api
      .createStreamSession({
        roomId: roomState.roomId,
        clientId: myClientId,
        itemId: media.itemId,
        mediaSourceId: media.mediaSourceId,
        quality,
        supportsHevc: caps.supportsHevc,
        audioStreamIndex: audioIndex >= 0 ? audioIndex : undefined,
        subtitleStreamIndex: subKeyForStream,
        subtitleIsText: false,
        sourceVideoCodec: media.videoCodec,
        sourceBitrate: media.videoBitrate,
        sourceAudioCodec: activeAudioTrack?.codec,
        sourceAudioChannels: activeAudioTrack?.channels,
      })
      .then((spec) => {
        if (cancelled) {
          void api.stopSession(spec.deviceId, spec.playSessionId, roomState.roomId, myClientId);
          return;
        }
        setIsDirectRemux(Boolean(spec.isDirectRemux));
        currentSessionRef.current = {
          deviceId: spec.deviceId,
          playSessionId: spec.playSessionId,
        };
        syncClient.send({
          type: 'REGISTER_SESSION',
          deviceId: spec.deviceId,
          playSessionId: spec.playSessionId,
        });

        playerCtrlRef.current.attach(
          video,
          spec.streamUrl,
          caps.useNativeHls,
          startPos,
          (errMsg) => {
            // Auto-fallback from HEVC to H.264 if a device's MSE rejects HEVC hardware decoding
            if (caps.supportsHevc && !caps.isAppleMobile) {
              setPreferHevc(false);
              localStorage.setItem('pc_prefer_hevc', 'false');
              return;
            }
            setStreamError(errMsg);
          },
        );
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setStreamError(err instanceof Error ? err.message : '无法加载视频流');
          setStreamLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
    // Intentionally excludes roomState ticks; reloads ONLY on media/quality/codec/audio/burn-in-sub change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.itemId, media.mediaSourceId, quality, audioIndex, subKeyForStream, caps.supportsHevc, streamReloadNonce]);

  // Cleanup player & Jellyfin encoding on unmount
  useEffect(() => {
    const ctrl = playerCtrlRef.current;
    return () => {
      if (startTimerRef.current) clearTimeout(startTimerRef.current);
      if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
      if (lockHintTimer.current) clearTimeout(lockHintTimer.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
      if (waitingDebounceRef.current) clearTimeout(waitingDebounceRef.current);
      ctrl.destroy(videoRef.current);
      const sess = currentSessionRef.current;
      if (sess) {
        currentSessionRef.current = null;
        void api.stopSession(sess.deviceId, sess.playSessionId, roomState.roomId, myClientId);
      }
    };
  }, []);

  // Load client-side WebVTT text subtitles seamlessly without restarting the video stream
  useEffect(() => {
    if (!selectedSub || !selectedSub.isTextSubtitle) {
      setCues([]);
      setActiveCueText('');
      return;
    }
    let cancelled = false;
    const url = `./api/jf/raw/Videos/${media.itemId}/${media.mediaSourceId}/Subtitles/${selectedSub.index}/0/Stream.vtt`;
    void fetch(url)
      .then((r) => (r.ok ? r.text() : ''))
      .then((txt) => {
        if (!cancelled) {
          setCues(txt ? parseWebVtt(txt) : []);
        }
      })
      .catch(() => {
        if (!cancelled) setCues([]);
      });
    return () => {
      cancelled = true;
    };
  }, [media.itemId, media.mediaSourceId, selectedSub?.index, selectedSub?.isTextSubtitle]);

  const tryPlayVideo = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      await video.play();
      setNeedsGestureUnlock(false);
    } catch (err: any) {
      if (err?.name === 'NotAllowedError') {
        setNeedsGestureUnlock(true);
      }
    }
  }, []);

  const emitReadyIfNeeded = useCallback(
    (video: HTMLVideoElement) => {
      if (
        roomState.status === 'BUFFERING' &&
        !video.seeking &&
        video.readyState >= 2 &&
        reportedReadyRevRef.current !== roomState.revision
      ) {
        reportedReadyRevRef.current = roomState.revision;
        setStreamLoading(false);
        syncClient.send({ type: 'CLIENT_READY', revision: roomState.revision });
      }
    },
    [roomState.status, roomState.revision, syncClient],
  );

  // React to authoritative RoomState transitions (BUFFERING / PLAYING / PAUSED)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (startTimerRef.current) {
      clearTimeout(startTimerRef.current);
      startTimerRef.current = null;
    }
    if (waitingDebounceRef.current) {
      clearTimeout(waitingDebounceRef.current);
      waitingDebounceRef.current = null;
    }
    lastStateTransitionMsRef.current = Date.now();

    const expectedSec = computeExpectedTimeSec(roomState, syncClient.clock.serverNowMs());

    if (roomState.status === 'PAUSED') {
      video.pause();
      video.playbackRate = 1.0;
      setStreamLoading(false);
      if (Math.abs(video.currentTime - expectedSec) > 0.5) {
        try {
          video.currentTime = expectedSec;
        } catch {
          // Wait for metadata
        }
      }
      lastHandledRevRef.current = roomState.revision;
      return;
    }

    if (roomState.status === 'BUFFERING') {
      video.pause();
      video.playbackRate = 1.0;
      const revChanged = lastHandledRevRef.current !== roomState.revision;
      lastHandledRevRef.current = roomState.revision;

      // Issue seek ONCE per revision change (never loop on keyframe-snapped Remux streams!)
      if (revChanged && Math.abs(video.currentTime - roomState.anchorTimeSec) > 0.8) {
        try {
          video.currentTime = roomState.anchorTimeSec;
        } catch {
          // Will align on loadedmetadata
        }
      }

      // Check immediately if already buffered & not seeking
      emitReadyIfNeeded(video);
      return;
    }

    if (roomState.status === 'PLAYING') {
      video.playbackRate = roomState.playbackRate;
      const serverNow = syncClient.clock.serverNowMs();
      const delayMs =
        roomState.startAtServerMs !== null ? roomState.startAtServerMs - serverNow : 0;

      if (delayMs > 25) {
        // Precise synchronized start aligned to startAtServerMs
        video.pause();
        startTimerRef.current = setTimeout(() => {
          video.playbackRate = roomState.playbackRate;
          setStreamLoading(false);
          void tryPlayVideo();
        }, delayMs);
      } else {
        if (Math.abs(video.currentTime - expectedSec) > 2.5) {
          try {
            video.currentTime = expectedSec;
            lastHardSeekMsRef.current = Date.now();
          } catch {}
        }
        setStreamLoading(false);
        if (video.paused) {
          void tryPlayVideo();
        }
      }
      lastHandledRevRef.current = roomState.revision;
    }
  }, [
    roomState.revision,
    roomState.status,
    roomState.anchorTimeSec,
    roomState.startAtServerMs,
    roomState.playbackRate,
    syncClient,
    tryPlayVideo,
    emitReadyIfNeeded,
  ]);

  // Safety-net readiness poller while room is BUFFERING (catches browsers that skip onCanPlay after seek)
  useEffect(() => {
    if (roomState.status !== 'BUFFERING') return;
    const poller = setInterval(() => {
      const video = videoRef.current;
      if (video) emitReadyIfNeeded(video);
    }, 250);
    return () => clearInterval(poller);
  }, [roomState.status, roomState.revision, emitReadyIfNeeded]);

  // Continuous 1-second drift convergence loop during PLAYING
  useEffect(() => {
    const timer = setInterval(() => {
      const video = videoRef.current;
      if (!video || roomState.status !== 'PLAYING' || isSeeking || needsGestureUnlock) return;
      if (video.readyState < 2 || video.seeking) return;

      const serverNow = syncClient.clock.serverNowMs();
      if (roomState.startAtServerMs !== null && serverNow < roomState.startAtServerMs) {
        return;
      }

      // Solo viewing: never nudge playbackRate or auto-seek so 60fps hardware decoding stays 100% silky smooth!
      const connectedCount = roomState.participants.filter((p) => p.connected).length;
      if (connectedCount <= 1) {
        if (Math.abs(video.playbackRate - roomState.playbackRate) > 0.005) {
          video.playbackRate = roomState.playbackRate;
        }
        setDriftSec(0);
        if (video.paused && !isQualityReloadRef.current) {
          void tryPlayVideo();
        }
        return;
      }

      const expectedSec = computeExpectedTimeSec(roomState, serverNow);
      const action = evaluateDriftAction(
        expectedSec,
        video.currentTime,
        video.playbackRate,
        roomState.playbackRate,
      );
      setDriftSec(action.driftSec);

      const now = Date.now();
      const absDrift = Math.abs(action.driftSec);
      if (absDrift > 5.0) {
        // Hard seek ONLY for large drifts (> 5s) with a 12s cooldown so we never kill Jellyfin's in-flight Remux segments
        if (now - lastHardSeekMsRef.current > 12_000) {
          try {
            video.currentTime = action.targetTimeSec;
            video.playbackRate = roomState.playbackRate;
            lastHardSeekMsRef.current = now;
          } catch {}
        } else {
          const catchRate = action.driftSec > 0 ? roomState.playbackRate * 1.08 : roomState.playbackRate * 0.92;
          video.playbackRate = Number(Math.min(2.0, Math.max(0.5, catchRate)).toFixed(3));
        }
      } else if (absDrift >= 0.6) {
        // Gentle playback-rate catch-up (1.03x / 0.97x) keeps 60fps frame pacing smooth over high-jitter 5G
        const factor = absDrift > 2.5 ? (action.driftSec > 0 ? 1.06 : 0.94) : action.driftSec > 0 ? 1.03 : 0.97;
        video.playbackRate = Number(Math.min(2.0, Math.max(0.5, roomState.playbackRate * factor)).toFixed(3));
      } else if (absDrift < 0.25 && Math.abs(video.playbackRate - roomState.playbackRate) > 0.005) {
        video.playbackRate = roomState.playbackRate;
      }

      if (video.paused && !isQualityReloadRef.current) {
        void tryPlayVideo();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [roomState, syncClient, isSeeking, needsGestureUnlock, tryPlayVideo]);

  // Periodic sync status report (every 4s) for partner HUD
  useEffect(() => {
    const timer = setInterval(() => {
      const video = videoRef.current;
      if (!video) return;
      syncClient.send({
        type: 'SYNC_REPORT',
        currentTimeSec: video.currentTime || 0,
        isPaused: video.paused,
        isBuffering: streamLoading || video.readyState < 3,
      });
    }, 4000);
    return () => clearInterval(timer);
  }, [syncClient, streamLoading]);

  // Video element DOM event handlers
  const handleReadySignal = () => {
    const video = videoRef.current;
    if (waitingDebounceRef.current) {
      clearTimeout(waitingDebounceRef.current);
      waitingDebounceRef.current = null;
    }
    setStreamLoading(false);
    isQualityReloadRef.current = false;
    if (!video) return;

    if (roomState.status === 'BUFFERING') {
      emitReadyIfNeeded(video);
    } else if (roomState.status === 'PLAYING') {
      if (video.paused) {
        void tryPlayVideo();
      }
    }
  };

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    // For hls.js, startPosition is already passed to Hls constructor; avoid double-seeking and cancelling -1.mp4 init segment!
    if (caps.useNativeHls) {
      const target =
        roomState.status === 'BUFFERING'
          ? roomState.anchorTimeSec
          : computeExpectedTimeSec(roomState, syncClient.clock.serverNowMs());
      if (target > 0.8 && Math.abs(video.currentTime - target) > 1.5) {
        try {
          video.currentTime = target;
        } catch {}
      }
    }
    handleReadySignal();
  };

  const handleWaiting = () => {
    setStreamLoading(true);
    const video = videoRef.current;
    // Ignore brief post-seek/startup stalls (< 2s) and never ping-pong the room within 3s of a transition
    if (
      !video ||
      roomState.status !== 'PLAYING' ||
      isQualityReloadRef.current ||
      isSeeking ||
      Date.now() - lastStateTransitionMsRef.current < 3000
    ) {
      return;
    }
    if (waitingDebounceRef.current) clearTimeout(waitingDebounceRef.current);
    const revAtWait = roomState.revision;
    waitingDebounceRef.current = setTimeout(() => {
      const v = videoRef.current;
      if (v && v.readyState < 3 && !v.paused && roomState.status === 'PLAYING' && roomState.revision === revAtWait) {
        syncClient.send({
          type: 'CLIENT_BUFFERING',
          revision: revAtWait,
          currentTimeSec: v.currentTime,
        });
      }
    }, 2000);
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    if (streamLoading && !video.paused && video.readyState >= 3) {
      setStreamLoading(false);
    }
    if (waitingDebounceRef.current && video.readyState >= 3) {
      clearTimeout(waitingDebounceRef.current);
      waitingDebounceRef.current = null;
    }
    const t = video.currentTime;
    const now = Date.now();
    // Throttle React progress-bar re-renders to ~2 Hz so 60fps decoding stays silky smooth on mobile/tablets
    if (!isSeeking && now - lastTimeUiUpdateMsRef.current >= 480) {
      lastTimeUiUpdateMsRef.current = now;
      setCurrentTimeSec(t);
      if (video.buffered.length > 0) {
        let bufEnd = video.buffered.end(video.buffered.length - 1);
        for (let i = 0; i < video.buffered.length; i++) {
          if (video.buffered.start(i) <= t + 1 && video.buffered.end(i) >= t) {
            bufEnd = video.buffered.end(i);
            break;
          }
        }
        setBufferedSec(bufEnd);
      }
    }
    if (cues.length > 0) {
      const subTime = t + subOffsetSec;
      const hit = cues.find((c) => subTime >= c.startSec && subTime <= c.endSec);
      const nextText = hit ? hit.text : '';
      if (nextText !== activeCueText) setActiveCueText(nextText);
    } else if (activeCueText) {
      setActiveCueText('');
    }
  };

  const handleTogglePlayPause = useCallback(() => {
    bumpControlsTimer();
    const video = videoRef.current;
    if (roomState.status === 'PLAYING' || roomState.status === 'BUFFERING') {
      syncClient.send({ type: 'PAUSE', currentTimeSec: video?.currentTime ?? currentTimeSec });
    } else {
      syncClient.send({ type: 'PLAY' });
    }
  }, [bumpControlsTimer, roomState.status, syncClient, currentTimeSec]);

  const handleCommitSeek = useCallback(
    (target: number, fromScrubber = false) => {
      if (fromScrubber) {
        if (!isScrubbingRef.current) return;
        isScrubbingRef.current = false;
      }
      const clamped = Math.max(0, Math.min(media.durationSec || videoRef.current?.duration || target, target));
      setIsSeeking(false);
      setCurrentTimeSec(clamped);
      bumpControlsTimer();
      syncClient.send({ type: 'SEEK', targetTimeSec: clamped });
    },
    [bumpControlsTimer, media.durationSec, syncClient],
  );

  const handleForceResync = () => {
    const video = videoRef.current;
    if (!video) return;
    const expected = computeExpectedTimeSec(roomState, syncClient.clock.serverNowMs());
    try {
      video.currentTime = expected;
      video.playbackRate = roomState.playbackRate;
    } catch {}
    setDriftSec(0);
    if (roomState.status === 'PLAYING' && video.paused) {
      void tryPlayVideo();
    }
  };

  const handleSelectRate = (rate: number) => {
    bumpControlsTimer();
    syncClient.send({ type: 'SET_RATE', rate });
    setActivePanel('none');
    showToast(`倍速已同步为 ${rate}x`);
  };

  const handleSelectQuality = (next: QualityPreset) => {
    if (next === quality) {
      setActivePanel('none');
      return;
    }
    isQualityReloadRef.current = true;
    localStorage.setItem('pc_quality', next);
    onQualityChange(next);
    syncClient.updateQuality(next);
    setActivePanel('none');
  };

  const handleCycleFitMode = () => {
    bumpControlsTimer();
    const nextIdx = (FIT_MODE_ORDER.indexOf(fitMode) + 1) % FIT_MODE_ORDER.length;
    const nextMode = FIT_MODE_ORDER[nextIdx];
    setFitMode(nextMode);
    localStorage.setItem('pc_fit_mode', nextMode);
    showToast(`画面比例：${FIT_MODE_META[nextMode].label}`);
  };

  const handleToggleLock = () => {
    if (isLocked) {
      setIsLocked(false);
      setShowUnlockBtn(false);
      if (lockHintTimer.current) clearTimeout(lockHintTimer.current);
      setShowControls(true);
      showToast('已解锁屏幕');
    } else {
      setIsLocked(true);
      setActivePanel('none');
      setShowControls(false);
      setShowUnlockBtn(true);
      clearHideControlsTimer();
      if (lockHintTimer.current) clearTimeout(lockHintTimer.current);
      lockHintTimer.current = setTimeout(() => setShowUnlockBtn(false), 2600);
    }
  };

  const currentEpIdx = useMemo(
    () => playlist.findIndex((ep) => ep.id === media.itemId),
    [playlist, media.itemId],
  );

  const nextEpisode = useMemo(
    () => (currentEpIdx >= 0 && currentEpIdx + 1 < playlist.length ? playlist[currentEpIdx + 1] : null),
    [playlist, currentEpIdx],
  );

  const handleSwitchEpisode = useCallback(
    async (ep: MediaCard) => {
      if (!onLoadMedia || switchingEpId) return;
      setSwitchingEpId(ep.id);
      try {
        const [{ media: nextMedia }, hist] = await Promise.all([
          api.getMediaInfo(ep.id),
          api.getHistory().catch(() => ({ map: historyMap })),
        ]);
        const saved = hist.map?.[ep.id];
        const resumeSec =
          saved && !saved.completed && saved.positionSec > 10 ? saved.positionSec : 0;
        setActivePanel('none');
        onLoadMedia(nextMedia, resumeSec);
        showToast(
          resumeSec > 0
            ? `切换至 ${ep.episodeNumber ? `第${ep.episodeNumber}集` : ep.name}（续播 ${formatTime(resumeSec)}）`
            : `切换至 ${ep.episodeNumber ? `第${ep.episodeNumber}集` : ep.name}`,
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : '切集失败');
      } finally {
        setSwitchingEpId(null);
      }
    },
    [onLoadMedia, switchingEpId, historyMap, showToast],
  );

  const lockLandscapeOrientation = async () => {
    try {
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (mode: string) => Promise<void>;
      };
      if (orientation && typeof orientation.lock === 'function') {
        await orientation.lock('landscape');
      }
    } catch {
      // iOS Safari / desktop ignores orientation lock; user can tap Rotate button
    }
  };

  const unlockOrientation = () => {
    try {
      const orientation = screen.orientation as ScreenOrientation & { unlock?: () => void };
      if (orientation && typeof orientation.unlock === 'function') {
        orientation.unlock();
      }
    } catch {}
  };

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    if (!el) return;

    const fsDoc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => Promise<void> | void };
    if (document.fullscreenElement || fsDoc.webkitFullscreenElement) {
      if (document.exitFullscreen) {
        await document.exitFullscreen().catch(() => {});
      } else if (fsDoc.webkitExitFullscreen) {
        await Promise.resolve(fsDoc.webkitExitFullscreen()).catch(() => {});
      }
      unlockOrientation();
      setIsFullscreen(false);
      setPseudoFullscreen(false);
      setRotatedLandscape(false);
      return;
    }
    if (pseudoFullscreen || rotatedLandscape) {
      unlockOrientation();
      setPseudoFullscreen(false);
      setRotatedLandscape(false);
      setIsFullscreen(false);
      return;
    }

    let enteredNative = false;
    try {
      if (el.requestFullscreen) {
        await el.requestFullscreen();
        enteredNative = true;
      } else if (el.webkitRequestFullscreen) {
        await Promise.resolve(el.webkitRequestFullscreen());
        enteredNative = true;
      }
    } catch {
      enteredNative = false;
    }

    if (enteredNative) {
      setIsFullscreen(true);
      await lockLandscapeOrientation();
      return;
    }

    // Fallback (e.g., iPhone Safari where element requestFullscreen is unavailable):
    // enter CSS fullscreen and auto-rotate to landscape if currently portrait!
    setPseudoFullscreen(true);
    setIsFullscreen(true);
    if (window.innerHeight > window.innerWidth) {
      setRotatedLandscape(true);
    }
  }, [pseudoFullscreen, rotatedLandscape]);

  const toggleForceRotate = async () => {
    const next = !rotatedLandscape;
    setRotatedLandscape(next);
    if (next) {
      setPseudoFullscreen(true);
      setIsFullscreen(true);
    } else if (!document.fullscreenElement) {
      setPseudoFullscreen(false);
      setIsFullscreen(false);
    }
  };

  useEffect(() => {
    const onFsChange = () => {
      const fsDoc = document as Document & { webkitFullscreenElement?: Element };
      const active = Boolean(document.fullscreenElement || fsDoc.webkitFullscreenElement);
      setIsFullscreen(active);
      if (!active) {
        unlockOrientation();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange as EventListener);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange as EventListener);
      unlockOrientation();
    };
  }, []);

  // Keyboard shortcuts for Desktop & iPad external keyboards
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        if (activePanel !== 'none') {
          setActivePanel('none');
        } else if (pseudoFullscreen || rotatedLandscape) {
          setPseudoFullscreen(false);
          setRotatedLandscape(false);
          setIsFullscreen(false);
        }
        return;
      }
      if (isLocked) return;

      const cur = videoRef.current?.currentTime ?? currentTimeSec;
      const dur = media.durationSec || videoRef.current?.duration || 1;

      if (e.code === 'Space' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        handleTogglePlayPause();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleCommitSeek(Math.max(0, cur - 10));
        showToast('快退 10 秒');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleCommitSeek(Math.min(dur, cur + 10));
        showToast('快进 10 秒');
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const nextVol = Math.min(1, Number((volume + 0.1).toFixed(2)));
        setVolume(nextVol);
        setIsMuted(false);
        localStorage.setItem('pc_volume', String(nextVol));
        showToast(`音量 ${Math.round(nextVol * 100)}%`);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextVol = Math.max(0, Number((volume - 0.1).toFixed(2)));
        setVolume(nextVol);
        setIsMuted(nextVol <= 0.001);
        localStorage.setItem('pc_volume', String(nextVol));
        showToast(`音量 ${Math.round(nextVol * 100)}%`);
      } else if (e.key === 'm' || e.key === 'M') {
        setIsMuted((m) => {
          showToast(!m ? '已静音' : '已取消静音');
          return !m;
        });
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activePanel,
    pseudoFullscreen,
    rotatedLandscape,
    isLocked,
    currentTimeSec,
    media.durationSec,
    volume,
    handleTogglePlayPause,
    handleCommitSeek,
    toggleFullscreen,
    showToast,
  ]);

  // --- Video Surface Touch Gestures & Tap Handler ---
  const duration = media.durationSec || videoRef.current?.duration || 1;

  const handleSurfaceTap = (clientX: number, clientY: number) => {
    if (isLocked) {
      setShowUnlockBtn((prev) => {
        const next = !prev;
        if (lockHintTimer.current) clearTimeout(lockHintTimer.current);
        if (next) {
          lockHintTimer.current = setTimeout(() => setShowUnlockBtn(false), 3000);
        }
        return next;
      });
      return;
    }

    if (activePanel !== 'none') {
      setActivePanel('none');
      return;
    }

    const rect = containerRef.current?.getBoundingClientRect();
    const metrics = mapTouchToVisual(
      clientX - (rect?.left ?? 0),
      clientY - (rect?.top ?? 0),
      clientX - (rect?.left ?? 0),
      clientY - (rect?.top ?? 0),
      rect?.width ?? window.innerWidth,
      rect?.height ?? window.innerHeight,
      rotatedLandscape,
    );

    const now = Date.now();
    const isDoubleTap =
      now - lastTapRef.current.timeMs < 270 &&
      Math.abs(metrics.startFracX - lastTapRef.current.fracX) < 0.25;

    if (isDoubleTap) {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = { timeMs: 0, fracX: 0.5 };
      const cur = videoRef.current?.currentTime ?? currentTimeSec;
      if (metrics.startFracX < 0.32) {
        handleCommitSeek(Math.max(0, cur - 10));
        showToast('⏪ 快退 10 秒');
      } else if (metrics.startFracX > 0.68) {
        handleCommitSeek(Math.min(duration, cur + 10));
        showToast('⏩ 快进 10 秒');
      } else {
        handleTogglePlayPause();
        showToast(roomState.status === 'PLAYING' ? '⏸ 已暂停' : '▶ 继续播放');
      }
      return;
    }

    lastTapRef.current = { timeMs: now, fracX: metrics.startFracX };
    if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);

    if (!showControlsRef.current) {
      // Controls are hidden: reveal IMMEDIATELY on first tap with zero delay!
      setShowControls(true);
      scheduleAutoHide();
    } else {
      // Controls are currently visible: wait briefly to distinguish double-tap before hiding
      singleTapTimerRef.current = setTimeout(() => {
        singleTapTimerRef.current = null;
        if (!isScrubbingRef.current && !isGestureActiveRef.current && activePanel === 'none') {
          clearHideControlsTimer();
          setShowControls(false);
        }
      }, 220);
    }
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const curSec = videoRef.current?.currentTime ?? currentTimeSec;
    touchGestureRef.current = {
      active: true,
      mode: 'pending',
      startX: t.clientX,
      startY: t.clientY,
      startTimeSec: curSec,
      startBrightness: brightness,
      startVolume: isMuted ? 0 : volume,
      targetSeekSec: curSec,
      moved: false,
    };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const g = touchGestureRef.current;
    if (!g.active || e.touches.length !== 1) return;
    if (isLocked || activePanel !== 'none') return;
    const t = e.touches[0];
    const rect = containerRef.current?.getBoundingClientRect();
    const m = mapTouchToVisual(
      g.startX - (rect?.left ?? 0),
      g.startY - (rect?.top ?? 0),
      t.clientX - (rect?.left ?? 0),
      t.clientY - (rect?.top ?? 0),
      rect?.width ?? window.innerWidth,
      rect?.height ?? window.innerHeight,
      rotatedLandscape,
    );

    if (g.mode === 'pending') {
      if (Math.abs(m.visualDx) < 14 && Math.abs(m.visualDy) < 14) return;
      g.moved = true;
      isGestureActiveRef.current = true;
      clearHideControlsTimer();
      if (Math.abs(m.visualDx) > Math.abs(m.visualDy) * 1.15) {
        g.mode = 'seek';
      } else if (m.startFracX < 0.5) {
        g.mode = 'brightness';
      } else {
        g.mode = 'volume';
      }
    }

    if (g.mode === 'seek') {
      // One full swipe across player width scrubs ~90-180s depending on video length
      const sweepSec = Math.min(180, Math.max(75, duration * 0.08));
      const deltaSec = (m.visualDx / m.visualWidth) * sweepSec;
      const targetSec = Math.max(0, Math.min(duration, g.startTimeSec + deltaSec));
      g.targetSeekSec = targetSec;
      setGestureHud({ kind: 'seek', targetSec, deltaSec: targetSec - g.startTimeSec });
    } else if (g.mode === 'brightness') {
      // Swipe up (-visualDy) increases brightness, swipe down (+visualDy) decreases
      const delta = (-m.visualDy / (m.visualHeight * 0.65)) * 0.75;
      const nextBrightness = Math.max(0.25, Math.min(1, g.startBrightness + delta));
      setBrightness(nextBrightness);
      localStorage.setItem('pc_brightness', nextBrightness.toFixed(2));
      setGestureHud({ kind: 'brightness', value: nextBrightness });
    } else if (g.mode === 'volume') {
      const delta = -m.visualDy / (m.visualHeight * 0.65);
      const nextVol = Math.max(0, Math.min(1, g.startVolume + delta));
      let iosHint = false;
      const video = videoRef.current;
      if (video) {
        const before = video.volume;
        try {
          video.volume = nextVol;
          if (caps.isAppleMobile && Math.abs(nextVol - before) > 0.04 && Math.abs(video.volume - before) < 0.005) {
            iosHint = true;
          }
        } catch {
          iosHint = caps.isAppleMobile;
        }
      }
      if (!iosHint) {
        setVolume(nextVol);
        setIsMuted(nextVol <= 0.005);
        localStorage.setItem('pc_volume', nextVol.toFixed(2));
      }
      setGestureHud({ kind: 'volume', value: iosHint ? volume : nextVol, iosHint });
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    lastTouchEndMsRef.current = Date.now();
    const g = touchGestureRef.current;
    if (!g.active) return;
    g.active = false;
    isGestureActiveRef.current = false;

    if (g.mode === 'seek') {
      const target = g.targetSeekSec;
      setGestureHud(null);
      handleCommitSeek(target);
      return;
    }

    if (g.mode === 'brightness' || g.mode === 'volume') {
      setGestureHud(null);
      if (showControls) bumpControlsTimer();
      return;
    }

    // No drag occurred: treat as tap / double-tap
    if (!g.moved && e.changedTouches.length > 0) {
      const t = e.changedTouches[0];
      handleSurfaceTap(t.clientX, t.clientY);
    }
  };

  const displayTime = isSeeking ? scrubTimeSec : currentTimeSec;
  const progressPct = Math.min(100, Math.max(0, (displayTime / duration) * 100));
  const bufferPct = Math.min(100, Math.max(0, (bufferedSec / duration) * 100));
  const currentQualityObj = QUALITY_OPTIONS.find((q) => q.id === quality) || QUALITY_OPTIONS[2];

  return (
    <div
      ref={containerRef}
      style={
        rotatedLandscape
          ? {
              position: 'fixed',
              top: '50%',
              left: '50%',
              width: '100dvh',
              height: '100dvw',
              transform: 'translate(-50%, -50%) rotate(90deg)',
              zIndex: 60,
            }
          : undefined
      }
      className={`select-none bg-black overflow-hidden flex items-center justify-center ${
        rotatedLandscape
          ? ''
          : pseudoFullscreen
            ? 'fixed inset-0 z-50 h-[100dvh] w-[100dvw]'
            : 'fixed inset-0 z-40 h-[100dvh] w-[100dvw]'
      }`}
    >
      {/* Core HTML5 Video Element (playsinline required for iPadOS sync control!) */}
      <video
        ref={videoRef}
        playsInline
        webkit-playsinline="true"
        x5-video-player-type="h5"
        muted={isMuted}
        onCanPlay={handleReadySignal}
        onCanPlayThrough={handleReadySignal}
        onLoadedData={handleReadySignal}
        onSeeked={handleReadySignal}
        onLoadedMetadata={handleLoadedMetadata}
        onWaiting={handleWaiting}
        onPlaying={() => {
          if (waitingDebounceRef.current) {
            clearTimeout(waitingDebounceRef.current);
            waitingDebounceRef.current = null;
          }
          setStreamLoading(false);
        }}
        onTimeUpdate={handleTimeUpdate}
        style={{ zIndex: 0 }}
        className={`absolute inset-0 h-full w-full bg-black ${FIT_MODE_META[fitMode].className}`}
      />

      {/* Software Brightness Dimming Layer */}
      {brightness < 0.99 && (
        <div
          className="pointer-events-none absolute inset-0 bg-black transition-opacity duration-75"
          style={{ zIndex: 5, opacity: Math.max(0, Math.min(0.75, 1 - brightness)) }}
        />
      )}

      {/* Touch Gesture & Tap Capture Surface (below HUD bars & popovers) */}
      <div
        className="absolute inset-0 touch-none"
        style={{ zIndex: 10 }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => {
          touchGestureRef.current.active = false;
          isGestureActiveRef.current = false;
          setGestureHud(null);
        }}
        onClick={(e) => {
          // Avoid synthetic click right after touch events on iOS/Android
          if (Date.now() - lastTouchEndMsRef.current < 500) return;
          handleSurfaceTap(e.clientX, e.clientY);
        }}
      />

      {/* Custom WebVTT Cinema Subtitle Overlay */}
      {activeCueText && (
        <div
          className={`pointer-events-none absolute left-4 right-4 z-[15] flex justify-center transition-all duration-200 ${
            showControls && !isLocked ? 'bottom-28 sm:bottom-32' : 'bottom-6 sm:bottom-10'
          }`}
        >
          <div
            className={`cinema-subtitle max-w-3xl whitespace-pre-line rounded-lg bg-black/45 px-3.5 py-1.5 text-center font-medium leading-snug text-white ${SUB_SIZE_CLASS[subSize]}`}
          >
            {activeCueText}
          </div>
        </div>
      )}

      {/* Center Gesture HUD (Seek / Brightness / Volume) */}
      {gestureHud && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
          <div className="min-w-[180px] rounded-2xl bg-zinc-950/85 border border-white/15 px-5 py-3.5 text-center shadow-2xl backdrop-blur-md">
            {gestureHud.kind === 'seek' && (
              <div className="space-y-2">
                <div className="flex items-center justify-center gap-2 text-amber-300">
                  {gestureHud.deltaSec >= 0 ? (
                    <FastForward className="h-5 w-5" />
                  ) : (
                    <Rewind className="h-5 w-5" />
                  )}
                  <span className="font-mono text-base font-bold text-white">
                    {formatTime(gestureHud.targetSec)}
                  </span>
                  <span className="font-mono text-xs text-zinc-400">
                    / {formatTime(duration)}
                  </span>
                </div>
                <div className="font-mono text-xs text-amber-300">
                  {gestureHud.deltaSec >= 0 ? '+' : '-'}
                  {formatTime(Math.abs(gestureHud.deltaSec))}
                </div>
                <div className="h-1.5 w-44 overflow-hidden rounded-full bg-white/20">
                  <div
                    className="h-full bg-amber-400"
                    style={{ width: `${Math.min(100, Math.max(0, (gestureHud.targetSec / duration) * 100))}%` }}
                  />
                </div>
              </div>
            )}

            {gestureHud.kind === 'brightness' && (
              <div className="space-y-2">
                <div className="flex items-center justify-center gap-2 text-amber-300">
                  <Sun className="h-5 w-5" />
                  <span className="text-sm font-semibold text-white">
                    亮度 {Math.round(gestureHud.value * 100)}%
                  </span>
                </div>
                <div className="h-1.5 w-40 overflow-hidden rounded-full bg-white/20">
                  <div
                    className="h-full bg-amber-400"
                    style={{ width: `${Math.round(gestureHud.value * 100)}%` }}
                  />
                </div>
              </div>
            )}

            {gestureHud.kind === 'volume' && (
              <div className="space-y-2">
                <div className="flex items-center justify-center gap-2 text-amber-300">
                  {gestureHud.value <= 0.01 ? (
                    <VolumeX className="h-5 w-5" />
                  ) : gestureHud.value < 0.5 ? (
                    <Volume1 className="h-5 w-5" />
                  ) : (
                    <Volume2 className="h-5 w-5" />
                  )}
                  <span className="text-sm font-semibold text-white">
                    {gestureHud.iosHint ? '系统音量控制' : `音量 ${Math.round(gestureHud.value * 100)}%`}
                  </span>
                </div>
                {gestureHud.iosHint ? (
                  <p className="text-[11px] text-zinc-400">iOS 请使用机身侧边音量键</p>
                ) : (
                  <div className="h-1.5 w-40 overflow-hidden rounded-full bg-white/20">
                    <div
                      className="h-full bg-amber-400"
                      style={{ width: `${Math.round(gestureHud.value * 100)}%` }}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Brief Action Toast (Double-tap seek / Aspect Ratio / Speed / Episode Switch) */}
      {toastMsg && !gestureHud && (
        <div className="pointer-events-none absolute top-16 left-1/2 -translate-x-1/2 z-30 rounded-full bg-zinc-950/85 border border-white/15 px-4 py-1.5 text-xs font-medium text-zinc-100 shadow-xl backdrop-blur-md">
          {toastMsg}
        </div>
      )}

      {/* Screen Lock Unlock Button */}
      {isLocked && showUnlockBtn && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleToggleLock();
          }}
          className="absolute left-4 top-1/2 -translate-y-1/2 z-30 flex items-center gap-2 rounded-full bg-zinc-950/85 border border-amber-400/40 px-3.5 py-2.5 text-xs font-medium text-amber-300 shadow-2xl backdrop-blur-md active:scale-95 transition"
          aria-label="解锁屏幕"
        >
          <Unlock className="h-4 w-4" />
          <span>已锁屏 · 点击解锁</span>
        </button>
      )}

      {/* Ready-Gate / Loading Overlay */}
      {(roomState.status === 'BUFFERING' || streamLoading) && !needsGestureUnlock && !streamError && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="flex flex-col items-center gap-3 rounded-2xl bg-zinc-950/85 px-6 py-4 border border-white/10 shadow-2xl">
            <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
            <p className="text-sm font-medium text-zinc-100">
              {roomState.status === 'BUFFERING'
                ? roomState.bufferingReason || '等待双方缓冲就绪...'
                : '正在加载高清视频流...'}
            </p>
            <p className="text-xs text-zinc-400">
              {currentQualityObj.label} · {isDirectRemux ? '零转码直通 (0% GPU)' : '核显转码'} · {caps.engineLabel}
            </p>
          </div>
        </div>
      )}

      {/* Stream Error Banner */}
      {streamError && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="max-w-md rounded-2xl bg-zinc-900 border border-rose-500/30 p-6 text-center space-y-4">
            <p className="text-sm text-rose-300">{streamError}</p>
            <div className="flex justify-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setStreamError('');
                  setStreamReloadNonce((n) => n + 1);
                }}
                className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-medium text-black"
              >
                重试加载
              </button>
              <button
                type="button"
                onClick={() => {
                  setStreamError('');
                  handleSelectQuality('1080p-8m');
                }}
                className="rounded-xl bg-zinc-800 px-4 py-2 text-sm text-zinc-200"
              >
                切到 1080P 流畅档
              </button>
            </div>
          </div>
        </div>
      )}

      {/* iOS / Browser Autoplay Gesture Unlock Overlay */}
      {needsGestureUnlock && (
        <div
          onClick={(e) => {
            e.stopPropagation();
            handleForceResync();
            void tryPlayVideo();
          }}
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 backdrop-blur-sm cursor-pointer"
        >
          <div className="flex flex-col items-center gap-3 rounded-3xl bg-zinc-900/90 border border-amber-400/40 px-8 py-6 shadow-2xl active:scale-95 transition">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-400 text-black shadow-lg">
              <Play className="h-8 w-8 fill-current ml-1" />
            </div>
            <p className="text-base font-semibold text-white">点击开启同步播放</p>
            <p className="text-xs text-zinc-400">解锁平板音视频播放权限并自动对齐房间时间</p>
          </div>
        </div>
      )}

      {/* Top Bar: Back + Title + Sync HUD */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ zIndex: 25 }}
        className={`absolute top-0 left-0 right-0 safe-pt safe-px pb-8 bg-gradient-to-b from-black/85 via-black/40 to-transparent transition-opacity duration-200 ${
          showControls && !isLocked ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => onBackToLibrary()}
              className="shrink-0 flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-sm text-zinc-100 hover:bg-white/20 active:scale-95 transition backdrop-blur-md"
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden sm:inline">选片</span>
            </button>
            <div className="min-w-0">
              <h2 className="truncate text-sm sm:text-base font-semibold text-white">
                {media.seriesName ? `${media.seriesName} ${media.seasonEpisode || ''}` : media.title}
              </h2>
              {media.videoSummary && (
                <p className="truncate text-[11px] text-zinc-400">{media.videoSummary}</p>
              )}
            </div>
          </div>

          <SyncHud
            roomState={roomState}
            myClientId={myClientId}
            transport={transport}
            driftSec={driftSec}
            rttMs={syncClient.clock.getRttMs()}
            onForceResync={handleForceResync}
          />
        </div>
      </div>

      {/* Bottom Control Bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
        onTouchEnd={(e) => e.stopPropagation()}
        style={{ zIndex: 25 }}
        className={`absolute bottom-0 left-0 right-0 safe-pb safe-px pt-10 bg-gradient-to-t from-black/95 via-black/70 to-transparent transition-opacity duration-200 ${
          showControls && !isLocked ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Scrubbing Progress Bar (controls stay pinned open while dragging!) */}
        <div className="mb-3 flex items-center gap-2.5 sm:gap-3">
          <span className="w-12 sm:w-14 shrink-0 text-right font-mono text-xs text-zinc-200">
            {formatTime(displayTime)}
          </span>
          <div className="relative flex-1 h-8 flex items-center">
            {/* Floating timestamp pill while dragging progress bar */}
            {isSeeking && (
              <div
                className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-md bg-amber-400 px-2 py-0.5 font-mono text-[11px] font-bold text-black shadow-lg"
                style={{ left: `${Math.min(96, Math.max(4, progressPct))}%` }}
              >
                {formatTime(displayTime)}
              </div>
            )}
            <div className="h-1.5 w-full rounded-full bg-white/20 overflow-hidden">
              <div
                className="h-full bg-white/35 transition-all"
                style={{ width: `${bufferPct}%` }}
              />
            </div>
            <div
              className="pointer-events-none absolute left-0 h-1.5 rounded-full bg-amber-400"
              style={{ width: `${progressPct}%` }}
            />
            {/* Visible scrubber thumb */}
            <div
              className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 rounded-full bg-amber-400 shadow-md ring-2 ring-white/80 transition-transform ${
                isSeeking ? 'h-4 w-4 scale-110' : 'h-3 w-3'
              }`}
              style={{ left: `${progressPct}%` }}
            />
            <input
              type="range"
              min={0}
              max={duration}
              step={1}
              value={displayTime}
              onPointerDown={() => {
                clearHideControlsTimer();
                isScrubbingRef.current = true;
                setIsSeeking(true);
                setShowControls(true);
              }}
              onTouchStart={() => {
                clearHideControlsTimer();
                isScrubbingRef.current = true;
                setIsSeeking(true);
                setShowControls(true);
              }}
              onChange={(e) => {
                clearHideControlsTimer();
                isScrubbingRef.current = true;
                setIsSeeking(true);
                setScrubTimeSec(Number(e.target.value));
              }}
              onPointerUp={(e) => handleCommitSeek(Number((e.target as HTMLInputElement).value), true)}
              onTouchEnd={(e) => handleCommitSeek(Number((e.target as HTMLInputElement).value), true)}
              onPointerCancel={() => {
                isScrubbingRef.current = false;
                setIsSeeking(false);
                bumpControlsTimer();
              }}
              onTouchCancel={() => {
                isScrubbingRef.current = false;
                setIsSeeking(false);
                bumpControlsTimer();
              }}
              onKeyUp={(e) => handleCommitSeek(Number((e.target as HTMLInputElement).value), true)}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0 touch-none"
              aria-label="播放进度"
            />
          </div>
          <span className="w-12 sm:w-14 shrink-0 font-mono text-xs text-zinc-400">
            {formatTime(duration)}
          </span>
        </div>

        {/* Control Buttons Row: Pinned Play/Pause + Horizontally Scrollable Action Strip */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleTogglePlayPause}
            className="shrink-0 flex h-10 w-10 items-center justify-center rounded-full bg-amber-400 text-black hover:bg-amber-300 active:scale-95 transition shadow-lg"
            aria-label="播放或暂停"
          >
            {roomState.status === 'PLAYING' ? (
              <Pause className="h-5 w-5 fill-current" />
            ) : (
              <Play className="h-5 w-5 fill-current ml-0.5" />
            )}
          </button>

          {/* Horizontally scrollable toolbar so narrow phones/tablets can always swipe to reach every button */}
          <div
            onScroll={() => bumpControlsTimer()}
            style={{ touchAction: 'pan-x' }}
            className="flex-1 min-w-0 flex items-center gap-1.5 sm:gap-2 overflow-x-auto no-scrollbar py-0.5"
          >
            <button
              type="button"
              onClick={() => handleCommitSeek(Math.max(0, displayTime - 15))}
              className="shrink-0 rounded-lg bg-white/10 px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/20 active:scale-95"
            >
              -15s
            </button>
            <button
              type="button"
              onClick={() => handleCommitSeek(Math.min(duration, displayTime + 15))}
              className="shrink-0 rounded-lg bg-white/10 px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/20 active:scale-95"
            >
              +15s
            </button>

            {nextEpisode && onLoadMedia && (
              <button
                type="button"
                disabled={Boolean(switchingEpId)}
                onClick={() => void handleSwitchEpisode(nextEpisode)}
                className="shrink-0 flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-2 text-xs text-zinc-100 hover:bg-white/20 active:scale-95 disabled:opacity-50"
                title={`播放下一集：${nextEpisode.name}`}
              >
                <SkipForward className="h-3.5 w-3.5" />
                <span>下一集</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                bumpControlsTimer();
                setIsMuted((m) => !m);
              }}
              className="shrink-0 flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-zinc-200 hover:bg-white/20"
              aria-label="静音切换"
              title="静音切换"
            >
              {isMuted || volume <= 0.005 ? (
                <VolumeX className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>

            {/* Flexible spacer: pushes right-hand settings to the far right on wide screens, collapses cleanly when narrow */}
            <div className="flex-1 min-w-[4px]" />

            {/* Episode Drawer Button */}
            {playlist.length > 1 && onLoadMedia && (
              <button
                type="button"
                onClick={() => setActivePanel((p) => (p === 'episodes' ? 'none' : 'episodes'))}
                className={`shrink-0 flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs font-medium border transition ${
                  activePanel === 'episodes'
                    ? 'bg-amber-500/20 text-amber-300 border-amber-400/50'
                    : 'bg-white/10 text-zinc-100 border-transparent hover:bg-white/20'
                }`}
              >
                <ListVideo className="h-3.5 w-3.5" />
                <span>选集</span>
              </button>
            )}

            {/* Synced Room Playback Speed Button */}
            <button
              type="button"
              onClick={() => setActivePanel((p) => (p === 'speed' ? 'none' : 'speed'))}
              className={`shrink-0 flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs font-medium border transition ${
                Math.abs(roomState.playbackRate - 1.0) > 0.01
                  ? 'bg-amber-500/20 text-amber-300 border-amber-400/50'
                  : 'bg-white/10 text-zinc-100 border-transparent hover:bg-white/20'
              }`}
              title="放映室同步倍速"
            >
              <Gauge className="h-3.5 w-3.5" />
              <span>{roomState.playbackRate === 1 ? '倍速' : `${roomState.playbackRate}x`}</span>
            </button>

            {/* Independent Quality Selector Button */}
            <button
              type="button"
              onClick={() => setActivePanel((p) => (p === 'quality' ? 'none' : 'quality'))}
              className="shrink-0 flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 sm:px-3 py-2 text-xs font-medium text-amber-300 hover:bg-white/20 border border-amber-400/25"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>{currentQualityObj.shortLabel}</span>
            </button>

            {/* Audio & Subtitle Selector Button */}
            <button
              type="button"
              onClick={() => setActivePanel((p) => (p === 'tracks' ? 'none' : 'tracks'))}
              className="shrink-0 flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 sm:px-3 py-2 text-xs font-medium text-zinc-100 hover:bg-white/20"
            >
              <Captions className="h-3.5 w-3.5" />
              <span>音轨/字幕</span>
            </button>

            {/* Aspect Ratio Cycle Button */}
            <button
              type="button"
              onClick={handleCycleFitMode}
              className={`shrink-0 flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
                fitMode !== 'contain'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-400/40'
                  : 'bg-white/10 text-zinc-100 hover:bg-white/20'
              }`}
              title="切换画面比例（适应 / 铺满去黑边 / 拉伸）"
            >
              <RectangleHorizontal className="h-3.5 w-3.5" />
              <span>{FIT_MODE_META[fitMode].label}</span>
            </button>

            {/* Screen Lock Button */}
            <button
              type="button"
              onClick={handleToggleLock}
              className="shrink-0 flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-2 text-xs text-zinc-100 hover:bg-white/20"
              title="锁屏防误触"
              aria-label="锁屏防误触"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>锁屏</span>
            </button>

            {/* Switch Movie */}
            <button
              type="button"
              onClick={onBackToLibrary}
              className="shrink-0 flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/20"
            >
              <Film className="h-3.5 w-3.5" />
              <span>换片</span>
            </button>

            {/* Force 90° Landscape Rotate (works even with portrait lock ON!) */}
            <button
              type="button"
              onClick={() => void toggleForceRotate()}
              className={`shrink-0 flex h-9 w-9 items-center justify-center rounded-lg transition ${
                rotatedLandscape
                  ? 'bg-amber-400 text-black'
                  : 'bg-white/10 text-zinc-100 hover:bg-white/20'
              }`}
              title="一键横屏旋转（无需关闭系统竖屏锁）"
              aria-label="横屏旋转"
            >
              <RotateCw className="h-4 w-4" />
            </button>

            {/* Fullscreen Toggle (auto-locks landscape on Android) */}
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="shrink-0 flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-zinc-100 hover:bg-white/20"
              title="全屏并自动横屏"
              aria-label="全屏切换"
            >
              {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>

      {/* Synced Room Playback Speed Popover */}
      {activePanel === 'speed' && (
        <div
          onClick={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          className="absolute bottom-24 right-4 z-30 w-60 rounded-2xl bg-zinc-950/95 border border-white/15 p-3 shadow-2xl backdrop-blur-xl"
        >
          <div className="mb-1 px-1 text-xs font-semibold text-zinc-200">
            放映室同步倍速（双方生效）
          </div>
          <div className="mb-2 px-1 text-[10px] text-zinc-500 truncate">
            已按剧集记住 · 《{seriesDisplayName}》
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {PLAYBACK_RATES.map((rate) => (
              <button
                key={rate}
                type="button"
                onClick={() => handleSelectRate(rate)}
                className={`rounded-xl py-2 text-xs font-mono font-semibold transition ${
                  Math.abs(roomState.playbackRate - rate) < 0.01
                    ? 'bg-amber-400 text-black'
                    : 'bg-white/5 text-zinc-200 hover:bg-white/15'
                }`}
              >
                {rate.toFixed(rate % 1 === 0 ? 1 : 2).replace(/0$/, '')}x
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Independent Quality Popover */}
      {activePanel === 'quality' && (
        <div
          onClick={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          className="absolute bottom-24 right-4 z-30 w-72 sm:w-80 max-h-[65vh] overflow-y-auto rounded-2xl bg-zinc-950/95 border border-white/15 p-3 shadow-2xl backdrop-blur-xl"
        >
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-xs font-semibold text-zinc-200">本机独立画质（不影响对方）</span>
            <span className="text-[11px] text-zinc-500">{caps.engineLabel}</span>
          </div>
          {media.videoBitrate && media.videoBitrate > 0 && (
            <div className="mb-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-1.5 text-[11px] text-emerald-300">
              当前片源码率仅 {(media.videoBitrate / 1_000_000).toFixed(1)} Mbps
              {isDirectRemux ? ' · 已自动零转码直通（最流畅）' : ' · 建议开启下方 HEVC 享零转码直通'}
            </div>
          )}
          <div className="space-y-1">
            {QUALITY_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleSelectQuality(opt.id)}
                className={`w-full rounded-xl px-3 py-2 text-left transition ${
                  quality === opt.id
                    ? 'bg-amber-500/20 border border-amber-400/50 text-amber-200'
                    : 'hover:bg-white/5 text-zinc-200 border border-transparent'
                }`}
              >
                <div className="text-xs font-semibold">{opt.label}</div>
                <div className="text-[11px] text-zinc-400">{opt.description}</div>
              </button>
            ))}
          </div>
          <label className="mt-2.5 flex items-center justify-between rounded-xl bg-white/5 px-3 py-2 text-xs text-zinc-300 cursor-pointer">
            <span>优先 HEVC (H.265) 省流</span>
            <input
              type="checkbox"
              checked={preferHevc}
              onChange={(e) => {
                const v = e.target.checked;
                setPreferHevc(v);
                localStorage.setItem('pc_prefer_hevc', String(v));
              }}
              className="accent-amber-400 h-4 w-4"
            />
          </label>
        </div>
      )}

      {/* Audio & Subtitle Popover (with Subtitle Size & Offset controls) */}
      {activePanel === 'tracks' && (
        <div
          onClick={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          className="absolute bottom-24 right-4 z-30 w-72 sm:w-80 max-h-[65vh] overflow-y-auto rounded-2xl bg-zinc-950/95 border border-white/15 p-3.5 shadow-2xl backdrop-blur-xl space-y-4"
        >
          <div className="text-[11px] text-amber-300/80 truncate">
            选项将按剧集自动记住 · 《{seriesDisplayName}》
          </div>
          <div>
            <div className="mb-1.5 text-xs font-semibold text-zinc-300">音轨（自动转 AAC 兼容）</div>
            <div className="space-y-1">
              {media.audioTracks.map((tr) => (
                <button
                  key={tr.index}
                  type="button"
                  onClick={() => {
                    isQualityReloadRef.current = true;
                    setAudioIndex(tr.index);
                    void api.saveSeriesPref(seriesKey, {
                      audioTitle: tr.displayTitle,
                      audioLang: tr.language,
                    });
                    setActivePanel('none');
                  }}
                  className={`w-full rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                    audioIndex === tr.index
                      ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
                      : 'hover:bg-white/5 text-zinc-300'
                  }`}
                >
                  {tr.displayTitle}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 text-xs font-semibold text-zinc-300">字幕（本机独立生效）</div>
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => {
                  setSubtitleIndex(null);
                  void api.saveSeriesPref(seriesKey, {
                    subtitleMode: 'off',
                    subtitleTitle: '',
                    subtitleLang: '',
                  });
                  setActivePanel('none');
                }}
                className={`w-full rounded-lg px-2.5 py-1.5 text-left text-xs ${
                  subtitleIndex === null
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
                    : 'hover:bg-white/5 text-zinc-300'
                }`}
              >
                关闭字幕
              </button>
              {media.subtitleTracks.map((sub) => (
                <button
                  key={sub.index}
                  type="button"
                  onClick={() => {
                    if (!sub.isTextSubtitle) isQualityReloadRef.current = true;
                    setSubtitleIndex(sub.index);
                    void api.saveSeriesPref(seriesKey, {
                      subtitleMode: 'track',
                      subtitleTitle: sub.displayTitle,
                      subtitleLang: sub.language,
                    });
                    setActivePanel('none');
                  }}
                  className={`w-full rounded-lg px-2.5 py-1.5 text-left text-xs flex items-center justify-between gap-2 ${
                    subtitleIndex === sub.index
                      ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
                      : 'hover:bg-white/5 text-zinc-300'
                  }`}
                >
                  <span className="truncate">{sub.displayTitle}</span>
                  <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-400">
                    {sub.isTextSubtitle ? '外挂' : '烧录'}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Subtitle Display Tweaks (for client-rendered VTT subtitles) */}
          {selectedSub?.isTextSubtitle && (
            <div className="space-y-2.5 border-t border-white/10 pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-zinc-400">字幕字号</span>
                <div className="flex items-center gap-1">
                  {(['sm', 'md', 'lg'] as SubtitleSize[]).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => {
                        setSubSize(sz);
                        localStorage.setItem('pc_sub_size', sz);
                      }}
                      className={`rounded-lg px-2.5 py-1 text-xs transition ${
                        subSize === sz
                          ? 'bg-amber-400 text-black font-semibold'
                          : 'bg-white/10 text-zinc-300 hover:bg-white/20'
                      }`}
                    >
                      {sz === 'sm' ? '小' : sz === 'md' ? '中' : '大'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-zinc-400">字幕时间偏移</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSubOffsetSec((v) => Number((v - 0.5).toFixed(1)))}
                    className="rounded-lg bg-white/10 px-2 py-1 text-xs text-zinc-200 hover:bg-white/20"
                  >
                    -0.5s
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubOffsetSec(0)}
                    className="rounded-lg bg-white/5 px-2 py-1 font-mono text-[11px] text-amber-300"
                    title="点击重置偏移"
                  >
                    {subOffsetSec >= 0 ? `+${subOffsetSec.toFixed(1)}s` : `${subOffsetSec.toFixed(1)}s`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubOffsetSec((v) => Number((v + 0.5).toFixed(1)))}
                    className="rounded-lg bg-white/10 px-2 py-1 text-xs text-zinc-200 hover:bg-white/20"
                  >
                    +0.5s
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* In-Player Episode Selector Slide-Over Drawer */}
      {activePanel === 'episodes' && playlist.length > 1 && onLoadMedia && (
        <div
          onClick={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          className="absolute top-0 right-0 bottom-0 z-30 w-72 sm:w-80 bg-zinc-950/95 border-l border-white/15 shadow-2xl backdrop-blur-xl flex flex-col safe-pt safe-pb"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white truncate">
                选集 · 《{seriesDisplayName}》
              </div>
              <div className="text-[11px] text-zinc-400">共 {playlist.length} 集</div>
            </div>
            <button
              type="button"
              onClick={() => setActivePanel('none')}
              className="rounded-lg bg-white/10 p-1.5 text-zinc-300 hover:bg-white/20"
              aria-label="关闭选集"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {playlist.map((ep, idx) => {
              const isCurrent = ep.id === media.itemId;
              const rec = historyMap[ep.id];
              const epDur = rec?.durationSec || ep.durationSec || 0;
              const pct =
                rec && epDur > 0
                  ? Math.min(100, Math.round((rec.positionSec / epDur) * 100))
                  : 0;
              return (
                <button
                  key={ep.id}
                  type="button"
                  disabled={isCurrent || Boolean(switchingEpId)}
                  onClick={() => void handleSwitchEpisode(ep)}
                  className={`w-full rounded-xl p-2.5 text-left border transition ${
                    isCurrent
                      ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                      : 'bg-white/5 border-white/5 text-zinc-200 hover:bg-white/10'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium">
                      {ep.episodeNumber ? `第 ${ep.episodeNumber} 集` : `第 ${idx + 1} 集`}
                      {ep.name && !ep.name.includes(`第${ep.episodeNumber}集`) ? ` · ${ep.name}` : ''}
                    </span>
                    {isCurrent && (
                      <span className="shrink-0 rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold text-black">
                        播放中
                      </span>
                    )}
                    {switchingEpId === ep.id && (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-400" />
                    )}
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-400">
                    <span>
                      {rec?.completed
                        ? '已看完'
                        : rec && rec.positionSec > 10
                          ? `看到 ${formatTime(rec.positionSec)}`
                          : ep.durationSec > 0
                            ? formatTime(ep.durationSec)
                            : '未播放'}
                    </span>
                    {pct > 0 && !rec?.completed && <span>{pct}%</span>}
                  </div>
                  {pct > 0 && (
                    <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/15">
                      <div
                        className={`h-full ${rec?.completed ? 'bg-emerald-400' : 'bg-amber-400'}`}
                        style={{ width: `${rec?.completed ? 100 : pct}%` }}
                      />
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
