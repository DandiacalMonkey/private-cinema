import {
  clampTime,
  computeExpectedTimeSec,
  getSeriesKey,
  type ClientMessage,
  type QualityPreset,
  type RoomMediaInfo,
  type RoomParticipant,
  type RoomState,
  type SeriesPreferences,
  type ServerMessage,
} from '../../shared/protocol.js';

export interface EncodingReaper {
  stopEncoding(deviceId: string, playSessionId: string): Promise<void>;
}

export interface RoomSubscriber {
  clientId: string;
  send(msg: ServerMessage): void;
}

interface ActiveSession {
  deviceId: string;
  playSessionId: string;
  profileKey?: string;
}

interface InternalRoom {
  state: RoomState;
  subscribers: Map<string, RoomSubscriber>;
  activeSessions: Map<string, ActiveSession>;
  disconnectTimers: Map<string, ReturnType<typeof setTimeout>>;
  bufferingTimer: ReturnType<typeof setTimeout> | null;
}

export interface HistoryRecorder {
  recordProgress(media: RoomMediaInfo, positionSec: number, nowMs?: number, immediateFlush?: boolean): unknown;
  flushNow?(): void;
}

export interface SeriesPrefsProvider {
  get(seriesKey: string): SeriesPreferences | undefined;
  update(
    seriesKey: string,
    patch: Partial<Omit<SeriesPreferences, 'seriesKey' | 'updatedAtMs'>>,
    nowMs?: number,
  ): SeriesPreferences;
}

export interface RoomManagerOptions {
  bufferingTimeoutMs?: number;
  startLeadTimeMs?: number;
  disconnectGraceMs?: number;
  now?: () => number;
  history?: HistoryRecorder;
  prefs?: SeriesPrefsProvider;
}

export class RoomManager {
  private readonly rooms = new Map<string, InternalRoom>();
  private readonly bufferingTimeoutMs: number;
  private readonly startLeadTimeMs: number;
  private readonly disconnectGraceMs: number;
  private readonly now: () => number;
  private readonly history?: HistoryRecorder;
  private readonly prefs?: SeriesPrefsProvider;

  constructor(
    private readonly reaper: EncodingReaper,
    opts: RoomManagerOptions = {},
  ) {
    this.bufferingTimeoutMs = opts.bufferingTimeoutMs ?? 6_000;
    this.startLeadTimeMs = opts.startLeadTimeMs ?? 350;
    this.disconnectGraceMs = opts.disconnectGraceMs ?? 15_000;
    this.now = opts.now ?? (() => Date.now());
    this.history = opts.history;
    this.prefs = opts.prefs;
  }

  private getOrCreateRoom(roomId: string): InternalRoom {
    const cleanId = (roomId || 'main').trim().slice(0, 32) || 'main';
    let room = this.rooms.get(cleanId);
    if (!room) {
      room = {
        state: {
          roomId: cleanId,
          revision: 0,
          status: 'IDLE',
          media: null,
          anchorTimeSec: 0,
          updatedAtServerMs: this.now(),
          startAtServerMs: null,
          playbackRate: 1.0,
          bufferingReason: undefined,
          bufferingDeadlineServerMs: null,
          participants: [],
        },
        subscribers: new Map(),
        activeSessions: new Map(),
        disconnectTimers: new Map(),
        bufferingTimer: null,
      };
      this.rooms.set(cleanId, room);
    }
    return room;
  }

  getRoomSnapshot(roomId: string): RoomState {
    const room = this.getOrCreateRoom(roomId);
    return structuredClone(room.state);
  }

  listRooms(): Array<{ roomId: string; participantCount: number; mediaTitle?: string; status: string }> {
    const list: Array<{ roomId: string; participantCount: number; mediaTitle?: string; status: string }> = [];
    for (const room of this.rooms.values()) {
      const activeCount = room.state.participants.filter((p) => p.connected).length;
      if (activeCount > 0 || room.state.media) {
        list.push({
          roomId: room.state.roomId,
          participantCount: activeCount,
          mediaTitle: room.state.media?.title,
          status: room.state.status,
        });
      }
    }
    return list;
  }

