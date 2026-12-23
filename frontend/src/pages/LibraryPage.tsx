import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  Clapperboard,
  Clock,
  Film,
  Folder,
  LayoutGrid,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Tv,
  Users,
  X,
} from 'lucide-react';
import type { RoomMediaInfo, RoomState, WatchProgressRecord } from '../../../shared/protocol';
import { api, type LibrarySummary, type MediaCard } from '../api/client';
import { formatTime } from '../player/PlayerEngine';

interface LibraryPageProps {
  roomState: RoomState | null;
  roomId: string;
  onStartMedia: (media: RoomMediaInfo, startTimeSec?: number, playlist?: MediaCard[]) => void;
  onResumeCurrentMovie: () => void;
  onOpenSettings: () => void;
  onLeaveRoom: () => void;
}

export function LibraryPage({
  roomState,
  roomId,
  onStartMedia,
  onResumeCurrentMovie,
  onOpenSettings,
  onLeaveRoom,
}: LibraryPageProps) {
  const [libraries, setLibraries] = useState<LibrarySummary[]>([]);
  const [selectedLibId, setSelectedLibId] = useState<string>('');
  const [viewMode, setViewMode] = useState<'grouped' | 'folders'>('grouped');
  const [folderStack, setFolderStack] = useState<Array<{ id: string; name: string }>>([]);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<MediaCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [error, setError] = useState('');

  // TV series / FolderSeries drawer state
  const [activeSeries, setActiveSeries] = useState<MediaCard | null>(null);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [episodes, setEpisodes] = useState<MediaCard[]>([]);

  // Shared watch history state
  const [recentHistory, setRecentHistory] = useState<WatchProgressRecord[]>([]);
  const [historyMap, setHistoryMap] = useState<Record<string, WatchProgressRecord>>({});

  const activeParentId =
    viewMode === 'folders' && folderStack.length > 0
      ? folderStack[folderStack.length - 1].id
      : selectedLibId;

  const loadHistory = async () => {
    try {
      const resp = await api.getHistory();
      setRecentHistory(resp.items || []);
      setHistoryMap(resp.map || {});
    } catch {
      // Non-fatal
    }
  };

  const loadLibraries = async () => {
    try {
      const resp = await api.getLibraries();
      setLibraries(resp.libraries || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '加载片库失败');
    }
  };

  const loadItems = async (parentId?: string, query?: string, mode: 'grouped' | 'folders' = viewMode) => {
    setLoading(true);
    setError('');
    try {
      const resp = await api.getItems({
        parentId: parentId || undefined,
        search: query?.trim() || undefined,
        view: mode,
        limit: 500,
      });
      setItems(resp.items || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '读取影片列表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadLibraries();
    void loadHistory();
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadItems(activeParentId, search, viewMode);
    }, 180);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeParentId, search, viewMode]);

  const launchPlayableItem = async (
    itemId: string,
    startTimeSec?: number,
    metaHint?: { seriesName?: string; seasonEpisode?: string; playlist?: MediaCard[] },
  ) => {
    setLaunchingId(itemId);
    setError('');
    try {
      const { media } = await api.getMediaInfo(itemId);
      const enriched: RoomMediaInfo = {
        ...media,
        seriesName: media.seriesName || metaHint?.seriesName,
        seasonEpisode: media.seasonEpisode || metaHint?.seasonEpisode,
      };
      setActiveSeries(null);
      onStartMedia(enriched, startTimeSec, metaHint?.playlist ?? []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '读取影片信息失败');
    } finally {
      setLaunchingId(null);
    }
  };

  const handleCardClick = async (card: MediaCard) => {
    if (card.type === 'Folder' || card.type === 'CollectionFolder') {
      setFolderStack((prev) => [...prev, { id: card.id, name: card.name }]);
      return;
    }

    if (card.type === 'Series' || card.type === 'FolderSeries') {
      setActiveSeries(card);
      setSeriesLoading(true);
      setEpisodes([]);
      void loadHistory();
      try {
        const data =
          card.type === 'FolderSeries'
            ? await api.getFolderSeriesEpisodes(card.id)
            : await api.getSeriesEpisodes(card.id);
        setEpisodes(data.episodes || []);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : '读取剧集失败');
      } finally {
        setSeriesLoading(false);
      }
      return;
    }

    const rec = historyMap[card.id];
    const resumeSec = rec && !rec.completed && rec.positionSec > 5 ? rec.positionSec : 0;
    await launchPlayableItem(card.id, resumeSec);
  };

  const onlineCount = (roomState?.participants || []).filter((p) => p.connected).length;

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[#090b10] safe-pb">
      {/* Top Sticky Header */}
      <header className="sticky top-0 z-20 safe-pt safe-px pb-3 bg-[#090b10]/90 backdrop-blur-xl border-b border-white/10">
        <div className="mx-auto max-w-7xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onLeaveRoom}
              className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-400 text-black font-bold shadow"
              title="返回大厅"
            >
              <Clapperboard className="h-5 w-5" />
            </button>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-lg font-bold text-white">房间 #{roomId}</h1>
                <span className="flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[11px] text-emerald-300">
                  <Users className="h-3 w-3" /> {onlineCount} 人在线
                </span>
              </div>
              <p className="text-xs text-zinc-400">点选任意影片，双方同步开播</p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
            <div className="relative flex-1 sm:w-56 md:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-500" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索电影 / 剧集..."
                className="w-full rounded-xl bg-zinc-900 border border-white/10 pl-9 pr-3 py-2 text-xs sm:text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-amber-400"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                void loadItems(activeParentId, search, viewMode);
                void loadHistory();
              }}
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-900 border border-white/10 text-zinc-300 hover:bg-zinc-800"
              title="刷新片单"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex items-center gap-1.5 rounded-xl bg-zinc-900 border border-white/10 px-3 py-2 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              <Settings className="h-4 w-4" />
              <span className="hidden sm:inline">目录与硬件设置</span>
            </button>
          </div>
        </div>

        {/* Library Tabs + View Mode Toggle */}
        <div className="mx-auto max-w-7xl mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => {
                setSelectedLibId('');
                setFolderStack([]);
              }}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                selectedLibId === ''
                  ? 'bg-amber-400 text-black'
                  : 'bg-zinc-900 text-zinc-300 border border-white/10 hover:bg-zinc-800'
              }`}
            >
              全部片库
            </button>
            {libraries.map((lib) => (
              <button
                key={lib.id}
                type="button"
                onClick={() => {
                  setSelectedLibId(lib.id);
                  setFolderStack([]);
                }}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                  selectedLibId === lib.id
                    ? 'bg-amber-400 text-black'
                    : 'bg-zinc-900 text-zinc-300 border border-white/10 hover:bg-zinc-800'
                }`}
              >
                {lib.name}
              </button>
            ))}
          </div>

          <div className="flex items-center rounded-xl bg-zinc-900 border border-white/10 p-0.5 text-xs shrink-0">
            <button
              type="button"
              onClick={() => {
                setViewMode('grouped');
                setFolderStack([]);
              }}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1 transition ${
                viewMode === 'grouped' ? 'bg-amber-400 text-black font-semibold' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>智能分剧</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode('folders');
                setFolderStack([]);
              }}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1 transition ${
                viewMode === 'folders' ? 'bg-amber-400 text-black font-semibold' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Folder className="h-3.5 w-3.5" />
              <span>文件夹</span>
            </button>
          </div>
        </div>

        {/* Folder Breadcrumbs in Folder View */}
        {viewMode === 'folders' && folderStack.length > 0 && (
          <div className="mx-auto max-w-7xl mt-2 flex items-center gap-1.5 text-xs text-zinc-400 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => setFolderStack([])}
              className="rounded-lg bg-white/5 px-2 py-1 text-zinc-200 hover:bg-white/15 shrink-0"
            >
              根目录
            </button>
            {folderStack.map((crumb, idx) => (
              <div key={crumb.id} className="flex items-center gap-1.5 shrink-0">
                <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
                <button
                  type="button"
                  onClick={() => setFolderStack((prev) => prev.slice(0, idx + 1))}
                  className={`rounded-lg px-2 py-1 ${
                    idx === folderStack.length - 1
                      ? 'bg-amber-400/20 text-amber-300 font-medium'
                      : 'bg-white/5 text-zinc-300 hover:bg-white/15'
                  }`}
                >
                  {crumb.name}
                </button>
              </div>
            ))}
          </div>
        )}
      </header>

      {/* Banner if Room Already Has an Active Movie */}
      {roomState?.media && (
        <div className="mx-auto w-full max-w-7xl safe-px pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-amber-500/15 border border-amber-400/35 px-4 py-3">
            <div className="min-w-0">
              <div className="text-xs text-amber-300 font-medium">当前房间正在放映</div>
              <div className="truncate text-sm sm:text-base font-bold text-white">
                {roomState.media.seriesName
                  ? `${roomState.media.seriesName} ${roomState.media.seasonEpisode || ''} · ${roomState.media.title}`
                  : roomState.media.title}
              </div>
            </div>
            <button
              type="button"
              onClick={onResumeCurrentMovie}
              className="flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs sm:text-sm font-bold text-black hover:bg-amber-300 active:scale-95 transition"
            >
              <Play className="h-4 w-4 fill-current" />
              <span>回到放映画面</span>
            </button>
          </div>
        </div>
      )}

      {/* Recent Watch History Strip */}
      {recentHistory.length > 0 && !search.trim() && folderStack.length === 0 && (
        <section className="mx-auto w-full max-w-7xl safe-px pt-4">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
            <Clock className="h-3.5 w-3.5 text-amber-400" />
            <span>最近播放 · 点击续播</span>
          </div>
          <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1">
            {recentHistory.slice(0, 10).map((rec) => (
              <div
                key={rec.itemId}
                className="group relative shrink-0 w-56 sm:w-64 rounded-2xl bg-zinc-900/90 border border-white/10 overflow-hidden hover:border-amber-400/50 transition"
              >
                <button
                  type="button"
                  disabled={launchingId === rec.itemId}
                  onClick={() =>
                    void launchPlayableItem(rec.itemId, rec.completed ? 0 : rec.positionSec)
                  }
                  className="w-full p-3 text-left flex items-center gap-3"
                >
                  <div className="h-14 w-10 shrink-0 rounded-lg bg-zinc-800 overflow-hidden flex items-center justify-center">
                    {rec.posterUrl ? (
                      <img src={rec.posterUrl} alt={rec.title} className="h-full w-full object-cover" />
                    ) : (
                      <Film className="h-5 w-5 text-zinc-600" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 pr-4">
                    <div className="truncate text-xs font-semibold text-white">
                      {rec.seriesName ? `${rec.seriesName} ${rec.seasonEpisode || ''}` : rec.title}
                    </div>
                    {rec.seriesName && (
                      <div className="truncate text-[11px] text-zinc-400">{rec.title}</div>
                    )}
                    <div className="mt-1 flex items-center gap-1.5 text-[11px]">
                      {rec.completed ? (
                        <span className="text-emerald-400 font-medium">已看完 · 重播</span>
                      ) : (
                        <span className="text-amber-300 font-mono">
                          看到 {formatTime(rec.positionSec)}
                          {rec.durationSec > 0 ? ` / ${formatTime(rec.durationSec)}` : ''}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void api.deleteHistory(rec.itemId).then(() => void loadHistory());
                  }}
                  className="absolute top-2 right-2 rounded-full p-1 text-zinc-500 hover:bg-white/10 hover:text-zinc-200"
                  title="移除记录"
                >
                  <X className="h-3 w-3" />
                </button>
                <div className="h-1 w-full bg-white/10">
                  <div
                    className={`h-full ${rec.completed ? 'bg-emerald-400' : 'bg-amber-400'}`}
                    style={{ width: `${Math.max(4, rec.percent)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Main Poster Grid */}
      <main className="mx-auto w-full max-w-7xl flex-1 safe-px py-5">
        {error && (
          <div className="mb-4 rounded-xl bg-rose-500/15 border border-rose-500/30 px-4 py-3 text-xs text-rose-300">
            {error}
          </div>
        )}

        {loading && items.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 text-zinc-500 gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
            <span className="text-sm">正在从 Jellyfin 加载海报墙...</span>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 text-center space-y-3">
            <Film className="h-12 w-12 text-zinc-700" />
            <p className="text-sm text-zinc-400">当前片库暂无影片或仍在刮削中</p>
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-xl bg-amber-400/20 border border-amber-400/40 px-4 py-2 text-xs text-amber-300"
            >
              去设置页选择只读影片目录并触发扫描
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5 sm:gap-4">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={launchingId === item.id}
                onClick={() => void handleCardClick(item)}
                className="group relative flex flex-col overflow-hidden rounded-2xl bg-zinc-900/80 border border-white/10 text-left hover:border-amber-400/60 active:scale-[0.98] transition"
              >
                <div className="relative aspect-[2/3] w-full bg-zinc-800 overflow-hidden">
                  {item.posterUrl ? (
                    <img
                      src={item.posterUrl}
                      alt={item.name}
                      loading="lazy"
                      className="h-full w-full object-cover group-hover:scale-105 transition duration-300"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-600">
                      {item.type === 'Folder' || item.type === 'CollectionFolder' ? (
                        <Folder className="h-10 w-10 text-amber-400/70" />
                      ) : item.type === 'Series' || item.type === 'FolderSeries' ? (
                        <Tv className="h-10 w-10 text-amber-400/70" />
                      ) : (
                        <Film className="h-10 w-10" />
                      )}
                    </div>
                  )}

                  {/* Type / Resolution Badge */}
                  <div className="absolute top-2 left-2 flex flex-wrap gap-1">
                    {(item.type === 'Series' || item.type === 'FolderSeries') && (
                      <span className="rounded-md bg-black/80 px-1.5 py-0.5 text-[10px] font-medium text-amber-300 backdrop-blur">
                        {item.episodeCount ? `剧集 · ${item.episodeCount} 集` : '剧集'}
                      </span>
                    )}
                    {(item.type === 'Folder' || item.type === 'CollectionFolder') && (
                      <span className="rounded-md bg-black/80 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 backdrop-blur">
                        {item.episodeCount ? `文件夹 · ${item.episodeCount} 项` : '文件夹'}
                      </span>
                    )}
                    {item.videoSummary && (
                      <span className="rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] text-zinc-200 backdrop-blur">
                        {item.videoSummary.split(' · ')[0]}
                      </span>
                    )}
                  </div>

                  {launchingId === item.id && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/65">
                      <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
                    </div>
                  )}

                  {/* Poster bottom progress bar for watched movies / episodes */}
                  {historyMap[item.id] && (
                    <>
                      <div className="absolute bottom-2 left-2 right-2 flex justify-between">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium backdrop-blur ${
                            historyMap[item.id].completed
                              ? 'bg-emerald-500/85 text-black'
                              : 'bg-black/80 text-amber-300'
                          }`}
                        >
                          {historyMap[item.id].completed
                            ? '已看完'
                            : `看到 ${formatTime(historyMap[item.id].positionSec)}`}
                        </span>
                      </div>
                      <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/60">
                        <div
                          className={`h-full ${
                            historyMap[item.id].completed ? 'bg-emerald-400' : 'bg-amber-400'
                          }`}
                          style={{ width: `${Math.max(4, historyMap[item.id].percent)}%` }}
                        />
                      </div>
                    </>
                  )}
                </div>

                <div className="p-2.5">
                  <div className="truncate text-xs sm:text-sm font-semibold text-zinc-100">
                    {item.name}
                  </div>
                  <div className="mt-0.5 flex items-center justify-between text-[11px] text-zinc-400">
                    <span>
                      {item.type === 'Folder' || item.type === 'CollectionFolder'
                        ? '进入目录'
                        : item.type === 'FolderSeries'
                          ? `共 ${item.episodeCount || 0} 集`
                          : item.year || (item.type === 'Series' ? '电视剧' : '电影')}
                    </span>
                    {item.durationSec > 0 && <span>{formatTime(item.durationSec)}</span>}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </main>

      {/* Series Episodes Picker Modal */}
      {activeSeries && (
        <div
          onClick={() => setActiveSeries(null)}
          className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-zinc-900 border border-white/15 overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold text-white">{activeSeries.name}</h2>
                <p className="text-xs text-zinc-400">选择要同步观看的分集</p>
              </div>
              <button
                type="button"
                onClick={() => setActiveSeries(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-zinc-300"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {seriesLoading ? (
                <div className="flex justify-center py-12">
                  <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
                </div>
              ) : episodes.length === 0 ? (
                <p className="text-center py-10 text-sm text-zinc-400">未找到分集</p>
              ) : (
                (() => {
                  // Highlight the most recently watched episode in this series
                  let latestEpId = '';
                  let latestTs = 0;
                  for (const ep of episodes) {
                    const r = historyMap[ep.id];
                    if (r && r.updatedAtMs > latestTs) {
                      latestTs = r.updatedAtMs;
                      latestEpId = ep.id;
                    }
                  }

                  return episodes.map((ep) => {
                    const rec = historyMap[ep.id];
                    const isLatest = ep.id === latestEpId;
                    const canResume = Boolean(rec && !rec.completed && rec.positionSec > 5);
                    const epTag = `S${String(ep.seasonNumber ?? 1).padStart(2, '0')}E${String(ep.episodeNumber ?? 0).padStart(2, '0')}`;
                    const epHint = {
                      seriesName: activeSeries.name,
                      seasonEpisode: epTag,
                      playlist: episodes,
                    };

                    return (
                      <div
                        key={ep.id}
                        className={`relative overflow-hidden rounded-xl border transition ${
                          isLatest
                            ? 'bg-amber-500/10 border-amber-400/50'
                            : 'bg-black/40 border-white/10 hover:border-amber-400/40'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 px-4 py-3">
                          <button
                            type="button"
                            disabled={launchingId === ep.id}
                            onClick={() =>
                              void launchPlayableItem(ep.id, canResume ? rec!.positionSec : 0, epHint)
                            }
                            className="flex-1 min-w-0 text-left"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs text-amber-300 font-mono">
                                S{String(ep.seasonNumber ?? 1).padStart(2, '0')}E
                                {String(ep.episodeNumber ?? 0).padStart(2, '0')}
                              </span>
                              {isLatest && (
                                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold text-black">
                                  上次看到
                                </span>
                              )}
                              {rec?.completed && (
                                <span className="flex items-center gap-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                  <CheckCircle2 className="h-2.5 w-2.5" /> 已看完
                                </span>
                              )}
                              {canResume && (
                                <span className="rounded bg-amber-500/15 border border-amber-400/30 px-1.5 py-0.5 text-[10px] font-mono text-amber-200">
                                  看到 {formatTime(rec!.positionSec)}
                                  {rec!.durationSec > 0 ? ` / ${formatTime(rec!.durationSec)}` : ''} ({rec!.percent}%)
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 truncate text-sm font-medium text-white">
                              {ep.name}
                            </div>
                          </button>

                          <div className="flex items-center gap-2 shrink-0 text-xs text-zinc-400">
                            {canResume && (
                              <button
                                type="button"
                                disabled={launchingId === ep.id}
                                onClick={() => void launchPlayableItem(ep.id, 0, epHint)}
                                className="flex items-center gap-1 rounded-lg bg-white/10 px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/20"
                                title="从 00:00 重新播放"
                              >
                                <RotateCcw className="h-3 w-3" />
                                <span>从头</span>
                              </button>
                            )}
                            {!canResume && ep.durationSec > 0 && (
                              <span>{formatTime(ep.durationSec)}</span>
                            )}
                            <button
                              type="button"
                              disabled={launchingId === ep.id}
                              onClick={() =>
                                void launchPlayableItem(ep.id, canResume ? rec!.positionSec : 0, epHint)
                              }
                              className="flex h-8 w-8 items-center justify-center rounded-full bg-amber-400/15 text-amber-400 hover:bg-amber-400 hover:text-black transition"
                              title={canResume ? '继续观看' : '同步播放'}
                            >
                              {launchingId === ep.id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Play className="h-4 w-4 fill-current ml-0.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Episode watch progress bar */}
                        {rec && (
                          <div className="h-1 w-full bg-white/10">
                            <div
                              className={`h-full ${rec.completed ? 'bg-emerald-400' : 'bg-amber-400'}`}
                              style={{ width: `${Math.max(3, rec.percent)}%` }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  });
                })()
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
