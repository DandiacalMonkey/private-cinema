import { useEffect, useState } from 'react';
import { Clapperboard, DoorOpen, Settings, ShieldAlert, Users, Wifi } from 'lucide-react';
import { QUALITY_OPTIONS, type QualityPreset } from '../../../shared/protocol';
import { api, getDefaultQuality, isLanHost } from '../api/client';

interface LobbyPageProps {
  hasPasscode: boolean;
  onEnterRoom: (roomId: string, nickname: string, quality: QualityPreset) => void;
  onOpenSettings: () => void;
}

export function LobbyPage({ hasPasscode, onEnterRoom, onOpenSettings }: LobbyPageProps) {
  const [nickname, setNickname] = useState(
    () => localStorage.getItem('pc_nickname') || (isLanHost() ? '家里平板' : '异地平板'),
  );
  const [roomId, setRoomId] = useState(() => localStorage.getItem('pc_room_id') || 'main');
  const [quality, setQuality] = useState<QualityPreset>(() => getDefaultQuality());
  const [activeRooms, setActiveRooms] = useState<
    Array<{ roomId: string; participantCount: number; mediaTitle?: string; status: string }>
  >([]);

  const onLan = isLanHost();

  useEffect(() => {
    void api
      .getRooms()
      .then((r) => setActiveRooms(r.rooms || []))
      .catch(() => {});
  }, []);

  const handleJoin = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = nickname.trim() || '观影成员';
    const cleanRoom = roomId.trim() || 'main';
    localStorage.setItem('pc_nickname', cleanName);
    localStorage.setItem('pc_room_id', cleanRoom);
    localStorage.setItem('pc_quality', quality);
    onEnterRoom(cleanRoom, cleanName, quality);
  };

  return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center p-4 safe-pt safe-pb bg-[radial-gradient(ellipse_at_top,_rgba(245,158,11,0.16),_transparent_55%)]">
      <div className="w-full max-w-lg rounded-3xl bg-zinc-900/85 border border-white/10 p-6 sm:p-8 shadow-2xl backdrop-blur-xl">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-400 text-black shadow-lg shadow-amber-500/20">
              <Clapperboard className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-white">私人电影院</h1>
              <div className="flex items-center gap-1.5 text-xs text-zinc-400">
                <Wifi className="h-3 w-3 text-emerald-400" />
                <span>{onLan ? '局域网直连（推荐原画）' : '外网远程模式（推荐 4K 省流）'}</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenSettings}
            className="flex items-center gap-1.5 rounded-xl bg-white/5 border border-white/10 px-3 py-2 text-xs text-zinc-300 hover:bg-white/10"
          >
            <Settings className="h-4 w-4" />
            <span>设置</span>
          </button>
        </div>

        {/* Active rooms quick join */}
        {activeRooms.length > 0 && (
          <div className="mb-5 space-y-2">
            <div className="text-xs font-medium text-zinc-400">正在放映的房间（点此快速加入）</div>
            {activeRooms.map((r) => (
              <button
                key={r.roomId}
                type="button"
                onClick={() => setRoomId(r.roomId)}
                className={`w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-left border transition ${
                  roomId === r.roomId
                    ? 'bg-amber-500/15 border-amber-400/40'
                    : 'bg-black/40 border-white/10 hover:bg-white/5'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-white">
                    房间 #{r.roomId}
                    {r.mediaTitle ? ` · ${r.mediaTitle}` : ''}
                  </div>
                  <div className="text-xs text-zinc-400">{r.status === 'PLAYING' ? '正在播放' : '等待选片/暂停'}</div>
                </div>
                <span className="flex items-center gap-1 text-xs text-amber-300 shrink-0 ml-2">
                  <Users className="h-3.5 w-3.5" />
                  {r.participantCount}
                </span>
              </button>
            ))}
          </div>
        )}

        <form onSubmit={handleJoin} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">你的昵称</label>
              <input
                type="text"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                className="w-full rounded-xl bg-black/50 border border-white/10 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-amber-400"
                placeholder="如：家里 iPad"
                required
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">房间号（两人填一样）</label>
              <input
                type="text"
                value={roomId}
                onChange={(e) => setRoomId(e.target.value)}
                className="w-full rounded-xl bg-black/50 border border-white/10 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-amber-400"
                placeholder="main"
                required
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1.5">本机默认画质（观影时可随时独立切换）</label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {QUALITY_OPTIONS.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setQuality(q.id)}
                  className={`rounded-xl px-3 py-2 text-left border transition ${
                    quality === q.id
                      ? 'bg-amber-400/20 border-amber-400/60 text-amber-200'
                      : 'bg-black/40 border-white/10 text-zinc-300 hover:bg-white/5'
                  }`}
                >
                  <div className="text-xs font-semibold">{q.shortLabel}</div>
                  <div className="text-[10px] text-zinc-400 truncate">{q.label}</div>
                </button>
              ))}
            </div>
          </div>

          {!hasPasscode && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="w-full flex items-center gap-2.5 rounded-xl bg-amber-500/10 border border-amber-400/30 px-3.5 py-2.5 text-left text-xs text-amber-200 hover:bg-amber-500/15 transition"
            >
              <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
              <span>安全建议：当前未设置访问口令，点此去设置页开启口令门禁（开启后外网陌生人无法查看片库）</span>
            </button>
          )}

          <button
            type="submit"
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-amber-400 py-3.5 text-sm font-bold text-black hover:bg-amber-300 active:scale-[0.99] transition shadow-lg shadow-amber-500/15"
          >
            <DoorOpen className="h-4 w-4" />
            <span>进入放映室 #{roomId || 'main'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