  join(
    roomId: string,
    subscriber: RoomSubscriber,
    nickname: string,
    quality: QualityPreset,
  ): RoomState {
    const room = this.getOrCreateRoom(roomId);
    const nowMs = this.now();

    // Cancel any pending disconnect grace reaper for this clientId
    const pendingTimer = room.disconnectTimers.get(subscriber.clientId);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      room.disconnectTimers.delete(subscriber.clientId);
    }

    room.subscribers.set(subscriber.clientId, subscriber);

    let participant = room.state.participants.find((p) => p.clientId === subscriber.clientId);
    if (participant) {
      participant.nickname = nickname.trim().slice(0, 20) || participant.nickname;
      participant.quality = quality;
      participant.connected = true;
      participant.lastSeenServerMs = nowMs;
    } else {
      participant = {
        clientId: subscriber.clientId,
        nickname: nickname.trim().slice(0, 20) || '观影成员',
        quality,
        readyRevision: -1,
        isBuffering: false,
        currentTimeSec: computeExpectedTimeSec(room.state, nowMs),
        connected: true,
        lastSeenServerMs: nowMs,
      };
      room.state.participants.push(participant);
    }

    this.broadcastState(room);
    return this.getRoomSnapshot(room.state.roomId);
  }

  leave(roomId: string, clientId: string, immediate = false): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    room.subscribers.delete(clientId);
    const participant = room.state.participants.find((p) => p.clientId === clientId);
    if (participant) {
      participant.connected = false;
      participant.lastSeenServerMs = this.now();
    }

    // Re-evaluate buffering barrier immediately so remaining viewer is never blocked
    this.maybeReleaseBufferingGate(room);
    this.broadcastState(room);

    const finalizeLeave = () => {
      room.disconnectTimers.delete(clientId);
      this.releaseClientSession(room, clientId);
      room.state.participants = room.state.participants.filter(
        (p) => p.clientId !== clientId || p.connected,
      );
      // If nobody is connected anymore and room was playing, auto-pause so playback doesn't drift off into space
      const anyConnected = room.state.participants.some((p) => p.connected);
      if (!anyConnected && (room.state.status === 'PLAYING' || room.state.status === 'BUFFERING')) {
        const nowMs = this.now();
        this.clearBufferingTimer(room);
        const pos = computeExpectedTimeSec(room.state, nowMs);
        if (room.state.media) {
          this.history?.recordProgress(room.state.media, pos, nowMs, true);
        }
        room.state.anchorTimeSec = pos;
        room.state.updatedAtServerMs = nowMs;
        room.state.startAtServerMs = null;
        room.state.status = 'PAUSED';
        room.state.bufferingReason = undefined;
        room.state.bufferingDeadlineServerMs = null;
        room.state.revision += 1;
      }
      this.broadcastState(room);
    };

    if (immediate) {
      finalizeLeave();
      return;
    }

    const existingTimer = room.disconnectTimers.get(clientId);
    if (existingTimer) clearTimeout(existingTimer);
    room.disconnectTimers.set(clientId, setTimeout(finalizeLeave, this.disconnectGraceMs));
  }

  /**
   * Look up an active transcode session in the same room matching the exact profileKey
   * so 2 viewers on the same transcode tier share 1 single Jellyfin FFmpeg job!
   */
  findSharedSession(roomId: string, profileKey: string): { deviceId: string; playSessionId: string } | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    for (const sess of room.activeSessions.values()) {
      if (sess.profileKey === profileKey) {
        return { deviceId: sess.deviceId, playSessionId: sess.playSessionId };
      }
    }
    return null;
  }

  releaseSessionForClient(roomId: string, clientId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    this.releaseClientSession(room, clientId);
  }

  private releaseClientSession(room: InternalRoom, clientId: string): void {
    const prev = room.activeSessions.get(clientId);
    if (!prev) return;
    room.activeSessions.delete(clientId);
    // Ref-count check: only kill Jellyfin FFmpeg when NO other viewer in the room still uses this playSessionId
    const stillUsed = Array.from(room.activeSessions.values()).some(
      (s) => s.playSessionId === prev.playSessionId,
    );
    if (!stillUsed) {
      void this.reaper.stopEncoding(prev.deviceId, prev.playSessionId);
    }
  }

  registerSession(
    roomId: string,
    clientId: string,
    deviceId: string,
    playSessionId: string,
    profileKey?: string,
  ): void {
    const room = this.getOrCreateRoom(roomId);
    const prev = room.activeSessions.get(clientId);
    if (prev && prev.playSessionId !== playSessionId) {
      this.releaseClientSession(room, clientId);
    }
    const preservedProfileKey =
      profileKey ?? (prev && prev.playSessionId === playSessionId ? prev.profileKey : undefined);
    room.activeSessions.set(clientId, {
      deviceId,
      playSessionId,
      profileKey: preservedProfileKey,
    });
  }

  handleMessage(roomId: string, clientId: string, msg: ClientMessage): void {
    const room = this.getOrCreateRoom(roomId);
    const nowMs = this.now();
    const participant = room.state.participants.find((p) => p.clientId === clientId);
    if (participant) {
      participant.lastSeenServerMs = nowMs;
    }

    switch (msg.type) {
      case 'PING': {
        const sub = room.subscribers.get(clientId);
        sub?.send({ type: 'PONG', clientSendMs: msg.clientSendMs, serverTsMs: nowMs });
        return;
      }

      case 'REGISTER_SESSION': {
        this.registerSession(room.state.roomId, clientId, msg.deviceId, msg.playSessionId);
        return;
      }

      case 'LOAD_MEDIA': {
        this.loadMedia(room, msg.media, msg.startTimeSec);
        return;
      }

      case 'PLAY': {
        if (!room.state.media) return;
        if (room.state.status === 'PLAYING' || room.state.status === 'BUFFERING') return;
        const anchor = clampTime(room.state.anchorTimeSec, room.state.media.durationSec);
        this.enterBuffering(room, anchor, '等待双方准备起播...');
        return;
      }

      case 'PAUSE': {
        if (!room.state.media) return;
        this.clearBufferingTimer(room);
        const expected = computeExpectedTimeSec(room.state, nowMs);
        const candidate = Number.isFinite(msg.currentTimeSec) ? msg.currentTimeSec : expected;
        // Trust client currentTime if within reasonable bounds; otherwise use authoritative clock
        const anchor =
          room.state.status === 'PLAYING' && Math.abs(candidate - expected) > 3.5
            ? expected
            : clampTime(candidate, room.state.media.durationSec);
        room.state.status = 'PAUSED';
        room.state.anchorTimeSec = anchor;
        room.state.updatedAtServerMs = nowMs;
        room.state.startAtServerMs = null;
        room.state.bufferingReason = undefined;
        room.state.bufferingDeadlineServerMs = null;
        room.state.revision += 1;
        this.history?.recordProgress(room.state.media, anchor, nowMs, true);
        this.broadcastState(room);
        return;
      }

      case 'SEEK': {
        if (!room.state.media) return;
        const target = clampTime(msg.targetTimeSec, room.state.media.durationSec);
        this.history?.recordProgress(room.state.media, target, nowMs, false);
        const shouldResumeAfterBuffer =
          room.state.status === 'PLAYING' || room.state.status === 'BUFFERING';
        if (shouldResumeAfterBuffer) {
          const actorName = participant?.nickname || '成员';
          this.enterBuffering(room, target, `${actorName} 拖动了进度，等待双方缓冲就绪...`);
        } else {
          this.clearBufferingTimer(room);
          room.state.anchorTimeSec = target;
          room.state.updatedAtServerMs = nowMs;
          room.state.startAtServerMs = null;
          room.state.status = 'PAUSED';
          room.state.revision += 1;
          this.broadcastState(room);
        }
        return;
      }

      case 'SET_RATE': {
        const rawRate = Number(msg.rate);
        if (!Number.isFinite(rawRate)) return;
        const clampedRate = Number(Math.min(2.0, Math.max(0.5, rawRate)).toFixed(2));
        // Re-anchor current authoritative position before changing playbackRate so elapsed time never jumps!
        if (room.state.media && room.state.status === 'PLAYING') {
          room.state.anchorTimeSec = computeExpectedTimeSec(room.state, nowMs);
          room.state.updatedAtServerMs = nowMs;
          room.state.startAtServerMs = nowMs;
        } else {
          room.state.updatedAtServerMs = nowMs;
        }
        room.state.playbackRate = clampedRate;
        room.state.revision += 1;
        if (room.state.media) {
          this.prefs?.update(getSeriesKey(room.state.media), { playbackRate: clampedRate }, nowMs);
        }
        this.broadcastState(room);
        return;
      }

      case 'CLIENT_READY': {
        if (!participant) return;
        if (msg.revision === room.state.revision) {
          participant.readyRevision = msg.revision;
          participant.isBuffering = false;
          this.maybeReleaseBufferingGate(room);
          this.broadcastState(room);
        }
        return;
      }

      case 'CLIENT_BUFFERING': {
        if (!participant || !room.state.media) return;
        // Only update the participant's HUD buffering badge — NEVER hijack the whole room
        // back into BUFFERING mid-playback (prevents infinite BUFFERING<->PLAYING storms on flaky segments).
        // Ready-Gate buffering is reserved strictly for explicit LOAD_MEDIA / SEEK / PLAY actions.
        participant.isBuffering = true;
        if (Number.isFinite(msg.currentTimeSec)) {
          participant.currentTimeSec = msg.currentTimeSec;
        }
        this.broadcastState(room);
        return;
      }

      case 'SWITCH_QUALITY': {
        if (!participant) return;
        participant.quality = msg.quality;
        this.broadcastState(room);
        return;
      }

      case 'SYNC_REPORT': {
        if (!participant) return;
        participant.currentTimeSec = msg.currentTimeSec;
        participant.isBuffering = msg.isBuffering;
        if (room.state.media && room.state.status === 'PLAYING') {
          const authPos = computeExpectedTimeSec(room.state, nowMs);
          this.history?.recordProgress(room.state.media, authPos, nowMs, false);
        }
        this.broadcastState(room);
        return;
      }

      case 'CHAT': {
        if (!participant) return;
        const text = msg.text.trim().slice(0, 300);
        if (!text) return;
        const payload: ServerMessage = {
          type: 'CHAT',
          clientId,
          nickname: participant.nickname,
          text,
          serverTsMs: nowMs,
        };
        for (const sub of room.subscribers.values()) {
          sub.send(payload);
        }
        return;
      }

      default:
        return;
    }
  }

  private loadMedia(room: InternalRoom, media: RoomMediaInfo, startTimeSec?: number): void {
    const nowMs = this.now();
    // Flush progress of the previous movie before switching
    if (room.state.media) {
      const prevPos = computeExpectedTimeSec(room.state, nowMs);
      this.history?.recordProgress(room.state.media, prevPos, nowMs, true);
    }
    // Reap all previous unique transcode sessions immediately before new movie starts
    const unique = new Map<string, ActiveSession>();
    for (const session of room.activeSessions.values()) {
      unique.set(session.playSessionId, session);
    }
    room.activeSessions.clear();
    for (const session of unique.values()) {
      void this.reaper.stopEncoding(session.deviceId, session.playSessionId);
    }
    room.state.media = media;
    // Restore remembered playback speed for this specific series/movie (or default 1.0x for a new show)
    const savedPref = this.prefs?.get(getSeriesKey(media));
    room.state.playbackRate =
      savedPref?.playbackRate && savedPref.playbackRate >= 0.5 && savedPref.playbackRate <= 2.0
        ? savedPref.playbackRate
        : 1.0;

    const anchor = clampTime(startTimeSec ?? 0, media.durationSec);
    const resumeHint = anchor > 5 ? `（续播）` : '';
    this.enterBuffering(room, anchor, `正在加载《${media.title}》${resumeHint}，等待双方就绪...`);
  }

  private enterBuffering(room: InternalRoom, anchorTimeSec: number, reason: string): void {
    const nowMs = this.now();
    this.clearBufferingTimer(room);

    room.state.revision += 1;
    room.state.status = 'BUFFERING';
    room.state.anchorTimeSec = anchorTimeSec;
    room.state.updatedAtServerMs = nowMs;
    room.state.startAtServerMs = null;
    room.state.bufferingReason = reason;
    room.state.bufferingDeadlineServerMs = nowMs + this.bufferingTimeoutMs;

    for (const p of room.state.participants) {
      p.readyRevision = -1;
      if (p.connected) {
        p.isBuffering = true;
      }
    }

    const expectedRev = room.state.revision;
    console.log(
      `[room:${room.state.roomId}] BUFFERING rev=${expectedRev} anchor=${anchorTimeSec.toFixed(1)}s reason="${reason}"`,
    );
    room.bufferingTimer = setTimeout(() => {
      if (room.state.status === 'BUFFERING' && room.state.revision === expectedRev) {
        console.log(`[room:${room.state.roomId}] BUFFERING timeout rev=${expectedRev} -> force PLAYING`);
        this.releasePlay(room);
      }
    }, this.bufferingTimeoutMs);

    this.broadcastState(room);
  }

  private maybeReleaseBufferingGate(room: InternalRoom): void {
    if (room.state.status !== 'BUFFERING') return;
    const connected = room.state.participants.filter((p) => p.connected);
    if (connected.length === 0) return;

    // If some connected tabs already have active playback sessions while an extra tab is idle on the library page,
    // wait only for the active players so an idle browsing tab never holds up the room!
    const activePlayers = connected.filter((p) => room.activeSessions.has(p.clientId));
    const gateTargets = activePlayers.length > 0 ? activePlayers : connected;

    const allReady = gateTargets.every((p) => p.readyRevision === room.state.revision);
    if (allReady) {
      this.releasePlay(room);
    }
  }

  private releasePlay(room: InternalRoom): void {
    const nowMs = this.now();
    this.clearBufferingTimer(room);
    room.state.status = 'PLAYING';
    room.state.updatedAtServerMs = nowMs;
    room.state.startAtServerMs = nowMs + this.startLeadTimeMs;
    room.state.bufferingReason = undefined;
    room.state.bufferingDeadlineServerMs = null;
    for (const p of room.state.participants) {
      p.isBuffering = false;
    }
    console.log(
      `[room:${room.state.roomId}] PLAYING rev=${room.state.revision} anchor=${room.state.anchorTimeSec.toFixed(1)}s rate=${room.state.playbackRate}x peers=${room.state.participants.filter((p) => p.connected).length}`,
    );
    this.broadcastState(room);
  }

  private clearBufferingTimer(room: InternalRoom): void {
    if (room.bufferingTimer) {
      clearTimeout(room.bufferingTimer);
      room.bufferingTimer = null;
    }
  }

  private broadcastState(room: InternalRoom): void {
    const payload: ServerMessage = {
      type: 'ROOM_STATE',
      state: structuredClone(room.state),
      serverTsMs: this.now(),
    };
    for (const sub of room.subscribers.values()) {
      sub.send(payload);
    }
  }

  async shutdown(): Promise<void> {
    const stopTasks: Array<Promise<void>> = [];
    const unique = new Map<string, ActiveSession>();
    const nowMs = this.now();
    for (const room of this.rooms.values()) {
      if (room.state.media) {
        const pos = computeExpectedTimeSec(room.state, nowMs);
        this.history?.recordProgress(room.state.media, pos, nowMs, true);
      }
      this.clearBufferingTimer(room);
      for (const t of room.disconnectTimers.values()) {
        clearTimeout(t);
      }
      room.disconnectTimers.clear();
      for (const session of room.activeSessions.values()) {
        unique.set(session.playSessionId, session);
      }
      room.activeSessions.clear();
    }
    this.history?.flushNow?.();
    for (const session of unique.values()) {
      stopTasks.push(this.reaper.stopEncoding(session.deviceId, session.playSessionId));
    }
    await Promise.allSettled(stopTasks);
  }
}
