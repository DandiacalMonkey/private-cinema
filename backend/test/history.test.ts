import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { WatchHistoryStore } from '../src/history.js';
import { RoomManager } from '../src/room.js';
import type { RoomMediaInfo } from '../../shared/protocol.js';

const EP1: RoomMediaInfo = {
  itemId: 'ep-01',
  mediaSourceId: 'ep-01',
  title: 'Where.the.Mask.Ends.S01E01',
  seriesName: '示例剧集',
  seasonEpisode: 'S01E01',
  durationSec: 2700,
  audioTracks: [],
  subtitleTracks: [],
};

describe('WatchHistoryStore & RoomManager auto progress recording', () => {
  it('persists episode watch progress, marks completion >= 92%, and survives reload', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'history-test-'));
    try {
      const store1 = new WatchHistoryStore(tmp);
      // < 3s accidental click ignored
      expect(store1.recordProgress(EP1, 1.5, 1000, true)).toBeNull();

      // Watched to 1005s (37%)
      const r1 = store1.recordProgress(EP1, 1005, 2000, true)!;
      expect(r1.positionSec).toBe(1005);
      expect(r1.percent).toBe(37);
      expect(r1.completed).toBe(false);

      // Reload from disk
      const store2 = new WatchHistoryStore(tmp);
      expect(store2.get('ep-01')?.positionSec).toBe(1005);
      expect(store2.get('ep-01')?.seriesName).toBe('示例剧集');

      // Watch to near end (96%) -> completed
      const r2 = store2.recordProgress(EP1, 2600, 3000, true)!;
      expect(r2.completed).toBe(true);
      expect(r2.percent).toBe(96);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('auto-records progress during RoomManager playback and resumes from startTimeSec on LOAD_MEDIA', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'room-hist-test-'));
    try {
      let fakeNow = 10_000_000;
      const history = new WatchHistoryStore(tmp);
      const mgr = new RoomManager(
        { stopEncoding: vi.fn().mockResolvedValue(undefined) },
        { startLeadTimeMs: 0, now: () => fakeNow, history },
      );

      mgr.join('main', { clientId: 'c1', send: () => {} }, 'A', 'remux');
      mgr.handleMessage('main', 'c1', { type: 'LOAD_MEDIA', media: EP1, startTimeSec: 600 });
      const st = mgr.getRoomSnapshot('main');
      expect(st.anchorTimeSec).toBe(600);

      mgr.handleMessage('main', 'c1', { type: 'CLIENT_READY', revision: st.revision });
      fakeNow += 120_000; // Watch 2 minutes -> now at 720s
      mgr.handleMessage('main', 'c1', { type: 'PAUSE', currentTimeSec: 720 });

      expect(history.get('ep-01')?.positionSec).toBe(720);
      expect(history.get('ep-01')?.completed).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
