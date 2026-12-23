import { RefreshCw, Users, Wifi, WifiOff } from 'lucide-react';
import { QUALITY_OPTIONS, type RoomState } from '../../../shared/protocol';
import type { TransportMode } from '../sync/SyncController';

interface SyncHudProps {
  roomState: RoomState | null;
  myClientId: string;
  transport: TransportMode;
  driftSec: number;
  rttMs: number;
  onForceResync: () => void;
}

export function SyncHud({
  roomState,
  myClientId,
  transport,
  driftSec,
  rttMs,
  onForceResync,
}: SyncHudProps) {
  const connectedPeers = (roomState?.participants || []).filter((p) => p.connected);
  const partners = connectedPeers.filter((p) => p.clientId !== myClientId);
  const absDriftMs = Math.round(Math.abs(driftSec) * 1000);

  const driftColor =
    absDriftMs < 300
      ? 'text-emerald-400'
      : absDriftMs < 1200
        ? 'text-amber-400'
        : 'text-rose-400';

  const shortQuality = (qId: string) =>
    QUALITY_OPTIONS.find((q) => q.id === qId)?.shortLabel || qId;

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-full bg-black/65 px-3 py-1.5 text-xs text-zinc-200 backdrop-blur-md border border-white/10 shadow-lg">
      {/* Connection status */}
      <span className="flex items-center gap-1.5">
        {transport === 'ws' || transport === 'sse' ? (
          <Wifi className="h-3.5 w-3.5 text-emerald-400" />
        ) : (
          <WifiOff className="h-3.5 w-3.5 text-rose-400 animate-pulse" />
        )}
        <span className="hidden sm:inline text-zinc-400">
          {transport === 'ws'
            ? `${Math.round(rttMs)}ms`
            : transport === 'sse'
              ? 'SSE'
              : '重连中'}
        </span>
      </span>

      <span className="h-3 w-px bg-white/15" />

      {/* Participants */}
      <span className="flex items-center gap-1.5">
        <Users className="h-3.5 w-3.5 text-amber-400" />
        <span>{connectedPeers.length} 人在看</span>
        {partners.length > 0 && (
          <span className="hidden md:inline text-zinc-400">
            ·{' '}
            {partners
              .map(
                (p) =>
                  `${p.nickname}(${shortQuality(p.quality)}${p.isBuffering ? '·缓冲' : ''})`,
              )
              .join(', ')}
          </span>
        )}
      </span>

      {/* Active room playback speed badge */}
      {roomState && Math.abs(roomState.playbackRate - 1.0) > 0.01 && (
        <>
          <span className="h-3 w-px bg-white/15" />
          <span className="font-mono font-semibold text-amber-300">
            {roomState.playbackRate}x
          </span>
        </>
      )}

      {/* Live drift indicator */}
      {roomState?.status === 'PLAYING' && (
        <>
          <span className="h-3 w-px bg-white/15" />
          <span className={`font-mono ${driftColor}`}>
            {driftSec >= 0 ? '+' : '-'}
            {(absDriftMs / 1000).toFixed(2)}s
          </span>
        </>
      )}

      {/* Manual resync button */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onForceResync();
        }}
        className="ml-0.5 flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-zinc-100 hover:bg-amber-500/30 active:scale-95 transition"
        title="立即对齐房间时间轴"
      >
        <RefreshCw className="h-3 w-3" />
        <span>对齐</span>
      </button>
    </div>
  );
}
