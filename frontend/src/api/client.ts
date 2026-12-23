import type {
  QualityOption,
  QualityPreset,
  RoomMediaInfo,
  SeriesPreferences,
  WatchProgressRecord,
} from '../../../shared/protocol';

export interface AppStatus {
  configured: boolean;
  authenticated: boolean;
  jellyfinUrl: string;
  jellyfinUsername: string;
  jellyfinReachable: boolean;
  jellyfinVersion: string;
  hasPasscode: boolean;
  qualities: QualityOption[];
  serverTsMs: number;
}

export interface LibrarySummary {
  id: string;
  name: string;
  collectionType: string;
  locations: string[];
}

export interface MediaCard {
  id: string;
  name: string;
  type: string;
  year?: number;
  overview?: string;
  durationSec: number;
  posterUrl?: string;
  backdropUrl?: string;
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  communityRating?: number;
  videoSummary?: string;
  episodeCount?: number;
  folderPath?: string;
}

export interface StreamSessionResponse {
  streamUrl: string;
  playSessionId: string;
  deviceId: string;
  codec: 'hevc' | 'h264';
  container: 'mp4' | 'ts';
  subtitleUrl: string | null;
  burnInSubtitle: boolean;
  isDirectRemux?: boolean;
}

export interface FolderBrowseResponse {
  currentPath: string;
  parentPath: string | null;
  entries: Array<{ name: string; fullPath: string; hasChildren: boolean; videoCount: number }>;
}

export interface ScanStatusResponse {
  running: boolean;
  progressPercent: number;
  lastRunUtc?: string;
}

