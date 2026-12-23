export type QualityPreset =
  | 'remux'     // LAN / high-speed: original video copy + AAC audio
  | '4k-25m'    // Remote 4K high bitrate (25 Mbps)
  | '4k-15m'    // Remote 4K balanced (15 Mbps)
  | '1080p-8m'  // Smooth 1080P (8 Mbps)
  | '720p-4m';  // Weak network fallback (4 Mbps)

export interface QualityOption {
  id: QualityPreset;
  label: string;
  shortLabel: string;
  description: string;
  maxBitrate: number;
  maxWidth?: number;
  maxHeight?: number;
  allowVideoCopy: boolean;
}

export const QUALITY_OPTIONS: QualityOption[] = [
  {
    id: 'remux',
    label: '原画直通 (Remux)',
    shortLabel: '原画',
    description: '视频无损直通，仅音频转 AAC（推荐局域网 Wi-Fi）',
    maxBitrate: 120_000_000,
    allowVideoCopy: true,
  },
  {
    id: '4k-25m',
    label: '4K 超清 (25 Mbps)',
    shortLabel: '4K 25M',
    description: '核显转码 4K 高码率（适合高速外网）',
    maxBitrate: 25_000_000,
    maxWidth: 3840,
    maxHeight: 2160,
    allowVideoCopy: false,
  },
  {
    id: '4k-15m',
    label: '4K 省流 (15 Mbps)',
    shortLabel: '4K 15M',
    description: '核显转码 4K 均衡码率（推荐异地 5G/Wi-Fi）',
    maxBitrate: 15_000_000,
    maxWidth: 3840,
    maxHeight: 2160,
    allowVideoCopy: false,
  },
  {
    id: '1080p-8m',
    label: '1080P 流畅 (8 Mbps)',
    shortLabel: '1080P',
    description: '核显转码 1080P 流畅档',
    maxBitrate: 8_000_000,
    maxWidth: 1920,
    maxHeight: 1080,
    allowVideoCopy: false,
  },
  {
    id: '720p-4m',
    label: '720P 极速 (4 Mbps)',
    shortLabel: '720P',
    description: '弱网兜底档位',
    maxBitrate: 4_000_000,
    maxWidth: 1280,
    maxHeight: 720,
    allowVideoCopy: false,
  },
];

export const PLAYBACK_RATES = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0] as const;

export type RoomPlayStatus = 'IDLE' | 'BUFFERING' | 'PLAYING' | 'PAUSED';

export interface MediaTrackInfo {
  index: number;
  type: 'Video' | 'Audio' | 'Subtitle';
  codec: string;
  language?: string;
  displayTitle: string;
  isDefault?: boolean;
  isTextSubtitle?: boolean;
  channels?: number;
}

export interface RoomMediaInfo {
  itemId: string;
  mediaSourceId: string;
  title: string;
  seriesName?: string;
  seasonEpisode?: string;
  durationSec: number;
  posterUrl?: string;
  audioTracks: MediaTrackInfo[];
  subtitleTracks: MediaTrackInfo[];
  videoSummary?: string;
  videoCodec?: string;
  videoBitrate?: number;
  videoFps?: number;
}

export interface RoomParticipant {
  clientId: string;
  nickname: string;
  quality: QualityPreset;
  readyRevision: number;
  isBuffering: boolean;
  currentTimeSec: number;
  connected: boolean;
  lastSeenServerMs: number;
}

export interface RoomState {
  roomId: string;
  revision: number;
  status: RoomPlayStatus;
  media: RoomMediaInfo | null;
  anchorTimeSec: number;
  updatedAtServerMs: number;
  startAtServerMs: number | null;
  playbackRate: number;
  bufferingReason?: string;
  bufferingDeadlineServerMs?: number | null;
  participants: RoomParticipant[];
}

export interface SeriesPreferences {
  seriesKey: string;
  playbackRate?: number;
  subtitleMode?: 'off' | 'track';
  subtitleLang?: string;
  subtitleTitle?: string;
  audioLang?: string;
  audioTitle?: string;
  updatedAtMs: number;
}

export function getSeriesKey(media: Pick<RoomMediaInfo, 'itemId' | 'seriesName'>): string {
  const s = (media.seriesName || '').trim();
  return s ? `series:${s}` : `item:${media.itemId}`;
}

export interface WatchProgressRecord {
  itemId: string;
  title: string;
  seriesName?: string;
  seasonEpisode?: string;
  posterUrl?: string;
  positionSec: number;
  durationSec: number;
  percent: number;
  completed: boolean;
  updatedAtMs: number;
}

export type ClientMessage =
  | { type: 'PING'; clientSendMs: number }
  | { type: 'JOIN'; roomId: string; clientId: string; nickname: string; quality: QualityPreset }
  | { type: 'LOAD_MEDIA'; media: RoomMediaInfo; startTimeSec?: number }
  | { type: 'PLAY' }
  | { type: 'PAUSE'; currentTimeSec: number }
  | { type: 'SEEK'; targetTimeSec: number }
  | { type: 'SET_RATE'; rate: number }
  | { type: 'CLIENT_READY'; revision: number }
  | { type: 'CLIENT_BUFFERING'; revision: number; currentTimeSec: number }
  | { type: 'SWITCH_QUALITY'; quality: QualityPreset }
  | { type: 'SYNC_REPORT'; currentTimeSec: number; isPaused: boolean; isBuffering: boolean }
  | { type: 'REGISTER_SESSION'; deviceId: string; playSessionId: string }
  | { type: 'CHAT'; text: string };

export type ServerMessage =
  | { type: 'PONG'; clientSendMs: number; serverTsMs: number }
  | { type: 'ROOM_STATE'; state: RoomState; serverTsMs: number }
  | { type: 'CHAT'; clientId: string; nickname: string; text: string; serverTsMs: number }
  | { type: 'ERROR'; message: string };

/**
 * Pure helper to calculate expected authoritative playback time at a given server timestamp.
 */
export function computeExpectedTimeSec(state: RoomState, serverNowMs: number): number {
  if (!state.media) return 0;
  if (state.status !== 'PLAYING') {
    return clampTime(state.anchorTimeSec, state.media.durationSec);
  }
  const effectiveStartMs =
    state.startAtServerMs !== null ? state.startAtServerMs : state.updatedAtServerMs;
  const elapsedSec = Math.max(0, (serverNowMs - effectiveStartMs) / 1000);
  return clampTime(state.anchorTimeSec + elapsedSec * state.playbackRate, state.media.durationSec);
}

export function clampTime(t: number, durationSec: number): number {
  if (!Number.isFinite(t) || t < 0) return 0;
  if (durationSec > 0 && t > durationSec) return durationSec;
  return t;
}
