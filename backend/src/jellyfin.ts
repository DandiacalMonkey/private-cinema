import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ConfigStore } from './config.js';
import {
  QUALITY_OPTIONS,
  type MediaTrackInfo,
  type QualityPreset,
  type RoomMediaInfo,
} from '../../shared/protocol.js';

export interface JellyfinLibrary {
  id: string;
  name: string;
  collectionType: string;
  locations: string[];
}

export interface LibraryCardItem {
  id: string;
  name: string;
  type: 'Movie' | 'Series' | 'Episode' | 'Video' | 'Folder' | 'FolderSeries' | string;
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
  childIds?: string[];
}

export interface StreamSessionSpec {
  streamUrl: string;
  playSessionId: string;
  deviceId: string;
  codec: 'hevc' | 'h264';
  container: 'mp4' | 'ts';
  subtitleUrl: string | null;
  burnInSubtitle: boolean;
  isDirectRemux: boolean;
  profileKey: string;
}

export interface FolderEntry {
  name: string;
  fullPath: string;
  hasChildren: boolean;
  videoCount: number;
}

const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mkv',
  '.avi',
  '.mov',
  '.ts',
  '.m2ts',
  '.webm',
  '.flv',
  '.wmv',
  '.m4v',
  '.rmvb',
  '.mpg',
  '.mpeg',
]);

const NATURAL_COLLATOR = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

/**
 * Cleans common Chinese/PT torrent release tags from a folder name for display as a TV show title.
 */
export function cleanFolderTitle(folderName: string): string {
  const cleaned = folderName
    .replace(/^(?:【[^】]+】|\[[^\]]+\])\s*/g, '')
    .replace(/(?:【[^】]+】|\[[^\]]+\])/g, ' ')
    .replace(/\.(19\d\d|20\d\d)\.(1080p|2160p|4K|HD1080P|WEB-DL|BluRay|REMUX|x264|x265|H265|HEVC|AAC|DDP).*$/i, '')
    .replace(/\.(1080p|2160p|4K|HD1080P|WEB-DL|BluRay|REMUX|x264|x265|H265|HEVC|AAC|DDP).*$/i, '')
    .replace(/\.(EP\d+-\d+|E\d+-E?\d+).*$/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || folderName;
}

/**
 * Groups flattened Jellyfin Movie/Video items that live in the same subfolder (>= 2 items)
 * into a single FolderSeries card with natural numeric episode sorting, while keeping real
 * Jellyfin Series and single-file Movie items untouched.
 */
export function groupFlattenedShowItems(
  rawItems: Array<{ card: LibraryCardItem; filePath?: string }>,
): { items: LibraryCardItem[]; folderEpisodeMap: Map<string, LibraryCardItem[]> } {
  const folderBuckets = new Map<string, Array<{ card: LibraryCardItem; filePath: string }>>();
  const passthrough: LibraryCardItem[] = [];

  for (const entry of rawItems) {
    const { card, filePath } = entry;
    // Keep real Series & Folder items as-is
    if (card.type === 'Series' || card.type === 'Folder' || card.type === 'CollectionFolder' || !filePath) {
      passthrough.push(card);
      continue;
    }
    const dir = path.posix.dirname(filePath.replace(/\\/g, '/'));
    // Don't collapse files sitting directly inside /media/<mountRoot> into one giant bucket
    const depth = dir.split('/').filter(Boolean).length;
    if (depth < 3) {
      passthrough.push(card);
      continue;
    }
    const list = folderBuckets.get(dir) || [];
    list.push({ card, filePath });
    folderBuckets.set(dir, list);
  }

  const result: LibraryCardItem[] = [...passthrough];
  const folderEpisodeMap = new Map<string, LibraryCardItem[]>();

  for (const [dir, entries] of folderBuckets.entries()) {
    if (entries.length === 1) {
      result.push(entries[0].card);
      continue;
    }

    // Sort episodes naturally by filename (01 < 02 < 10, 第1集 < 第2集 < 第10集)
    entries.sort((a, b) =>
      NATURAL_COLLATOR.compare(path.posix.basename(a.filePath), path.posix.basename(b.filePath)),
    );

    const folderBaseName = path.posix.basename(dir);
    const title = cleanFolderTitle(folderBaseName);
    const episodes = entries.map((e, idx) => ({
      ...e.card,
      seriesName: title,
      seasonNumber: e.card.seasonNumber ?? 1,
      episodeNumber: e.card.episodeNumber ?? idx + 1,
    }));

    const folderId = `folder:${Buffer.from(dir, 'utf-8').toString('base64url')}`;
    folderEpisodeMap.set(folderId, episodes);

    const firstWithPoster = episodes.find((e) => e.posterUrl) || episodes[0];
    result.push({
      id: folderId,
      name: title,
      type: 'FolderSeries',
      year: firstWithPoster.year,
      overview: firstWithPoster.overview,
      durationSec: 0,
      posterUrl: firstWithPoster.posterUrl,
      backdropUrl: firstWithPoster.backdropUrl,
      videoSummary: firstWithPoster.videoSummary,
      episodeCount: episodes.length,
      folderPath: dir,
    });
  }

  return { items: result, folderEpisodeMap };
}

