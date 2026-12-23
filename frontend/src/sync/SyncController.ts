import {
  computeExpectedTimeSec,
  type ClientMessage,
  type QualityPreset,
  type RoomState,
  type ServerMessage,
} from '../../../shared/protocol';

export interface SyncAction {
  kind: 'noop' | 'rate' | 'seek';
  driftSec: number;
  targetRate: number;
  targetTimeSec: number;
}

/**
 * Pure 3-tier drift convergence calculation:
 * - |drift| < 0.30s -> ignore (or settle back to 1.0x if currently adjusting and |drift| < 0.12s)
 * - 0.30s <= |drift| <= 1.50s -> smooth playbackRate catch-up (0.95x / 1.05x)
 * - |drift| > 1.50s -> hard seek alignment
 */
export function evaluateDriftAction(
  expectedTimeSec: number,
  actualTimeSec: number,
  currentPlaybackRate: number,
  baseRate = 1.0,
): SyncAction {
  const driftSec = expectedTimeSec - actualTimeSec;
  const absDrift = Math.abs(driftSec);

  if (absDrift > 1.5) {
    return {
      kind: 'seek',
      driftSec,
      targetRate: baseRate,
      targetTimeSec: expectedTimeSec,
    };
  }

  if (absDrift >= 0.3) {
    const rate = driftSec > 0 ? baseRate * 1.05 : baseRate * 0.95;
    return {
      kind: 'rate',
      driftSec,
      targetRate: Number(rate.toFixed(3)),
      targetTimeSec: expectedTimeSec,
    };
  }

  // Hysteresis: once within 0.12s, return to normal 1.0x speed
  if (Math.abs(currentPlaybackRate - baseRate) > 0.005 && absDrift < 0.12) {
    return {
      kind: 'rate',
      driftSec,
      targetRate: baseRate,
      targetTimeSec: expectedTimeSec,
    };
  }

  return {
    kind: 'noop',
    driftSec,
    targetRate: currentPlaybackRate,
    targetTimeSec: expectedTimeSec,
  };
}

export interface ClockSample {
  rttMs: number;
  offsetMs: number;
}

/**
 * NTP-style minimum-RTT clock offset estimator (serverTs = clientNow + offsetMs).
 */
export class ClockSync {
  private samples: ClockSample[] = [];
  private readonly maxSamples = 6;
  private offsetMs = 0;
  private bestRttMs = 0;

  recordPong(clientSendMs: number, serverTsMs: number, clientRecvMs: number): number {
    const rttMs = Math.max(0, clientRecvMs - clientSendMs);
    const estimatedOffset = serverTsMs - (clientSendMs + rttMs / 2);
    this.samples.push({ rttMs, offsetMs: estimatedOffset });
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }
    const best = this.samples.reduce((min, cur) => (cur.rttMs < min.rttMs ? cur : min), this.samples[0]);
    this.offsetMs = best.offsetMs;
    this.bestRttMs = best.rttMs;
    return this.offsetMs;
  }

  serverNowMs(localNowMs = Date.now()): number {
    return localNowMs + this.offsetMs;
  }

  getOffsetMs(): number {
    return this.offsetMs;
  }

  getRttMs(): number {
    return this.bestRttMs;
  }
}

export type TransportMode = 'connecting' | 'ws' | 'sse' | 'disconnected';

export interface RoomSyncCallbacks {
  onState: (state: RoomState, serverTsMs: number) => void;
  onChat?: (msg: { clientId: string; nickname: string; text: string; serverTsMs: number }) => void;
  onTransportChange?: (mode: TransportMode) => void;
  onError?: (msg: string) => void;
}

/**
 * Resilient room synchronization transport:
 * - Connects via relative WebSocket (`./ws` resolved from current URL so any proxy prefix works)
 * - Auto-reconnects on drop & on `visibilitychange` (tablet wake / return from background)
 * - Automatically falls back to SSE + HTTP POST if WebSocket fails repeatedly (e.g., strict proxy)
 */
export class RoomSyncClient {
  readonly clock = new ClockSync();
  private ws: WebSocket | null = null;
  private sse: EventSource | null = null;
  private mode: TransportMode = 'disconnected';
  private closed = false;
  private wsFailures = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private latestState: RoomState | null = null;

  constructor(
    private readonly roomId: string,
    private readonly clientId: string,
    private readonly nickname: string,
    private quality: QualityPreset,
    private readonly cb: RoomSyncCallbacks,
  ) {}

  connect(): void {
    this.closed = false;
    this.connectWebSocket();
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    window.addEventListener('online', this.handleOnline);
  }