export interface EncodingSummary {
  hardwareAccelerationType: string;
  enableVppTonemapping: boolean;
  enableOpenClTonemapping: boolean;
  enableLowPowerH264: boolean;
  enableLowPowerHevc: boolean;
  enableFallbackFont: boolean;
  fallbackFontPath: string;
  decodingCodecs: string[];
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`./api/${path.replace(/^\/+/, '')}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `请求失败 (${res.status})`);
  }
  return data as T;
}

export const api = {
  getStatus: () => apiFetch<AppStatus>('status'),

  loginJellyfin: (payload: { username: string; password: string; jellyfinUrl?: string }) =>
    apiFetch<{ ok: boolean; userId: string; username: string; apiKeyCreated: boolean }>('setup/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  connectApiKey: (payload: { apiKey: string; jellyfinUrl?: string }) =>
    apiFetch<{ ok: boolean; userId: string; username: string }>('setup/apikey', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  setPasscode: (passcode: string) =>
    apiFetch<{ ok: boolean }>('setup/passcode', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    }),

  verifyPasscode: (passcode: string) =>
    apiFetch<{ ok: boolean }>('auth/login', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    }),

  logout: () => apiFetch<{ ok: boolean }>('auth/logout', { method: 'POST' }),

  getLibraries: () => apiFetch<{ libraries: LibrarySummary[] }>('jf/libraries'),

  getItems: (params: {
    parentId?: string;
    search?: string;
    types?: string;
    limit?: number;
    view?: 'grouped' | 'folders';
  }) => {
    const qs = new URLSearchParams();
    if (params.parentId) qs.set('parentId', params.parentId);
    if (params.search) qs.set('search', params.search);
    if (params.types) qs.set('types', params.types);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.view) qs.set('view', params.view);
    return apiFetch<{ items: MediaCard[]; totalCount: number }>(`jf/items?${qs.toString()}`);
  },

  getSeriesEpisodes: (seriesId: string) =>
    apiFetch<{
      seasons: Array<{ id: string; name: string; indexNumber: number }>;
      episodes: MediaCard[];
    }>(`jf/series/${encodeURIComponent(seriesId)}/episodes`),

  getFolderSeriesEpisodes: (folderId: string) =>
    apiFetch<{
      seasons: Array<{ id: string; name: string; indexNumber: number }>;
      episodes: MediaCard[];
    }>(`jf/folder-series/${encodeURIComponent(folderId)}/episodes`),

  getMediaInfo: (itemId: string) =>
    apiFetch<{ media: RoomMediaInfo }>(`jf/items/${encodeURIComponent(itemId)}/media-info`),

  createStreamSession: (payload: {
    roomId: string;
    clientId: string;
    itemId: string;
    mediaSourceId: string;
    quality: QualityPreset;
    supportsHevc: boolean;
    audioStreamIndex?: number;
    subtitleStreamIndex?: number | null;
    subtitleIsText?: boolean;
    sourceVideoCodec?: string;
    sourceBitrate?: number;
    sourceAudioCodec?: string;
    sourceAudioChannels?: number;
  }) =>
    apiFetch<StreamSessionResponse>('jf/stream-session', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  stopSession: (deviceId: string, playSessionId: string, roomId?: string, clientId?: string) =>
    apiFetch<{ ok: boolean }>('jf/stop-session', {
      method: 'POST',
      body: JSON.stringify({ deviceId, playSessionId, roomId, clientId }),
    }),

  browseFolders: (path?: string) => {
    const qs = path ? `?path=${encodeURIComponent(path)}` : '';
    return apiFetch<FolderBrowseResponse>(`settings/folders${qs}`);
  },

  addLibraryPath: (libraryName: string, folderPath: string, collectionType = 'mixed') =>
    apiFetch<{ ok: boolean }>('settings/library-paths', {
      method: 'POST',
      body: JSON.stringify({ libraryName, folderPath, collectionType }),
    }),

  removeLibraryPath: (libraryName: string, folderPath: string) =>
    apiFetch<{ ok: boolean }>('settings/library-paths', {
      method: 'DELETE',
      body: JSON.stringify({ libraryName, folderPath }),
    }),

  refreshLibrary: () =>
    apiFetch<{ ok: boolean }>('settings/library-refresh', { method: 'POST' }),

  getScanStatus: () => apiFetch<ScanStatusResponse>('settings/scan-status'),

  getEncoding: () => apiFetch<EncodingSummary>('settings/encoding'),

  applyN6005Preset: () =>
    apiFetch<{ ok: boolean; encoding: EncodingSummary }>('settings/encoding/apply-n6005', {
      method: 'POST',
    }),

  getRooms: () =>
    apiFetch<{ rooms: Array<{ roomId: string; participantCount: number; mediaTitle?: string; status: string }> }>('rooms'),

  getHistory: () =>
    apiFetch<{ items: WatchProgressRecord[]; map: Record<string, WatchProgressRecord> }>('history'),

  deleteHistory: (itemId: string) =>
    apiFetch<{ ok: boolean }>(`history/${encodeURIComponent(itemId)}`, { method: 'DELETE' }),

  getSeriesPref: (seriesKey: string) =>
    apiFetch<{ pref: SeriesPreferences | null }>(
      `series-prefs?seriesKey=${encodeURIComponent(seriesKey)}`,
    ),

  saveSeriesPref: (
    seriesKey: string,
    patch: Partial<Omit<SeriesPreferences, 'seriesKey' | 'updatedAtMs'>>,
  ) =>
    apiFetch<{ ok: boolean; pref: SeriesPreferences }>('series-prefs', {
      method: 'PUT',
      body: JSON.stringify({ seriesKey, ...patch }),
    }),
};

export function isLanHost(hostname = window.location.hostname): boolean {
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.local')) {
    return true;
  }
  if (/^192\.168\.\d+\.\d+$/.test(hostname)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(hostname)) return true;
  return false;
}

export function getDefaultQuality(): QualityPreset {
  const saved = localStorage.getItem('pc_quality') as QualityPreset | null;
  if (saved) return saved;
  return isLanHost() ? 'remux' : '4k-15m';
}

export function getOrCreateClientId(): string {
  let id = localStorage.getItem('pc_client_id');
  if (!id) {
    id = `c_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
    localStorage.setItem('pc_client_id', id);
  }
  return id;
}
