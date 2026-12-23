import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { QualityPreset, RoomMediaInfo, RoomState } from '../../shared/protocol';
import {
  api,
  getDefaultQuality,
  getOrCreateClientId,
  type AppStatus,
  type MediaCard,
} from './api/client';
import { CinemaPlayer } from './components/CinemaPlayer';
import { LibraryPage } from './pages/LibraryPage';
import { LobbyPage } from './pages/LobbyPage';
import { LockScreenPage } from './pages/LockScreenPage';
import { SettingsPage } from './pages/SettingsPage';
import { SetupPage } from './pages/SetupPage';
import { RoomSyncClient, type TransportMode } from './sync/SyncController';

type ViewMode = 'loading' | 'locked' | 'setup' | 'lobby' | 'library' | 'player' | 'settings';

export function App() {
  const clientId = useRef(getOrCreateClientId()).current;
  const syncRef = useRef<RoomSyncClient | null>(null);

  const [status, setStatus] = useState<AppStatus | null>(null);
  const [view, setView] = useState<ViewMode>('loading');
  const [returnView, setReturnView] = useState<ViewMode>('lobby');
  const [roomId, setRoomId] = useState<string>('');
  const [quality, setQuality] = useState<QualityPreset>(() => getDefaultQuality());
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [transport, setTransport] = useState<TransportMode>('disconnected');
  const [manualLibraryBrowse, setManualLibraryBrowse] = useState<boolean>(false);
  const [activePlaylist, setActivePlaylist] = useState<MediaCard[]>([]);

  const fetchStatus = useCallback(async () => {
    try {
      const s = await api.getStatus();
      setStatus(s);
      if (!s.authenticated) {
        setView('locked');
      } else {
        setView(s.configured ? 'lobby' : 'setup');
      }
    } catch {
      setView('setup');
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    return () => {
      syncRef.current?.disconnect();
    };
  }, []);

  const handleEnterRoom = (targetRoomId: string, nickname: string, initialQuality: QualityPreset) => {
    syncRef.current?.disconnect();
    setRoomId(targetRoomId);
    setQuality(initialQuality);
    setManualLibraryBrowse(false);

    const client = new RoomSyncClient(targetRoomId, clientId, nickname, initialQuality, {
      onState: (nextState) => {
        setRoomState(nextState);
      },
      onTransportChange: (mode) => {
        setTransport(mode);
      },
    });
    syncRef.current = client;
    client.connect();
    setView('library');
  };

  // Auto-switch into player when room loads a movie (unless user explicitly tapped "选片" to pick another)
  useEffect(() => {
    if (view === 'library' && roomState?.media && !manualLibraryBrowse) {
      setView('player');
    }
  }, [view, roomState?.media?.itemId, manualLibraryBrowse]);

  const handleStartMedia = (
    media: RoomMediaInfo,
    startTimeSec?: number,
    playlist?: MediaCard[],
  ) => {
    setManualLibraryBrowse(false);
    if (playlist) {
      setActivePlaylist(playlist);
    }
    syncRef.current?.send({ type: 'LOAD_MEDIA', media, startTimeSec });
    setView('player');
  };

  const handleLeaveRoom = () => {
    syncRef.current?.disconnect();
    syncRef.current = null;
    setRoomState(null);
    setRoomId('');
    setView('lobby');
  };

  if (view === 'loading') {
    return (
      <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-3 text-zinc-400">
        <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
        <span className="text-sm">正在连接私人影院服务...</span>
      </div>
    );
  }

  if (view === 'locked') {
    return (
      <LockScreenPage
        onUnlocked={() => {
          void fetchStatus();
        }}
      />
    );
  }

  if (view === 'setup' && status) {
    return (
      <SetupPage
        status={status}
        onConfigured={() => {
          void fetchStatus();
        }}
      />
    );
  }

  if (view === 'settings') {
    return (
      <SettingsPage
        onBack={() => setView(returnView)}
        onReconfigureJellyfin={() => setView('setup')}
      />
    );
  }

  if (view === 'player' && roomState?.media && syncRef.current) {
    return (
      <CinemaPlayer
        roomState={roomState}
        syncClient={syncRef.current}
        transport={transport}
        myClientId={clientId}
        quality={quality}
        playlist={activePlaylist}
        onQualityChange={setQuality}
        onLoadMedia={(media, startTimeSec) => handleStartMedia(media, startTimeSec)}
        onBackToLibrary={() => {
          setManualLibraryBrowse(true);
          setView('library');
        }}
      />
    );
  }

  if (view === 'library') {
    return (
      <LibraryPage
        roomState={roomState}
        roomId={roomId}
        onStartMedia={handleStartMedia}
        onResumeCurrentMovie={() => {
          setManualLibraryBrowse(false);
          setView('player');
        }}
        onOpenSettings={() => {
          setReturnView('library');
          setView('settings');
        }}
        onLeaveRoom={handleLeaveRoom}
      />
    );
  }

  return (
    <LobbyPage
      hasPasscode={Boolean(status?.hasPasscode)}
      onEnterRoom={handleEnterRoom}
      onOpenSettings={() => {
        setReturnView('lobby');
        setView('settings');
      }}
    />
  );
}