  disconnect(): void {
    this.closed = true;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('online', this.handleOnline);
    this.clearTimers();
    this.ws?.close();
    this.ws = null;
    this.sse?.close();
    this.sse = null;
    this.setMode('disconnected');
  }

  updateQuality(quality: QualityPreset): void {
    this.quality = quality;
    this.send({ type: 'SWITCH_QUALITY', quality });
  }

  getExpectedTimeSec(): number {
    if (!this.latestState) return 0;
    return computeExpectedTimeSec(this.latestState, this.clock.serverNowMs());
  }

  send(msg: ClientMessage): void {
    if (this.mode === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return;
    }
    if (this.mode === 'sse') {
      void fetch(`./api/rooms/${encodeURIComponent(this.roomId)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: this.clientId, message: msg }),
      })
        .then((r) => r.json())
        .then((data: any) => {
          if (msg.type === 'PING' && data?.type === 'PONG') {
            this.clock.recordPong(data.clientSendMs, data.serverTsMs, Date.now());
          }
        })
        .catch(() => {});
    }
  }

  private setMode(next: TransportMode): void {
    if (this.mode !== next) {
      this.mode = next;
      this.cb.onTransportChange?.(next);
    }
  }

  private buildWsUrl(): string {
    const base = new URL('./ws', window.location.href);
    base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    return base.toString();
  }

  private connectWebSocket(): void {
    if (this.closed) return;
    this.clearTimers();
    this.sse?.close();
    this.sse = null;
    this.setMode('connecting');

    let opened = false;
    const ws = new WebSocket(this.buildWsUrl());
    this.ws = ws;

    ws.onopen = () => {
      opened = true;
      this.wsFailures = 0;
      this.setMode('ws');
      this.send({
        type: 'JOIN',
        roomId: this.roomId,
        clientId: this.clientId,
        nickname: this.nickname,
        quality: this.quality,
      });
      this.send({ type: 'PING', clientSendMs: Date.now() });
      this.pingTimer = setInterval(() => {
        this.send({ type: 'PING', clientSendMs: Date.now() });
      }, 12_000);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as ServerMessage;
        this.dispatchServerMessage(msg);
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onclose = () => {
      this.clearTimers();
      if (this.closed) return;
      if (!opened) {
        this.wsFailures += 1;
      }
      if (this.wsFailures >= 2) {
        this.connectSseFallback();
        return;
      }
      this.setMode('disconnected');
      this.reconnectTimer = setTimeout(() => this.connectWebSocket(), 1500);
    };

    ws.onerror = () => {
      // Handled in onclose
    };
  }

  private connectSseFallback(): void {
    if (this.closed) return;
    this.clearTimers();
    this.ws?.close();
    this.ws = null;
    this.setMode('connecting');

    const qs = new URLSearchParams({
      clientId: this.clientId,
      nickname: this.nickname,
      quality: this.quality,
    });
    const sse = new EventSource(`./api/rooms/${encodeURIComponent(this.roomId)}/events?${qs.toString()}`);
    this.sse = sse;

    sse.onopen = () => {
      this.setMode('sse');
      this.send({ type: 'PING', clientSendMs: Date.now() });
      this.pingTimer = setInterval(() => {
        this.send({ type: 'PING', clientSendMs: Date.now() });
      }, 15_000);
    };

    sse.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as ServerMessage;
        this.dispatchServerMessage(msg);
      } catch {
        // Ignore
      }
    };

    sse.onerror = () => {
      if (this.closed) return;
      this.setMode('disconnected');
    };
  }

  private dispatchServerMessage(msg: ServerMessage): void {
    if (msg.type === 'PONG') {
      this.clock.recordPong(msg.clientSendMs, msg.serverTsMs, Date.now());
      return;
    }
    if (msg.type === 'ROOM_STATE') {
      this.latestState = msg.state;
      this.cb.onState(msg.state, msg.serverTsMs);
      return;
    }
    if (msg.type === 'CHAT') {
      this.cb.onChat?.(msg);
      return;
    }
    if (msg.type === 'ERROR') {
      this.cb.onError?.(msg.message);
    }
  }

  private handleVisibilityChange = () => {
    if (document.visibilityState === 'visible' && !this.closed) {
      if (this.mode === 'disconnected' || (this.mode === 'ws' && this.ws?.readyState !== WebSocket.OPEN)) {
        this.wsFailures = 0;
        this.connectWebSocket();
      } else {
        this.send({ type: 'PING', clientSendMs: Date.now() });
      }
    }
  };

  private handleOnline = () => {
    if (!this.closed && this.mode === 'disconnected') {
      this.wsFailures = 0;
      this.connectWebSocket();
    }
  };

  private clearTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