const IMAGE_SUBTITLE_CODECS = new Set([
  'pgssub',
  'hdmv_pgs_subtitle',
  'dvdsub',
  'dvd_subtitle',
  'dvbsub',
  'dvb_subtitle',
  'xsub',
  'vobsub',
]);

const TICKS_PER_SECOND = 10_000_000;

export class JellyfinClient {
  private readonly mediaRoot: string;

  constructor(private readonly store: ConfigStore, mediaRoot?: string) {
    this.mediaRoot = path.resolve(mediaRoot || process.env.MEDIA_ROOT || '/media');
  }

  private authHeaders(token?: string): Record<string, string> {
    const cfg = this.store.get();
    const apiKey = token ?? cfg.jellyfinApiKey;
    const authValue = `MediaBrowser Client="PrivateCinema", Device="NAS-Server", DeviceId="private-cinema-server", Version="1.0.0"${
      apiKey ? `, Token="${apiKey}"` : ''
    }`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: authValue,
      'X-Emby-Authorization': authValue,
    };
    if (apiKey) {
      headers['X-Emby-Token'] = apiKey;
    }
    return headers;
  }

  private async requestJson<T>(
    endpoint: string,
    init: RequestInit = {},
    tokenOverride?: string,
  ): Promise<T> {
    const cfg = this.store.get();
    if (!cfg.jellyfinUrl) {
      throw new Error('Jellyfin URL is not configured');
    }
    const url = `${cfg.jellyfinUrl}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
    const res = await fetch(url, {
      ...init,
      headers: {
        ...this.authHeaders(tokenOverride),
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Jellyfin HTTP ${res.status} on ${endpoint}: ${txt.slice(0, 200)}`);
    }
    if (res.status === 204) {
      return undefined as T;
    }
    const text = await res.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  async getPublicInfo(): Promise<{ ServerName?: string; Version?: string; StartupWizardCompleted?: boolean }> {
    return this.requestJson('/System/Info/Public');
  }

  async loginWithPassword(
    username: string,
    password: string,
    jellyfinUrl?: string,
  ): Promise<{ userId: string; username: string; apiKeyCreated: boolean }> {
    if (jellyfinUrl) {
      this.store.update({ jellyfinUrl });
    }
    const authResp = await this.requestJson<{
      AccessToken: string;
      User: { Id: string; Name: string };
    }>(
      '/Users/AuthenticateByName',
      {
        method: 'POST',
        body: JSON.stringify({ Username: username, Pw: password }),
      },
      '',
    );

    const userId = authResp.User.Id;
    const resolvedName = authResp.User.Name || username;
    let finalToken = authResp.AccessToken;
    let apiKeyCreated = false;

    // Try creating a dedicated non-expiring API Key for PrivateCinema
    try {
      const appName = 'PrivateCinema';
      await this.requestJson(
        `/Auth/Keys?app=${encodeURIComponent(appName)}`,
        { method: 'POST' },
        authResp.AccessToken,
      );
      const keysResp = await this.requestJson<{
        Items: Array<{ AccessToken: string; AppName: string; DateCreated?: string }>;
      }>('/Auth/Keys', { method: 'GET' }, authResp.AccessToken);
      const matching = (keysResp.Items || []).filter((k) => k.AppName === appName);
      if (matching.length > 0) {
        finalToken = matching[matching.length - 1].AccessToken;
        apiKeyCreated = true;
      }
    } catch {
      // Non-admin user or older endpoint; AccessToken still works cleanly
    }

    this.store.update({
      jellyfinApiKey: finalToken,
      jellyfinUserId: userId,
      jellyfinUsername: resolvedName,
    });

    return { userId, username: resolvedName, apiKeyCreated };
  }

  async connectWithApiKey(
    apiKey: string,
    jellyfinUrl?: string,
  ): Promise<{ userId: string; username: string }> {
    if (jellyfinUrl) {
      this.store.update({ jellyfinUrl });
    }
    const users = await this.requestJson<Array<{ Id: string; Name: string; Policy?: { IsAdministrator?: boolean } }>>(
      '/Users',
      { method: 'GET' },
      apiKey,
    );
    if (!users || users.length === 0) {
      throw new Error('无法通过该 API 密钥获取 Jellyfin 用户列表');
    }
    const preferred = users.find((u) => u.Policy?.IsAdministrator) || users[0];
    this.store.update({
      jellyfinApiKey: apiKey,
      jellyfinUserId: preferred.Id,
      jellyfinUsername: preferred.Name,
    });
    return { userId: preferred.Id, username: preferred.Name };
  }

  async getLibraries(): Promise<JellyfinLibrary[]> {
    const cfg = this.store.get();
    const views = await this.requestJson<{
      Items: Array<{ Id: string; Name: string; CollectionType?: string }>;
    }>(`/Users/${cfg.jellyfinUserId}/Views`);

    let virtualFolders: Array<{ Name: string; ItemId?: string; Locations?: string[] }> = [];
    try {
      virtualFolders = await this.requestJson<
        Array<{ Name: string; ItemId?: string; Locations?: string[] }>
      >('/Library/VirtualFolders');
    } catch {
      virtualFolders = [];
    }

    return (views.Items || []).map((v) => {
      const vf = virtualFolders.find((f) => f.ItemId === v.Id || f.Name === v.Name);
      return {
        id: v.Id,
        name: v.Name,
        collectionType: v.CollectionType || 'mixed',
        locations: vf?.Locations || [],
      };
    });
  }

  private mapCard(item: Record<string, any>): LibraryCardItem {
    const ticks = Number(item.RunTimeTicks || 0);
    const hasPrimary = Boolean(item.ImageTags?.Primary);
    const hasBackdrop = Array.isArray(item.BackdropImageTags) && item.BackdropImageTags.length > 0;
    const videoStream = Array.isArray(item.MediaStreams)
      ? item.MediaStreams.find((s: any) => s.Type === 'Video')
      : undefined;
    const videoSummary = videoStream
      ? [
          videoStream.Height ? `${videoStream.Height}p` : '',
          videoStream.Codec ? String(videoStream.Codec).toUpperCase() : '',
          videoStream.VideoRange && videoStream.VideoRange !== 'SDR' ? videoStream.VideoRange : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : undefined;

    return {
      id: item.Id,
      name: item.Name,
      type: item.Type,
      year: item.ProductionYear,
      overview: item.Overview,
      durationSec: ticks > 0 ? Math.round(ticks / TICKS_PER_SECOND) : 0,
      posterUrl: hasPrimary
        ? `./api/jf/raw/Items/${item.Id}/Images/Primary?maxWidth=420&quality=88`
        : undefined,
      backdropUrl: hasBackdrop
        ? `./api/jf/raw/Items/${item.Id}/Images/Backdrop?maxWidth=1280&quality=80`
        : undefined,
      seriesName: item.SeriesName,
      seasonNumber: item.ParentIndexNumber,
      episodeNumber: item.IndexNumber,
      communityRating: item.CommunityRating,
      videoSummary,
    };
  }

  private folderEpisodeCache = new Map<string, LibraryCardItem[]>();

  async getItems(params: {
    parentId?: string;
    searchTerm?: string;
    limit?: number;
    startIndex?: number;
    includeTypes?: string;
    viewMode?: 'grouped' | 'folders';
  }): Promise<{ items: LibraryCardItem[]; totalCount: number }> {
    const cfg = this.store.get();

    // True non-recursive folder browsing mode (never flattens subfolders!)
    if (params.viewMode === 'folders' && !params.searchTerm) {
      const qs = new URLSearchParams({
        Recursive: 'false',
        Fields: 'Overview,MediaStreams,ProductionYear,CommunityRating,Path,ChildCount',
        SortBy: 'IsFolder,SortName',
        SortOrder: 'Ascending',
        Limit: String(params.limit ?? 200),
        StartIndex: String(params.startIndex ?? 0),
      });
      if (params.parentId) qs.set('ParentId', params.parentId);

      const data = await this.requestJson<{ Items: any[]; TotalRecordCount: number }>(
        `/Users/${cfg.jellyfinUserId}/Items?${qs.toString()}`,
      );
      const mapped = (data.Items || [])
        .map((it) => {
          const card = this.mapCard(it);
          if (it.IsFolder && card.type !== 'Series') {
            card.type = 'Folder';
            card.episodeCount = typeof it.ChildCount === 'number' ? it.ChildCount : undefined;
          }
          return card;
        })
        .sort((a, b) => {
          const aFolder = a.type === 'Folder' || a.type === 'Series' ? 0 : 1;
          const bFolder = b.type === 'Folder' || b.type === 'Series' ? 0 : 1;
          if (aFolder !== bFolder) return aFolder - bFolder;
          return NATURAL_COLLATOR.compare(a.name, b.name);
        });
      return { items: mapped, totalCount: data.TotalRecordCount || mapped.length };
    }

    // Grouped poster wall mode: combine Recursive=true with direct non-recursive library traversal
    // (works around Jellyfin 10.10.x quirk where Mixed libraries pointing at a single show folder
    // return 0 items on Recursive=true while returning all episodes on Recursive=false!)
    const fields = 'Overview,MediaStreams,ProductionYear,CommunityRating,DateCreated,Path';
    const qs = new URLSearchParams({
      Recursive: 'true',
      Fields: fields,
      SortBy: params.searchTerm ? 'SortName' : 'DateCreated,SortName',
      SortOrder: params.searchTerm ? 'Ascending' : 'Descending',
      IncludeItemTypes: params.includeTypes || 'Movie,Series,Video',
      Limit: String(params.limit ?? 500),
      StartIndex: String(params.startIndex ?? 0),
    });
    if (params.parentId) qs.set('ParentId', params.parentId);
    if (params.searchTerm) qs.set('SearchTerm', params.searchTerm);

    const recData = await this.requestJson<{ Items: any[]; TotalRecordCount: number }>(
      `/Users/${cfg.jellyfinUserId}/Items?${qs.toString()}`,
    );

    const mergedById = new Map<string, any>();
    for (const it of recData.Items || []) {
      mergedById.set(it.Id, it);
    }

    // Collect direct items from library views (and 1 level of nested Folders) to catch items missed by Recursive=true
    const rootIds: string[] = [];
    if (params.parentId) {
      rootIds.push(params.parentId);
    } else {
      const libs = await this.getLibraries().catch(() => []);
      for (const lib of libs) rootIds.push(lib.id);
    }

    const searchLower = (params.searchTerm || '').trim().toLowerCase();
    const visitNonRecursive = async (folderId: string, depth: number) => {
      if (depth > 2) return;
      const nrQs = new URLSearchParams({
        ParentId: folderId,
        Recursive: 'false',
        Fields: fields,
        Limit: '500',
      });
      const nrData = await this.requestJson<{ Items: any[] }>(
        `/Users/${cfg.jellyfinUserId}/Items?${nrQs.toString()}`,
      ).catch(() => ({ Items: [] }));

      for (const it of nrData.Items || []) {
        if (it.Type === 'Folder' || it.Type === 'CollectionFolder') {
          await visitNonRecursive(it.Id, depth + 1);
          continue;
        }
        if (it.Type === 'Movie' || it.Type === 'Series' || it.Type === 'Video' || it.Type === 'Episode') {
          if (searchLower) {
            const hay = `${it.Name || ''} ${it.SeriesName || ''} ${it.Path || ''}`.toLowerCase();
            if (!hay.includes(searchLower)) continue;
          }
          if (!mergedById.has(it.Id)) {
            mergedById.set(it.Id, it);
          }
        }
      }
    };

    for (const rid of rootIds) {
      await visitNonRecursive(rid, 0);
    }

    const rawEntries = Array.from(mergedById.values()).map((it) => ({
      card: this.mapCard(it),
      filePath: typeof it.Path === 'string' ? it.Path : undefined,
    }));

    const { items, folderEpisodeMap } = groupFlattenedShowItems(rawEntries);
    for (const [k, v] of folderEpisodeMap.entries()) {
      this.folderEpisodeCache.set(k, v);
    }

    return {
      items,
      totalCount: items.length,
    };
  }

  getFolderSeriesEpisodes(folderId: string): LibraryCardItem[] {
    return this.folderEpisodeCache.get(folderId) || [];
  }

  async getSeriesEpisodes(seriesId: string): Promise<{
    seasons: Array<{ id: string; name: string; indexNumber: number }>;
    episodes: LibraryCardItem[];
  }> {
    const cfg = this.store.get();
    const [seasonsResp, epsResp] = await Promise.all([
      this.requestJson<{ Items: any[] }>(
        `/Shows/${seriesId}/Seasons?UserId=${cfg.jellyfinUserId}`,
      ),
      this.requestJson<{ Items: any[] }>(
        `/Shows/${seriesId}/Episodes?UserId=${cfg.jellyfinUserId}&Fields=Overview,MediaStreams`,
      ),
    ]);
    return {
      seasons: (seasonsResp.Items || []).map((s) => ({
        id: s.Id,
        name: s.Name,
        indexNumber: s.IndexNumber ?? 0,
      })),
      episodes: (epsResp.Items || []).map((e) => this.mapCard(e)),
    };
  }

  async getRoomMediaInfo(itemId: string): Promise<RoomMediaInfo> {
    const cfg = this.store.get();
    const [item, playback] = await Promise.all([
      this.requestJson<any>(`/Users/${cfg.jellyfinUserId}/Items/${itemId}`),
      this.requestJson<any>(`/Items/${itemId}/PlaybackInfo?UserId=${cfg.jellyfinUserId}`, {
        method: 'POST',
        body: JSON.stringify({
          UserId: cfg.jellyfinUserId,
          MaxStreamingBitrate: 120_000_000,
          AutoOpenLiveStream: false,
        }),
      }),
    ]);

    const source = playback?.MediaSources?.[0] || item?.MediaSources?.[0];
    if (!source) {
      throw new Error('未找到该影片的可播放媒体源');
    }

    const streams: any[] = source.MediaStreams || [];
    const videoStream = streams.find((s) => s.Type === 'Video');
    const audioTracks: MediaTrackInfo[] = streams
      .filter((s) => s.Type === 'Audio')
      .map((s) => ({
        index: s.Index,
        type: 'Audio',
        codec: s.Codec || 'unknown',
        language: s.Language,
        displayTitle:
          s.DisplayTitle ||
          [s.Language || '未知语言', String(s.Codec || '').toUpperCase(), s.ChannelLayout || '']
            .filter(Boolean)
            .join(' · '),
        isDefault: Boolean(s.IsDefault),
        channels: s.Channels,
      }));

    const subtitleTracks: MediaTrackInfo[] = streams
      .filter((s) => s.Type === 'Subtitle')
      .map((s) => {
        const codecLower = String(s.Codec || '').toLowerCase();
        const isText = Boolean(s.IsTextSubtitleStream) && !IMAGE_SUBTITLE_CODECS.has(codecLower);
        return {
          index: s.Index,
          type: 'Subtitle',
          codec: codecLower || 'unknown',
          language: s.Language,
          displayTitle:
            s.DisplayTitle ||
            [s.Language || '未知字幕', codecLower.toUpperCase()].filter(Boolean).join(' · '),
          isDefault: Boolean(s.IsDefault),
          isTextSubtitle: isText,
        };
      });

    const ticks = Number(source.RunTimeTicks || item.RunTimeTicks || 0);
    const seasonEpisode =
      item.Type === 'Episode' && item.ParentIndexNumber != null && item.IndexNumber != null
        ? `S${String(item.ParentIndexNumber).padStart(2, '0')}E${String(item.IndexNumber).padStart(2, '0')}`
        : undefined;

    const videoSummary = videoStream
      ? [
          videoStream.Height ? `${videoStream.Height}p` : '',
          videoStream.Codec ? String(videoStream.Codec).toUpperCase() : '',
          videoStream.VideoRange && videoStream.VideoRange !== 'SDR' ? videoStream.VideoRange : '',
          source.Bitrate ? `${(source.Bitrate / 1_000_000).toFixed(1)} Mbps` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : undefined;

    return {
      itemId: item.Id,
      mediaSourceId: source.Id,
      title: item.Name,
      seriesName: item.SeriesName,
      seasonEpisode,
      durationSec: ticks > 0 ? ticks / TICKS_PER_SECOND : 0,
      posterUrl: item.ImageTags?.Primary
        ? `./api/jf/raw/Items/${item.Id}/Images/Primary?maxWidth=420&quality=88`
        : item.SeriesPrimaryImageTag && item.SeriesId
          ? `./api/jf/raw/Items/${item.SeriesId}/Images/Primary?maxWidth=420&quality=88`
          : undefined,
      audioTracks,
      subtitleTracks,
      videoSummary,
      videoCodec: videoStream?.Codec ? String(videoStream.Codec).toLowerCase() : undefined,
      videoBitrate: Number(source.Bitrate || videoStream?.BitRate || 0) || undefined,
      videoFps: Number(videoStream?.RealFrameRate || videoStream?.AverageFrameRate || 0) || undefined,
    };
  }

  buildHlsStreamSpec(params: {
    itemId: string;
    mediaSourceId: string;
    clientId: string;
    quality: QualityPreset;
    supportsHevc: boolean;
    audioStreamIndex?: number;
    subtitleStreamIndex?: number | null;
    subtitleIsText?: boolean;
    sourceVideoCodec?: string;
    sourceBitrate?: number;
    sourceAudioCodec?: string;
    sourceAudioChannels?: number;
    reuseSession?: { deviceId: string; playSessionId: string };
  }): StreamSessionSpec {
    const preset = QUALITY_OPTIONS.find((q) => q.id === params.quality) || QUALITY_OPTIONS[2];
    const playSessionId = params.reuseSession?.playSessionId || crypto.randomBytes(12).toString('hex');
    const deviceId =
      params.reuseSession?.deviceId ||
      `private-cinema-${params.clientId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

    // iPad/Safari & modern Android MSE support HEVC in fMP4 HLS; fallback H.264 uses TS
    const useHevc = params.supportsHevc;
    const codec: 'hevc' | 'h264' = useHevc ? 'hevc' : 'h264';
    const container: 'mp4' | 'ts' = useHevc ? 'mp4' : 'ts';

    const hasSub = params.subtitleStreamIndex !== undefined && params.subtitleStreamIndex !== null && params.subtitleStreamIndex >= 0;
    const burnInSubtitle = hasSub && !params.subtitleIsText;

    // Bitrate-First Smart Remux:
    // If source file bitrate ALREADY fits under the selected tier's bitrate ceiling (e.g. 3.74M <= 8M on 1080p-8m!)
    // AND the client supports its video codec, NEVER burn 100% GPU to downscale a smaller file into a bigger stream!
    const srcCodec = (params.sourceVideoCodec || '').toLowerCase();
    const clientSupportsSourceVideo =
      srcCodec === 'h264' || (useHevc && (srcCodec === 'hevc' || srcCodec === 'h265'));
    const sourceFitsBitrate = Boolean(
      params.sourceBitrate && params.sourceBitrate > 0 && params.sourceBitrate <= preset.maxBitrate,
    );
    const canCopyVideo =
      !burnInSubtitle && (preset.allowVideoCopy || (clientSupportsSourceVideo && sourceFitsBitrate));

    const srcAudio = (params.sourceAudioCodec || '').toLowerCase();
    const canCopyAudio =
      srcAudio === 'aac' && (params.sourceAudioChannels === undefined || params.sourceAudioChannels <= 2);

    const qs = new URLSearchParams({
      MediaSourceId: params.mediaSourceId,
      DeviceId: deviceId,
      PlaySessionId: playSessionId,
      VideoCodec: useHevc ? 'hevc,h264' : 'h264',
      AudioCodec: 'aac',
      TranscodingMaxAudioChannels: '2',
      SegmentContainer: container,
      MinSegments: '2',
      BreakOnNonKeyFrames: 'true',
      MaxStreamingBitrate: String(preset.maxBitrate),
      VideoBitrate: String(Math.max(1_000_000, preset.maxBitrate - 384_000)),
      AudioBitrate: '320000',
      AllowVideoStreamCopy: String(canCopyVideo),
      AllowAudioStreamCopy: String(canCopyAudio),
      RequireAvc: String(!useHevc),
    });

    // Only cap resolution when genuinely transcoding (otherwise Jellyfin ignores AllowVideoStreamCopy=true!)
    if (!canCopyVideo && preset.maxWidth && preset.maxHeight) {
      qs.set('MaxWidth', String(preset.maxWidth));
      qs.set('MaxHeight', String(preset.maxHeight));
    }
    // Keep N6005 QSV + OpenCL HDR transcoding comfortably faster than realtime on 60fps sources
    if (!canCopyVideo && preset.maxHeight && preset.maxHeight <= 1080) {
      qs.set('MaxFramerate', '30');
    }
    if (params.audioStreamIndex !== undefined && params.audioStreamIndex >= 0) {
      qs.set('AudioStreamIndex', String(params.audioStreamIndex));
    }
    if (burnInSubtitle && params.subtitleStreamIndex !== null && params.subtitleStreamIndex !== undefined) {
      qs.set('SubtitleStreamIndex', String(params.subtitleStreamIndex));
      qs.set('SubtitleMethod', 'Encode');
    } else {
      qs.set('SubtitleMethod', 'External');
    }

    const subtitleUrl =
      hasSub && params.subtitleIsText && params.subtitleStreamIndex !== null && params.subtitleStreamIndex !== undefined
        ? `./api/jf/raw/Videos/${params.itemId}/${params.mediaSourceId}/Subtitles/${params.subtitleStreamIndex}/0/Stream.vtt`
        : null;

    const profileKey = [
      params.itemId,
      params.mediaSourceId,
      canCopyVideo ? 'remux' : preset.id,
      codec,
      params.audioStreamIndex ?? -1,
      burnInSubtitle ? params.subtitleStreamIndex : -1,
    ].join('|');

    return {
      streamUrl: `./api/jf/raw/Videos/${params.itemId}/master.m3u8?${qs.toString()}`,
      playSessionId,
      deviceId,
      codec,
      container,
      subtitleUrl,
      burnInSubtitle,
      isDirectRemux: canCopyVideo,
      profileKey,
    };
  }

  async stopEncoding(deviceId: string, playSessionId: string): Promise<void> {
    if (!this.store.isConfigured() || !deviceId || !playSessionId) return;
    const qs = new URLSearchParams({
      deviceId,
      playSessionId,
    });
    try {
      await this.requestJson(`/Videos/ActiveEncodings?${qs.toString()}`, { method: 'DELETE' });
    } catch {
      // Best-effort cleanup; session may already have ended
    }
  }

  /**
   * Read-only folder tree browser bounded strictly within MEDIA_ROOT.
   */
  listMediaFolders(targetPath?: string): { currentPath: string; parentPath: string | null; entries: FolderEntry[] } {
    const resolved = targetPath ? path.resolve(targetPath) : this.mediaRoot;
    if (resolved !== this.mediaRoot && !resolved.startsWith(`${this.mediaRoot}${path.sep}`)) {
      throw new Error('仅允许浏览已授权的只读媒体根目录 (/media)');
    }
    if (!fs.existsSync(resolved)) {
      return { currentPath: this.mediaRoot, parentPath: null, entries: [] };
    }

    const ALPINE_DEFAULT_MEDIA = new Set(['cdrom', 'floppy', 'usb']);
    const dirents = fs.readdirSync(resolved, { withFileTypes: true });
    const entries: FolderEntry[] = [];
    for (const d of dirents) {
      if (!d.isDirectory()) continue;
      if (d.name.startsWith('.') || d.name === '#recycle') continue;
      if (resolved === this.mediaRoot && ALPINE_DEFAULT_MEDIA.has(d.name)) continue;
      const fullPath = path.join(resolved, d.name);
      let hasChildren = false;
      let videoCount = 0;
      try {
        const sub = fs.readdirSync(fullPath, { withFileTypes: true });
        for (const s of sub) {
          if (s.name.startsWith('.') || s.name === '#recycle') continue;
          if (s.isDirectory()) {
            hasChildren = true;
          } else if (s.isFile()) {
            const ext = path.extname(s.name).toLowerCase();
            if (VIDEO_EXTENSIONS.has(ext)) videoCount += 1;
          }
        }
      } catch {
        hasChildren = false;
      }
      entries.push({ name: d.name, fullPath, hasChildren, videoCount });
    }
    entries.sort((a, b) => NATURAL_COLLATOR.compare(a.name, b.name));

    const parentPath =
      resolved === this.mediaRoot ? null : path.dirname(resolved);
    return { currentPath: resolved, parentPath, entries };
  }

  async addLibraryPath(libraryName: string, folderPath: string, collectionType = 'mixed'): Promise<void> {
    const resolved = path.resolve(folderPath);
    if (resolved !== this.mediaRoot && !resolved.startsWith(`${this.mediaRoot}${path.sep}`)) {
      throw new Error('路径超出允许的只读媒体根目录');
    }
    const libs = await this.getLibraries();
    const exists = libs.find((l) => l.name === libraryName);
    if (!exists) {
      const qs = new URLSearchParams({
        name: libraryName,
        refreshLibrary: 'true',
      });
      // Jellyfin 10.10.x: omitting collectionType creates Mixed Movies & Shows (works for ANY folder depth & naming!)
      if (collectionType && collectionType !== 'mixed') {
        qs.set('collectionType', collectionType);
      }
      await this.requestJson(`/Library/VirtualFolders?${qs.toString()}`, {
        method: 'POST',
        body: JSON.stringify({
          LibraryOptions: {
            PathInfos: [{ Path: resolved }],
          },
        }),
      });
      return;
    }

    // Jellyfin 10.10.x requires `?name=...&refreshLibrary=true` AND `PathInfo: { Path }` in body!
    const qs = new URLSearchParams({
      name: libraryName,
      refreshLibrary: 'true',
    });
    await this.requestJson(`/Library/VirtualFolders/Paths?${qs.toString()}`, {
      method: 'POST',
      body: JSON.stringify({
        Name: libraryName,
        Path: resolved,
        PathInfo: { Path: resolved },
      }),
    });
  }

  async getScanStatus(): Promise<{ running: boolean; progressPercent: number; lastRunUtc?: string }> {
    try {
      const tasks = await this.requestJson<
        Array<{
          Key?: string;
          Name?: string;
          State?: string;
          CurrentProgressPercentage?: number;
          LastExecutionResult?: { EndTimeUtc?: string };
        }>
      >('/ScheduledTasks');
      const scanTask = (tasks || []).find(
        (t) => t.Key === 'RefreshLibrary' || /scan media library/i.test(t.Name || ''),
      );
      if (!scanTask) return { running: false, progressPercent: 0 };
      return {
        running: scanTask.State === 'Running',
        progressPercent: Math.round(scanTask.CurrentProgressPercentage || 0),
        lastRunUtc: scanTask.LastExecutionResult?.EndTimeUtc,
      };
    } catch {
      return { running: false, progressPercent: 0 };
    }
  }

  async removeLibraryPath(libraryName: string, folderPath: string): Promise<void> {
    const qs = new URLSearchParams({
      name: libraryName,
      path: folderPath,
      refreshLibrary: 'true',
    });
    await this.requestJson(`/Library/VirtualFolders/Paths?${qs.toString()}`, {
      method: 'DELETE',
    });
  }

  async refreshLibrary(): Promise<void> {
    await this.requestJson('/Library/Refresh', { method: 'POST' });
  }

  async getEncodingSummary(): Promise<{
    hardwareAccelerationType: string;
    enableVppTonemapping: boolean;
    enableOpenClTonemapping: boolean;
    enableLowPowerH264: boolean;
    enableLowPowerHevc: boolean;
    enableFallbackFont: boolean;
    fallbackFontPath: string;
    decodingCodecs: string[];
  }> {
    const enc = await this.requestJson<any>('/System/Configuration/encoding');
    return {
      hardwareAccelerationType: enc.HardwareAccelerationType || 'none',
      enableVppTonemapping: Boolean(enc.EnableVppTonemapping),
      enableOpenClTonemapping: Boolean(enc.EnableTonemapping),
      enableLowPowerH264: Boolean(enc.EnableIntelLowPowerH264HwEncoder),
      enableLowPowerHevc: Boolean(enc.EnableIntelLowPowerHevcHwEncoder),
      enableFallbackFont: Boolean(enc.EnableFallbackFont),
      fallbackFontPath: enc.FallbackFontPath || '',
      decodingCodecs: Array.isArray(enc.HardwareDecodingCodecs) ? enc.HardwareDecodingCodecs : [],
    };
  }

  async applyN6005QsvPreset(): Promise<void> {
    const current = await this.requestJson<any>('/System/Configuration/encoding');
    const updated = {
      ...current,
      HardwareAccelerationType: 'qsv',
      QsvDevice: '/dev/dri/renderD128',
      VaapiDevice: '/dev/dri/renderD128',
      HardwareDecodingCodecs: ['h264', 'hevc', 'mpeg2video', 'vc1', 'vp8', 'vp9', 'hevc10bit', 'vp910bit'],
      EnableHardwareEncoding: true,
      EnableIntelLowPowerH264HwEncoder: true,
      EnableIntelLowPowerHevcHwEncoder: true,
      // Jasper Lake N6005: tonemap_vaapi (VPP) fails on HDR with "VAAPI driver doesn't support HDR";
      // OpenCL tone mapping (EnableTonemapping=true via ocl@va) works cleanly!
      EnableVppTonemapping: false,
      EnableTonemapping: true,
      TonemappingAlgorithm: 'bt2390',
      TonemappingMode: 'auto',
      EnableDecodingColorDepth10Hevc: true,
      EnableDecodingColorDepth10Vp9: true,
      AllowHevcEncoding: true,
      EnableFallbackFont: true,
      FallbackFontPath: '/usr/share/fonts/custom',
      EnableSegmentDeletion: true,
    };
    await this.requestJson('/System/Configuration/encoding', {
      method: 'POST',
      body: JSON.stringify(updated),
    });
  }
}
