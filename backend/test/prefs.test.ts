import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SeriesPrefsStore } from '../src/prefs.js';
import { RoomManager } from '../src/room.js';
import { getSeriesKey, type RoomMediaInfo } from '../../shared/protocol.js';

const DRAMA_EP1: RoomMediaInfo = {
  itemId: 'ep1',
  mediaSourceId: 'ep1',
  title: 'S01E01',
  seriesName: '示例剧集',
  durationSec: 2700,
  audioTracks: [],
  subtitleTracks: [],
};

const DRAMA_EP2: RoomMediaInfo = {
  itemId: 'ep2',
  mediaSourceId: 'ep2',
  title: 'S01E02',
  seriesName: '示例剧集',
  durationSec: 2700,
  audioTracks: [],
  subtitleTracks: [],
};

const MOVIE: RoomMediaInfo = {
  itemId: 'mov1',
  mediaSourceId: 'mov1',
  title: '奇异博士2',
  durationSec: 7500,
  audioTracks: [],
  subtitleTracks: [],
};

describe('Per-series preferences persistence & RoomManager speed restore', () => {
  it('remembers playback speed per series across episodes and resets to 1.0x for another movie', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prefs-test-'));
    try {
      const prefs = new SeriesPrefsStore(tmp);
      const mgr = new RoomManager(
        { stopEncoding: vi.fn().mockResolvedValue(undefined) },
        { startLeadTimeMs: 0, prefs },
      );

      mgr.join('main', { clientId: 'c1', send: () => {} }, 'A', 'remux');

      // Watch Ep 1 of sample series and set 1.25x
      mgr.handleMessage('main', 'c1', { type: 'LOAD_MEDIA', media: DRAMA_EP1 });
      mgr.handleMessage('main', 'c1', { type: 'SET_RATE', rate: 1.25 });
      expect(mgr.getRoomSnapshot('main').playbackRate).toBe(1.25);

      // Switch to Ep 2 of sample series -> automatically restores 1.25x!
      mgr.handleMessage('main', 'c1', { type: 'LOAD_MEDIA', media: DRAMA_EP2 });
      expect(mgr.getRoomSnapshot('main').playbackRate).toBe(1.25);

      // Switch to a different movie -> resets to 1.0x (does not leak 1.25x!)
      mgr.handleMessage('main', 'c1', { type: 'LOAD_MEDIA', media: MOVIE });
      expect(mgr.getRoomSnapshot('main').playbackRate).toBe(1.0);

      // Persist subtitle & audio prefs and verify reload from disk
      const key = getSeriesKey(DRAMA_EP1);
      prefs.update(key, {
        subtitleMode: 'track',
        subtitleLang: 'chi',
        subtitleTitle: 'Simplified Chinese',
        audioLang: 'chi',
        audioTitle: 'Mandarin',
      });
      const reloaded = new SeriesPrefsStore(tmp);
      expect(reloaded.get(key)?.playbackRate).toBe(1.25);
      expect(reloaded.get(key)?.subtitleTitle).toBe('Simplified Chinese');
      expect(reloaded.get(key)?.audioTitle).toBe('Mandarin');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
