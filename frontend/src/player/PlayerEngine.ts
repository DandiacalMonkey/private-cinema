import Hls from 'hls.js';

export interface DeviceCapabilities {
  isAppleMobile: boolean;
  useNativeHls: boolean;
  supportsHevc: boolean;
  engineLabel: string;
}

/**
 * Runtime codec & engine detection:
 * - iPadOS / iOS Safari & WKWebView: Native <video> HLS + HEVC 10-bit fMP4 hardware decode
 * - Android Chrome / Edge / WebView & Desktop: hls.js MSE (defaults to H.264 unless HEVC is explicitly opted-in or natively Safari)
 */
export function detectDeviceCapabilities(preferHevcOverride?: boolean): DeviceCapabilities {
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /^((?!chrome|android|edg|crios|fxios).)*safari/i.test(ua);

  const probeVideo = document.createElement('video');
  const nativeHlsSupport = probeVideo.canPlayType('application/vnd.apple.mpegurl') !== '';
  const mseHlsSupported = Hls.isSupported();

  // iOS/iPadOS must always use native HLS (no MSE on iPhone, flaky on iPadOS WebView)
  const useNativeHls = isIOS || (!mseHlsSupported && nativeHlsSupport);

  const hevcMp4Probe =
    probeVideo.canPlayType('video/mp4; codecs="hvc1.1.6.L120.90"') !== '' ||
    probeVideo.canPlayType('video/mp4; codecs="hev1.1.6.L120.90"') !== '';
  const mseHevcProbe =
    typeof MediaSource !== 'undefined' &&
    typeof MediaSource.isTypeSupported === 'function' &&
    (MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="hev1.1.6.L120.90"'));

  const canDecodeHevc = useNativeHls ? hevcMp4Probe : mseHevcProbe;

  // Enable HEVC automatically on both Apple devices AND modern Android/Desktop browsers with hardware HEVC MSE
  // (with automatic seamless fallback to H.264 if a device ever throws a media decode error!)
  const supportsHevc =
    preferHevcOverride !== undefined ? preferHevcOverride && canDecodeHevc : canDecodeHevc;

  return {
    isAppleMobile: isIOS,
    useNativeHls,
    supportsHevc,
    engineLabel: useNativeHls
      ? `原生 HLS (${supportsHevc ? 'HEVC' : 'H.264'})`
      : `hls.js (${supportsHevc ? 'HEVC' : 'H.264'})`,
  };
}

export class HlsPlayerController {
  private hls: Hls | null = null;

  attach(
    video: HTMLVideoElement,
    streamUrl: string,
    useNativeHls: boolean,
    startPositionSec: number,
    onFatalError?: (message: string) => void,
  ): void {
    this.destroy(video);

    if (useNativeHls) {
      video.src = streamUrl;
      video.load();
      if (startPositionSec > 0.5) {
        const onMeta = () => {
          video.removeEventListener('loadedmetadata', onMeta);
          try {
            video.currentTime = startPositionSec;
          } catch {
            // Seek deferred to sync loop
          }
        };
        video.addEventListener('loadedmetadata', onMeta);
      }
      return;
    }

    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
      startPosition: startPositionSec > 0.5 ? startPositionSec : -1,
      maxBufferLength: 90,
      maxMaxBufferLength: 150,
      maxBufferSize: 150 * 1000 * 1000, // Pre-buffer ~1.5-2.5 min ahead to absorb 5G/remote jitter
      backBufferLength: 30,
      fragLoadingTimeOut: 25_000,
      fragLoadingMaxRetry: 5,
      fragLoadingRetryDelay: 600,
      manifestLoadingTimeOut: 20_000,
      manifestLoadingMaxRetry: 4,
      nudgeOffset: 0.2,
      nudgeMaxRetry: 10,
      maxBufferHole: 1.5,
    });
    this.hls = hls;

    hls.on(Hls.Events.ERROR, (_ev, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        hls.startLoad();
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        hls.recoverMediaError();
      } else {
        onFatalError?.(`播放流异常 (${data.details})，请尝试切换画质档位`);
      }
    });

    hls.loadSource(streamUrl);
    hls.attachMedia(video);
  }

  destroy(video?: HTMLVideoElement | null): void {
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
  }
}

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

function parseVttTimestamp(ts: string): number {
  const clean = ts.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

/**
 * Lightweight WebVTT parser for custom cinema subtitle overlay (renders identically on iOS/Android fullscreen).
 */
export function parseWebVtt(raw: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const blocks = raw.replace(/\r\n/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    const timingIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingIdx < 0) continue;
    const [rawStart, rawEnd] = lines[timingIdx].split('-->');
    if (!rawStart || !rawEnd) continue;
    const startSec = parseVttTimestamp(rawStart);
    const endSec = parseVttTimestamp(rawEnd.trim().split(/\s+/)[0]);
    const text = lines
      .slice(timingIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '') // Strip simple HTML tags from VTT
      .trim();
    if (text && endSec > startSec) {
      cues.push({ startSec, endSec, text });
    }
  }
  return cues;
}

export async function requestWakeLock(): Promise<WakeLockSentinel | null> {
  try {
    if ('wakeLock' in navigator && navigator.wakeLock) {
      return await navigator.wakeLock.request('screen');
    }
  } catch {
    // Not supported or non-HTTPS LAN context
  }
  return null;
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export interface VisualTouchMetrics {
  /** Horizontal movement in visual player coordinates (+ = right / forward) */
  visualDx: number;
  /** Vertical movement in visual player coordinates (+ = down, - = up) */
  visualDy: number;
  /** Visual horizontal start fraction in [0, 1] (0 = left edge, 1 = right edge) */
  startFracX: number;
  /** Visual width & height of the player */
  visualWidth: number;
  visualHeight: number;
}

/**
 * Maps raw viewport touch coordinates into the player's visual coordinate frame,
 * accounting for our 90-degree clockwise CSS forced-landscape mode!
 */
export function mapTouchToVisual(
  rawStartX: number,
  rawStartY: number,
  rawCurX: number,
  rawCurY: number,
  viewportW: number,
  viewportH: number,
  rotated90Cw: boolean,
): VisualTouchMetrics {
  const dx = rawCurX - rawStartX;
  const dy = rawCurY - rawStartY;
  if (!rotated90Cw) {
    return {
      visualDx: dx,
      visualDy: dy,
      startFracX: viewportW > 0 ? Math.min(1, Math.max(0, rawStartX / viewportW)) : 0.5,
      visualWidth: Math.max(1, viewportW),
      visualHeight: Math.max(1, viewportH),
    };
  }
  // Rotated 90° clockwise: visual +X (right) = raw +Y (down); visual +Y (down) = raw -X (left)
  return {
    visualDx: dy,
    visualDy: -dx,
    startFracX: viewportH > 0 ? Math.min(1, Math.max(0, rawStartY / viewportH)) : 0.5,
    visualWidth: Math.max(1, viewportH),
    visualHeight: Math.max(1, viewportW),
  };
}
