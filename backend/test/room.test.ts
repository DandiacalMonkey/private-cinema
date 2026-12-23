import { describe, expect, it, vi } from 'vitest';
import { RoomManager, type EncodingReaper } from '../src/room.js';
import { computeExpectedTimeSec, type RoomMediaInfo, type ServerMessage } from '../../shared/protocol.js';

const SAMPLE_MEDIA: RoomMediaInfo = {
  itemId: 'item-4k',
  mediaSourceId: 'src-4k',
  title: 'Doctor Strange 4K',
  durationSec: 7560,
  audioTracks: [],
  subtitleTracks: [],
};

function makeSubscriber(clientId: string) {
  const messages: ServerMessage[] = [];
  return {
    clientId,
    messages,
    send(msg: ServerMessage) {
      messages.push(msg);
    },
    lastState() {
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (m.type === 'ROOM_STATE') return m.state;
      }
      return null;
    },
  };
}

describe('RoomManager Ready-Gate & Session Reaper', () => {
  it('holds BUFFERING until both LAN and WAN clients report CLIENT_READY, then plays with lead time', () => {
    let fakeNow = 1_000_000;
    const stopEncoding = vi.fn().mockResolvedValue(undefined);
    const reaper: EncodingReaper = { stopEncoding };
    const mgr = new RoomManager(reaper, {
      bufferingTimeoutMs: 15_000,
      startLeadTimeMs: 350,
      now: () => fakeNow,
    });

    const lan = makeSubscriber('lan-ipad');
    const wan = makeSubscriber('wan-tablet');

    mgr.join('main', lan, '家里iPad', 'remux');
    mgr.join('main', wan, '异地平板', '4k-15m');

    // Load movie -> enters BUFFERING
    mgr.handleMessage('main', 'lan-ipad', { type: 'LOAD_MEDIA', media: SAMPLE_MEDIA });
    expect(lan.lastState()?.status).toBe('BUFFERING');
    const rev1 = lan.lastState()!.revision;

    // Fast LAN client finishes buffering first -> room MUST still wait for WAN!
    mgr.handleMessage('main', 'lan-ipad', { type: 'CLIENT_READY', revision: rev1 });
    expect(lan.lastState()?.status).toBe('BUFFERING');

    // Slow WAN client finishes transcode buffering -> room releases PLAYING with +350ms lead
    fakeNow += 1800;
    mgr.handleMessage('main', 'wan-tablet', { type: 'CLIENT_READY', revision: rev1 });
    expect(lan.lastState()?.status).toBe('PLAYING');
    expect(lan.lastState()?.startAtServerMs).toBe(fakeNow + 350);

    // Seek while playing -> enters BUFFERING again
    fakeNow += 10_000;
    mgr.handleMessage('main', 'lan-ipad', { type: 'SEEK', targetTimeSec: 1800 });
    const seekState = wan.lastState()!;
    expect(seekState.status).toBe('BUFFERING');
    expect(seekState.anchorTimeSec).toBe(1800);
    expect(seekState.revision).toBe(rev1 + 1);

    // Both report ready -> resumes PLAYING at 1800s
    mgr.handleMessage('main', 'lan-ipad', { type: 'CLIENT_READY', revision: seekState.revision });
    expect(wan.lastState()?.status).toBe('BUFFERING');
    mgr.handleMessage('main', 'wan-tablet', { type: 'CLIENT_READY', revision: seekState.revision });
    expect(wan.lastState()?.status).toBe('PLAYING');
    expect(wan.lastState()?.anchorTimeSec).toBe(1800);
  });

  it('unblocks buffering gate automatically if slow peer disconnects or times out', async () => {
    vi.useFakeTimers();
    const stopEncoding = vi.fn().mockResolvedValue(undefined);
    const mgr = new RoomManager(
      { stopEncoding },
      { bufferingTimeoutMs: 5000, disconnectGraceMs: 2000 },
    );

    const lan = makeSubscriber('lan');
    const wan = makeSubscriber('wan');
    mgr.join('r1', lan, 'LAN', 'remux');
    mgr.join('r1', wan, 'WAN', '4k-15m');

    mgr.handleMessage('r1', 'lan', { type: 'LOAD_MEDIA', media: SAMPLE_MEDIA });
    const rev = lan.lastState()!.revision;
    mgr.handleMessage('r1', 'lan', { type: 'CLIENT_READY', revision: rev });
    expect(lan.lastState()?.status).toBe('BUFFERING');

    // WAN drops -> remaining LAN client unblocks immediately
    mgr.leave('r1', 'wan');
    expect(lan.lastState()?.status).toBe('PLAYING');

    // Test timeout fallback when single client never reports ready
    mgr.handleMessage('r1', 'lan', { type: 'SEEK', targetTimeSec: 600 });
    expect(lan.lastState()?.status).toBe('BUFFERING');
    vi.advanceTimersByTime(5100);
    expect(lan.lastState()?.status).toBe('PLAYING');

    vi.useRealTimers();
  });

  it('kills previous Jellyfin PlaySessionId on rapid quality switches, media change, and disconnect', async () => {
    vi.useFakeTimers();
    const stopEncoding = vi.fn().mockResolvedValue(undefined);
    const mgr = new RoomManager({ stopEncoding }, { disconnectGraceMs: 3000 });

    const wan = makeSubscriber('wan');
    mgr.join('r2', wan, 'WAN', '4k-15m');

    // Simulate 5 rapid quality/seek session reloads
    for (let i = 1; i <= 5; i++) {
      mgr.registerSession('r2', 'wan', 'dev-wan', `sess-${i}`);
    }
    // Sessions 1..4 must have been stopped immediately
    expect(stopEncoding).toHaveBeenCalledTimes(4);
    expect(stopEncoding).toHaveBeenCalledWith('dev-wan', 'sess-1');
    expect(stopEncoding).toHaveBeenCalledWith('dev-wan', 'sess-4');

    // Loading a new movie must stop session 5 immediately
    mgr.handleMessage('r2', 'wan', { type: 'LOAD_MEDIA', media: SAMPLE_MEDIA });
    expect(stopEncoding).toHaveBeenCalledWith('dev-wan', 'sess-5');

    // Register a new session and disconnect -> reaped after grace window
    mgr.registerSession('r2', 'wan', 'dev-wan', 'sess-6');
    mgr.leave('r2', 'wan');
    expect(stopEncoding).not.toHaveBeenCalledWith('dev-wan', 'sess-6');
    vi.advanceTimersByTime(3100);
    expect(stopEncoding).toHaveBeenCalledWith('dev-wan', 'sess-6');

    vi.useRealTimers();
  });

  it('re-anchors authoritative clock cleanly on SET_RATE without jumping playback time', () => {
    let fakeNow = 5_000_000;
    const mgr = new RoomManager(
      { stopEncoding: vi.fn().mockResolvedValue(undefined) },
      { startLeadTimeMs: 0, now: () => fakeNow },
    );
    const a = makeSubscriber('a');
    const b = makeSubscriber('b');
    mgr.join('speed-room', a, 'A', 'remux');
    mgr.join('speed-room', b, 'B', '4k-15m');

    mgr.handleMessage('speed-room', 'a', { type: 'LOAD_MEDIA', media: SAMPLE_MEDIA });
    const rev = a.lastState()!.revision;
    mgr.handleMessage('speed-room', 'a', { type: 'CLIENT_READY', revision: rev });
    mgr.handleMessage('speed-room', 'b', { type: 'CLIENT_READY', revision: rev });
    expect(a.lastState()?.status).toBe('PLAYING');

    // Play for 10s at 1.0x -> expected = 10s
    fakeNow += 10_000;
    expect(computeExpectedTimeSec(a.lastState()!, fakeNow)).toBeCloseTo(10.0, 2);

    // Switch room speed to 1.5x -> anchor must lock to 10.0s with zero jump
    mgr.handleMessage('speed-room', 'b', { type: 'SET_RATE', rate: 1.5 });
    const afterRate = a.lastState()!;
    expect(afterRate.playbackRate).toBe(1.5);
    expect(afterRate.anchorTimeSec).toBeCloseTo(10.0, 2);
    expect(computeExpectedTimeSec(afterRate, fakeNow)).toBeCloseTo(10.0, 2);

    // Advance 10s at 1.5x -> expected = 10 + 15 = 25.0s
    fakeNow += 10_000;
    expect(computeExpectedTimeSec(afterRate, fakeNow)).toBeCloseTo(25.0, 2);
  });

  it('ref-counts shared transcode sessions across 2 viewers and only stops FFmpeg when last viewer leaves', () => {
    const stopEncoding = vi.fn().mockResolvedValue(undefined);
    const mgr = new RoomManager({ stopEncoding });
    const a = makeSubscriber('a');
    const b = makeSubscriber('b');
    mgr.join('shared', a, 'A', '1080p-8m');
    mgr.join('shared', b, 'B', '1080p-8m');

    const key = 'm1|ms1|1080p-8m|h264|1|-1';
    mgr.registerSession('shared', 'a', 'dev-shared', 'ps-shared', key);
    const found = mgr.findSharedSession('shared', key);
    expect(found).toEqual({ deviceId: 'dev-shared', playSessionId: 'ps-shared' });

    // B joins the same shared transcode session
    mgr.registerSession('shared', 'b', found!.deviceId, found!.playSessionId, key);

    // A leaves -> B is still watching, so FFmpeg MUST NOT be stopped
    mgr.leave('shared', 'a', true);
    expect(stopEncoding).not.toHaveBeenCalled();

    // B leaves -> now ref-count drops to 0, FFmpeg MUST be stopped once
    mgr.leave('shared', 'b', true);
    expect(stopEncoding).toHaveBeenCalledTimes(1);
    expect(stopEncoding).toHaveBeenCalledWith('dev-shared', 'ps-shared');
  });
});
